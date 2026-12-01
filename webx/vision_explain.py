"""Local Vision Explain Engine for Freehand Circle-to-Search."""

from __future__ import annotations

import base64
import io
import json
import os
import re
import shutil
import subprocess
import time
from typing import Any, Callable

import httpx

from webx.circle_grounding import clean_search_query, ground_entity
from webx.voice_router import LANGUAGE_NAMES, resolve_lang_code

DEFAULT_OLLAMA_BASE_URL = os.getenv("WEBX_OLLAMA_BASE_URL", "http://127.0.0.1:11434")
VISION_MODEL_PRIORITY: tuple[str, ...] = (
    "gemma3:4b",
    "qwen2.5vl:3b",
    "qwen2.5vl:7b",
    "llama3.2-vision",
    "minicpm-v",
    "llava",
    "moondream",
)
DEFAULT_VISION_MODEL = os.getenv("WEBX_VISION_MODEL", "").strip() or VISION_MODEL_PRIORITY[0]
TEXT_ONLY_MODEL_PREFIXES: tuple[str, ...] = (
    "bonsai",
    "qwen2.5:",
    "qwen2.5-coder",
    "deepseek",
    "nomic-embed",
    "huihui_ai/qwen3",
)
GENERIC_QUERY_RE = re.compile(r"^(?:pin|image|photo|picture|thumbnail|avatar|icon|logo|graphic|untitled)$", re.I)

VALID_KINDS = frozenset({"product", "chart", "text", "ui", "image"})
MAX_IMAGE_WIDTH = 640
JPEG_QUALITY = 82
UNLOAD_TEXT_MODEL = os.getenv("WEBX_TEXT_MODEL", "bonsai-2:4b")
OFFLINE_MESSAGE = "Start local bridge & Ollama gemma3:4b for Circle to Search"
NO_VISION_MODEL_MESSAGE = "No vision model found in Ollama — run: ollama pull gemma3:4b"


def is_text_only_model(model_name: str | None) -> bool:
    name = (model_name or "").strip().lower()
    if not name:
        return True
    return any(name.startswith(prefix) for prefix in TEXT_ONLY_MODEL_PREFIXES)


def strip_base64_prefix(image_base64: str | None) -> str:
    """Strip data URI prefix and all whitespace/newlines from a base64 image string."""
    raw = str(image_base64 or "").strip()
    if not raw:
        return ""
    no_prefix = re.sub(r"^data:image/[^;]+;base64,", "", raw, flags=re.I)
    return re.sub(r"\s+", "", no_prefix)


def downscale_base64_image(clean_b64: str, max_width: int = MAX_IMAGE_WIDTH, jpeg_quality: int = JPEG_QUALITY) -> str:
    """Downscale oversized image crops (>640px wide) cleanly to JPEG quality 82 so 4 GB VRAM GPUs never OOM."""
    if not clean_b64 or max_width <= 0:
        return clean_b64
    try:
        img_bytes = base64.b64decode(clean_b64, validate=False)
        if not img_bytes or len(img_bytes) < 32:
            return clean_b64
        from PIL import Image

        with Image.open(io.BytesIO(img_bytes)) as img:
            w, h = img.size
            if w <= max_width and h <= max_width:
                return clean_b64
            scale = min(max_width / float(w), max_width / float(h))
            nw = max(1, int(round(w * scale)))
            nh = max(1, int(round(h * scale)))
            resample = getattr(getattr(Image, "Resampling", Image), "LANCZOS", Image.BICUBIC)
            resized = img.resize((nw, nh), resample)
            out = io.BytesIO()
            if resized.mode not in ("RGB", "L"):
                resized = resized.convert("RGB")
            resized.save(out, format="JPEG", quality=jpeg_quality)
            return base64.b64encode(out.getvalue()).decode("ascii")
    except Exception:
        return clean_b64


def _match_installed_vision_model(installed_names: list[str], candidate: str) -> str | None:
    cand_low = candidate.strip().lower()
    if not cand_low:
        return None
    for name in installed_names:
        low = name.strip().lower()
        if low == cand_low:
            return name
    for name in installed_names:
        low = name.strip().lower()
        base = low.split(":", 1)[0]
        if ":" not in cand_low and base == cand_low:
            return name
        if low.startswith(f"{cand_low}-") or low.startswith(f"{cand_low}:"):
            return name
    return None


def _fetch_ollama_tags(base_url: str, timeout: float = 2.5) -> list[str] | None:
    try:
        r = httpx.get(f"{base_url.rstrip('/')}/api/tags", timeout=timeout)
        if r.status_code >= 400:
            return None
        data = r.json()
        models = data.get("models") if isinstance(data, dict) else None
        if not isinstance(models, list):
            return None
        return [str(m.get("name") or "").strip() for m in models if isinstance(m, dict) and m.get("name")]
    except Exception:
        return None


def clamp_crop_rect(
    rect: dict[str, Any] | None,
    viewport_width: float,
    viewport_height: float,
    *,
    padding: float = 8.0,
    min_size: float = 20.0,
) -> dict[str, int] | None:
    """Pad and clamp a lasso bounding box to the viewport.

    Returns None if the raw (unpadded) selection is smaller than min_size x min_size
    to ignore accidental taps.
    """
    if not isinstance(rect, dict):
        return None
    try:
        raw_x = float(rect.get("x", 0))
        raw_y = float(rect.get("y", 0))
        raw_w = float(rect.get("width", 0))
        raw_h = float(rect.get("height", 0))
        vw = max(1.0, float(viewport_width))
        vh = max(1.0, float(viewport_height))
    except (TypeError, ValueError):
        return None

    if raw_w < min_size or raw_h < min_size:
        return None

    x1 = max(0.0, raw_x - padding)
    y1 = max(0.0, raw_y - padding)
    x2 = min(vw, raw_x + raw_w + padding)
    y2 = min(vh, raw_y + raw_h + padding)

    w = max(1, int(round(x2 - x1)))
    h = max(1, int(round(y2 - y1)))
    return {
        "x": int(round(x1)),
        "y": int(round(y1)),
        "width": w,
        "height": h,
    }


def compute_crop_box(
    rect: dict[str, Any] | None,
    bitmap_width: int,
    bitmap_height: int,
    dpr: float = 1.0,
) -> dict[str, int] | None:
    """Convert a viewport-relative CSS rect into clamped physical pixel crop coordinates."""
    if not isinstance(rect, dict) or bitmap_width <= 0 or bitmap_height <= 0:
        return None
    try:
        rx = float(rect.get("x", 0))
        ry = float(rect.get("y", 0))
        rw = float(rect.get("width", 0))
        rh = float(rect.get("height", 0))
        vw = float(rect.get("viewportWidth") or 0)
        vh = float(rect.get("viewportHeight") or 0)
        eff_dpr = max(0.5, float(dpr or 1.0))
    except (TypeError, ValueError):
        return None
    if rw <= 0 or rh <= 0:
        return None

    scale_x = (bitmap_width / vw) if vw > 0 else eff_dpr
    scale_y = (bitmap_height / vh) if vh > 0 else eff_dpr
    sx = max(0, min(bitmap_width - 1, int(round(rx * scale_x))))
    sy = max(0, min(bitmap_height - 1, int(round(ry * scale_y))))
    sw = max(1, min(bitmap_width - sx, int(round(rw * scale_x))))
    sh = max(1, min(bitmap_height - sy, int(round(rh * scale_y))))
    return {"sx": sx, "sy": sy, "sw": sw, "sh": sh}


def _run_local_ocr(clean_b64: str) -> str:
    """Run local tesseract OCR on base64 image bytes if tesseract is installed."""
    tess = shutil.which("tesseract")
    if not tess or not clean_b64:
        return ""
    try:
        img_bytes = base64.b64decode(clean_b64, validate=False)
        if not img_bytes:
            return ""
        proc = subprocess.run(
            [tess, "stdin", "stdout", "--psm", "6"],
            input=img_bytes,
            capture_output=True,
            timeout=5.0,
        )
        if proc.returncode != 0:
            return ""
        txt = re.sub(r"\s+", " ", proc.stdout.decode("utf-8", errors="ignore")).strip()
        return txt[:600]
    except Exception:
        return ""


def _extract_json_dict(raw_text: str) -> dict[str, Any]:
    text = (raw_text or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.S).strip()
    m = re.search(r"\{.*\}", text, re.S)
    if m:
        try:
            parsed = json.loads(m.group(0))
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            pass
    return {}


def _cap_sentences(text: str, max_sentences: int = 3) -> str:
    cleaned = re.sub(r"```(?:json)?|```", "", str(text or "")).strip()
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if not cleaned:
        return ""
    parts = [p.strip() for p in re.split(r"(?<=[.!?])\s+", cleaned) if p.strip()]
    if not parts:
        return cleaned[:420]
    joined = " ".join(parts[:max_sentences]).strip()
    return joined[:420]


def _sanitize_query(q: str) -> str:
    cleaned = re.sub(r"\s+", " ", str(q or "")).strip()[:120]
    if not cleaned or GENERIC_QUERY_RE.match(cleaned):
        return ""
    return cleaned


def _normalize_vision_payload(
    parsed: dict[str, Any],
    raw_fallback: str = "",
    *,
    ocr_text: str = "",
    deterministic_summary: str = "",
    deterministic_query: str = "",
) -> dict[str, Any]:
    kind = str(parsed.get("kind") or "image").strip().lower()
    if kind not in VALID_KINDS:
        kind = "image"

    title = re.sub(r"\s+", " ", str(parsed.get("title") or "")).strip()[:80]
    if GENERIC_QUERY_RE.match(title):
        title = ""
    summary = _cap_sentences(str(parsed.get("summary") or ""), max_sentences=3)
    if summary.lower() == "analyzed the selected region.":
        summary = ""
    extracted_text = str(parsed.get("extracted_text") or ocr_text or "").strip()[:800]
    search_query = _sanitize_query(str(parsed.get("search_query") or ""))
    if not search_query:
        search_query = _sanitize_query(deterministic_query) or _sanitize_query(extracted_text[:80])

    if not summary and raw_fallback:
        # Only use raw_fallback if it wasn't empty JSON "{}"
        cleaned_raw = re.sub(r"^\{.*\}$", "", raw_fallback.strip(), flags=re.S).strip()
        if cleaned_raw:
            summary = _cap_sentences(cleaned_raw, max_sentences=3)
    if not summary and ocr_text:
        summary = _cap_sentences(f"OCR text: {ocr_text}", max_sentences=2)
    empty_result = False
    if not summary:
        empty_result = True
        summary = (
            f"Couldn't read this region. {deterministic_summary}".strip()
            if deterministic_summary
            else "Couldn't read this region."
        )
    if not title:
        title = {
            "product": "Product Highlight",
            "chart": "Chart & Data",
            "text": "Text Selection",
            "ui": "Interface Element",
            "image": "Visual Selection",
        }.get(kind, "Visual Selection")

    return {
        "title": title,
        "summary": summary,
        "extracted_text": extracted_text,
        "search_query": search_query,
        "kind": kind,
        "empty_result": empty_result,
    }


class VisionExplainEngine:
    """Calls local Ollama /api/chat with an auto-detected vision model and fails soft with OCR."""

    def __init__(
        self,
        *,
        base_url: str = DEFAULT_OLLAMA_BASE_URL,
        model: str | None = None,
        chat_fn: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
        tags_fn: Callable[[], list[str] | None] | None = None,
        unload_fn: Callable[[str], None] | None = None,
        ground_fn: Callable[..., dict[str, Any]] | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        # Never bind a text-only model like bonsai-2:4b to VisionExplainEngine
        clean_model = (model or "").strip()
        self._explicit_model = clean_model if (clean_model and not is_text_only_model(clean_model)) else None
        self.model = self._explicit_model or (os.getenv("WEBX_VISION_MODEL", "").strip() or VISION_MODEL_PRIORITY[0])
        self._chat_fn = chat_fn
        self._tags_fn = tags_fn
        self._unload_fn = unload_fn
        self._ground_fn = ground_fn

    def _unload_bonsai_vram(self) -> None:
        """Unload pinned bonsai-2:4b (keep_alive: 0) so gemma3:4b fits cleanly in VRAM."""
        if self._unload_fn is not None:
            try:
                self._unload_fn(UNLOAD_TEXT_MODEL)
            except Exception:
                pass
            return
        if self._chat_fn is not None:
            return
        try:
            httpx.post(
                f"{self.base_url}/api/generate",
                json={"model": UNLOAD_TEXT_MODEL, "keep_alive": 0},
                timeout=5.0,
            )
        except Exception:
            pass

    def resolve_vision_model(self) -> tuple[str | None, str | None]:
        """Resolve a vision-capable Ollama model.

        Returns (model_name, error_reason).
        Never returns a text-only model such as bonsai-2:4b.
        """
        env_model = os.getenv("WEBX_VISION_MODEL", "").strip()
        if env_model and not is_text_only_model(env_model):
            self.model = env_model
            return env_model, None

        if self._explicit_model and not is_text_only_model(self._explicit_model):
            self.model = self._explicit_model
            return self._explicit_model, None

        installed = self._tags_fn() if self._tags_fn is not None else _fetch_ollama_tags(self.base_url)
        if installed is not None:
            for candidate in VISION_MODEL_PRIORITY:
                matched = _match_installed_vision_model(installed, candidate)
                if matched and not is_text_only_model(matched):
                    self.model = matched
                    return matched, None
            return None, NO_VISION_MODEL_MESSAGE

        # /api/tags unreachable: allow chat_fn unit tests to proceed with default vision model
        if self._chat_fn is not None:
            fallback_model = VISION_MODEL_PRIORITY[0]
            self.model = fallback_model
            return fallback_model, None

        return VISION_MODEL_PRIORITY[0], None

    def _build_ollama_request(
        self,
        *,
        image_base64: str,
        prompt: str = "",
        selected_text: str = "",
        surrounding_context: str = "",
        img_alt: str = "",
        nearby_caption: str = "",
        lang: str = "en",
        model: str | None = None,
    ) -> dict[str, Any]:
        clean_b64 = strip_base64_prefix(image_base64)
        user_prompt = (prompt or "").strip()
        sel_text = re.sub(r"\s+", " ", str(selected_text or "")).strip()[:300]
        if GENERIC_QUERY_RE.match(sel_text):
            sel_text = ""
        alt_clean = clean_search_query(img_alt)
        cap_clean = re.sub(r"\s+", " ", str(nearby_caption or "")).strip()[:300]
        meta_parts = [p for p in (sel_text, alt_clean, cap_clean) if p]
        meta_text = " | ".join(meta_parts)[:350] or "none"
        ctx_text = re.sub(r"\s+", " ", str(surrounding_context or "")).strip()[:400] or "none"
        eff_lang = resolve_lang_code("", lang)
        lang_name = LANGUAGE_NAMES.get(eff_lang, "English")
        lang_hint = f" Write title and summary in natural {lang_name}." if eff_lang != "en" else ""
        eff_model = model if (model and not is_text_only_model(model)) else self.model
        if is_text_only_model(eff_model):
            eff_model = VISION_MODEL_PRIORITY[0]

        base_context = (
            "The attached image is ONLY the specific item the user circled on their screen. "
            f"Selected text / alt / nearby caption: {meta_text}. "
            f"Surrounding topic context: {ctx_text}. "
            "Do structured extraction ONLY — NEVER guess celebrity/actor/YouTuber names from memory. "
            "1) visible_text: exact text readable inside the image (captions, prices, equations, UI labels). "
            "2) visual_description: 1 concise sentence describing what is literally visible (expression, scene, object, chart, UI). "
            "3) search_query: clean 4-8 word query fusing visible_text + non-generic metadata/caption (NEVER 'Pin', 'Image', 'Meme Template', 'Brave Search'). "
            "4) summary: 1-2 crisp literal sentences describing what is shown. "
            "NEVER describe the browser, chat interface, website name, or say 'This screenshot displays...'. "
            "Set title to a concise literal label for the circled item."
            f"{lang_hint} "
        )

        if user_prompt:
            instruction = (
                f"{base_context}"
                f"Also note this user question: \"{user_prompt}\". "
                "Respond ONLY with valid JSON matching: "
                '{"title": "...", "visible_text": "...", "visual_description": "...", '
                '"summary": "...", "search_query": "4-8 keywords", '
                '"kind": "product|chart|text|ui|image"}.'
            )
        else:
            instruction = (
                f"{base_context}"
                "Respond ONLY with valid JSON matching: "
                '{"title": "...", "visible_text": "...", "visual_description": "...", '
                '"summary": "...", "search_query": "...", '
                '"kind": "product|chart|text|ui|image"}.'
            )

        return {
            "model": eff_model,
            "think": False,
            "stream": False,
            "keep_alive": "2m",
            "format": "json",
            "messages": [
                {
                    "role": "user",
                    "content": instruction,
                    "images": [clean_b64],
                }
            ],
            "options": {
                "num_ctx": 2048,
                "num_predict": 100,
                "temperature": 0.1,
            },
        }

    def _synthesize_grounded_answer(
        self,
        *,
        model: str,
        visible_text: str,
        visual_description: str,
        snippets: list[str],
        question: str = "",
        lang: str = "en",
        timeout: float = 20.0,
    ) -> dict[str, str] | None:
        """Synthesize a zero-hallucination 2-3 sentence answer from verified snippets + visible facts."""
        eff_lang = resolve_lang_code("", lang)
        lang_name = LANGUAGE_NAMES.get(eff_lang, "English")
        lang_hint = f" Respond in natural {lang_name}." if eff_lang != "en" else ""
        snippets_block = "\n".join(f"- {s[:320]}" for s in snippets[:5]) or "- none"
        q_block = f"\nUser question: {question.strip()}" if question.strip() else ""

        sys_rule = (
            "Use ONLY the verified snippets that actually match the image/caption. "
            "Name the exact actor, character, movie/show, or origin if present in the snippets. "
            "Never invent unrelated memes or names. "
            "If no verified match exists, describe only what is visibly shown."
            f"{lang_hint}"
        )
        user_msg = (
            f"Visible text: {visible_text or 'none'}\n"
            f"Visual description: {visual_description or 'none'}\n"
            f"Verified snippets:\n{snippets_block}"
            f"{q_block}\n\n"
            'Respond ONLY with valid JSON: {"title": "short grounded title", "summary": "2-3 sentences"}'
        )
        payload = {
            "model": model,
            "think": False,
            "stream": False,
            "keep_alive": "2m",
            "format": "json",
            "messages": [
                {"role": "system", "content": sys_rule},
                {"role": "user", "content": user_msg},
            ],
            "options": {
                "num_ctx": 2048,
                "num_predict": 110,
                "temperature": 0.1,
            },
        }
        try:
            if self._chat_fn is not None:
                data = self._chat_fn(payload)
            else:
                r = httpx.post(f"{self.base_url}/api/chat", json=payload, timeout=timeout)
                if r.status_code >= 400:
                    return None
                data = r.json()
            raw = ""
            if isinstance(data, dict):
                msg = data.get("message")
                if isinstance(msg, dict):
                    raw = str(msg.get("content") or "")
                elif "response" in data:
                    raw = str(data.get("response") or "")
            parsed = _extract_json_dict(raw)
            summary = _cap_sentences(str(parsed.get("summary") or ""), max_sentences=3)
            title = re.sub(r"\s+", " ", str(parsed.get("title") or "")).strip()[:80]
            if summary:
                return {"title": title, "summary": summary}
        except Exception:
            pass
        return None

    def explain(
        self,
        *,
        image_base64: str,
        prompt: str = "",
        selected_text: str = "",
        surrounding_context: str = "",
        img_alt: str = "",
        img_title: str = "",
        nearby_caption: str = "",
        page_title: str = "",
        page_url: str = "",
        lang: str = "en",
        offline_only: bool = False,
        timeout: float = 45.0,
    ) -> dict[str, Any]:
        _ = page_url  # Intentionally excluded from LLM prompt so model never fixates on chat/browser URL.
        clean_b64 = strip_base64_prefix(image_base64)
        if not clean_b64:
            return {
                "ok": False,
                "offline": False,
                "error": "No cropped image provided.",
                "title": "No Selection",
                "summary": "Draw a circle around a region on the page to analyze it.",
                "extracted_text": "",
                "search_query": "",
                "sources": [],
                "engine": "none",
                "kind": "image",
            }

        clean_b64 = downscale_base64_image(clean_b64, max_width=MAX_IMAGE_WIDTH, jpeg_quality=JPEG_QUALITY)

        hint_parts = [p for p in (selected_text, img_alt, img_title, nearby_caption) if str(p or "").strip()]
        combined_hint = " | ".join(str(p).strip() for p in hint_parts)[:300]
        det_summary = re.sub(r"\s+", " ", combined_hint or str(surrounding_context or "")).strip()[:220]
        det_query = clean_search_query(combined_hint or page_title)

        resolved_model, model_err = self.resolve_vision_model()
        if resolved_model is None:
            ocr_txt = _run_local_ocr(clean_b64)
            fallback_q = clean_search_query(ocr_txt[:80] or det_query)
            ground_res = (
                self._ground_fn(fallback_q, offline_only=offline_only)
                if self._ground_fn is not None
                else ground_entity(fallback_q, offline_only=offline_only)
            )
            if ocr_txt or ground_res.get("grounded"):
                snips = ground_res.get("snippets") or []
                summary = (
                    _cap_sentences(" ".join(snips[:2]), max_sentences=3)
                    if snips
                    else _cap_sentences(f"OCR text: {ocr_txt}", max_sentences=2)
                )
                return {
                    "ok": True,
                    "offline": True,
                    "error": model_err or NO_VISION_MODEL_MESSAGE,
                    "title": det_query[:60] or "Extracted Text",
                    "summary": summary,
                    "extracted_text": ocr_txt,
                    "search_query": fallback_q,
                    "sources": ground_res.get("sources") or [],
                    "grounding_skipped_reason": ground_res.get("grounding_skipped_reason"),
                    "engine": "ocr + grounded" if snips else "ocr_fallback",
                    "kind": "text",
                    "provider": "ocr_fallback",
                    "model": "tesseract",
                    "local": True,
                }
            return {
                "ok": False,
                "offline": True,
                "error": model_err or NO_VISION_MODEL_MESSAGE,
                "title": det_query[:60] or "No Vision Model",
                "summary": f"{NO_VISION_MODEL_MESSAGE}. Context: {det_summary}" if det_summary else (model_err or NO_VISION_MODEL_MESSAGE),
                "extracted_text": "",
                "search_query": det_query,
                "sources": [],
                "grounding_skipped_reason": ground_res.get("grounding_skipped_reason"),
                "engine": "none",
                "kind": "ui",
                "provider": "ollama",
                "model": "none",
                "local": True,
            }

        # Step 1: Unload pinned bonsai-2:4b so gemma3:4b fits cleanly in VRAM, then call native /api/chat
        self._unload_bonsai_vram()
        req_payload = self._build_ollama_request(
            image_base64=clean_b64,
            prompt=prompt,
            selected_text=selected_text,
            surrounding_context=surrounding_context or page_title,
            img_alt=img_alt or img_title,
            nearby_caption=nearby_caption,
            lang=lang,
            model=resolved_model,
        )

        t0 = time.monotonic()
        status_label = "ok"
        try:
            if self._chat_fn is not None:
                data = self._chat_fn(req_payload)
            else:
                r = httpx.post(
                    f"{self.base_url}/api/chat",
                    json=req_payload,
                    timeout=timeout,
                )
                status_label = str(r.status_code)
                if r.status_code >= 400:
                    err_body = (r.text or "").strip()[:300]
                    err_msg = f"Ollama HTTP {r.status_code} ({resolved_model}): {err_body or r.reason_phrase}"
                    print(f"[Webx :: Vision] {err_msg}", flush=True)
                    raise RuntimeError(err_msg)
                data = r.json()
        except Exception as exc:
            elapsed_ms = int((time.monotonic() - t0) * 1000)
            err_str = str(exc)[:220]
            print(f"[circle-vision] model={resolved_model} status=error elapsed_ms={elapsed_ms} query={det_query!r} err={err_str}", flush=True)
            ocr_txt = _run_local_ocr(clean_b64)
            fallback_q = clean_search_query(ocr_txt[:80] or det_query)
            ground_res = (
                self._ground_fn(fallback_q, offline_only=offline_only)
                if self._ground_fn is not None
                else ground_entity(fallback_q, offline_only=offline_only)
            )
            snips = ground_res.get("snippets") or []
            if snips or ocr_txt or det_summary:
                synth = None
                if snips and self._chat_fn is None:
                    synth = self._synthesize_grounded_answer(
                        model=UNLOAD_TEXT_MODEL,
                        visible_text=ocr_txt,
                        visual_description=det_summary,
                        snippets=snips,
                        question=prompt,
                        lang=lang,
                    )
                fallback_sum = (
                    (synth and synth.get("summary"))
                    or (_cap_sentences(" ".join(snips[:2]), max_sentences=3) if snips else "")
                    or (_cap_sentences(f"OCR text: {ocr_txt}", max_sentences=2) if ocr_txt else "")
                    or f"Vision error ({err_str}). {det_summary}"
                )
                return {
                    "ok": bool(snips or ocr_txt),
                    "offline": not bool(snips),
                    "error": err_str,
                    "title": (synth and synth.get("title")) or det_query[:60] or ("Extracted Text" if ocr_txt else "Visual Selection"),
                    "summary": fallback_sum,
                    "extracted_text": ocr_txt,
                    "search_query": fallback_q,
                    "sources": ground_res.get("sources") or [],
                    "grounding_skipped_reason": ground_res.get("grounding_skipped_reason"),
                    "engine": "bonsai-2:4b + grounded" if snips else ("ocr_fallback" if ocr_txt else "dom_fallback"),
                    "kind": "text" if ocr_txt else "image",
                    "provider": "ocr_fallback" if ocr_txt else "dom_fallback",
                    "model": "tesseract" if ocr_txt else "dom",
                    "local": True,
                }
            return {
                "ok": False,
                "offline": True,
                "error": err_str,
                "title": "Couldn't read this region",
                "summary": OFFLINE_MESSAGE,
                "extracted_text": "",
                "search_query": "",
                "sources": [],
                "grounding_skipped_reason": ground_res.get("grounding_skipped_reason"),
                "engine": f"{resolved_model} (offline)",
                "kind": "ui",
                "provider": "ollama",
                "model": resolved_model,
                "local": True,
            }

        elapsed_ms = int((time.monotonic() - t0) * 1000)
        raw_content = ""
        if isinstance(data, dict):
            msg = data.get("message")
            if isinstance(msg, dict):
                raw_content = str(msg.get("content") or "")
            elif "response" in data:
                raw_content = str(data.get("response") or "")
            elif "summary" in data:
                # Direct dict returned by a test stub
                normalized = _normalize_vision_payload(
                    data,
                    deterministic_summary=det_summary,
                    deterministic_query=det_query,
                )
                return {
                    "ok": not normalized.get("empty_result", False),
                    "offline": False,
                    "sources": [],
                    "engine": f"{resolved_model} (offline)",
                    "provider": "ollama",
                    "model": resolved_model,
                    "local": True,
                    **normalized,
                }

        parsed = _extract_json_dict(raw_content)
        visible_text = str(parsed.get("visible_text") or parsed.get("extracted_text") or "").strip()
        visual_desc = str(parsed.get("visual_description") or parsed.get("summary") or "").strip()
        if visible_text and not parsed.get("extracted_text"):
            parsed["extracted_text"] = visible_text
        if visual_desc and not parsed.get("summary"):
            parsed["summary"] = visual_desc

        ocr_fallback = ""
        if not parsed.get("summary") and not visible_text and self._chat_fn is None:
            ocr_fallback = _run_local_ocr(clean_b64)

        raw_q = str(parsed.get("search_query") or "")
        fused_query = clean_search_query(raw_q) or clean_search_query(f"{visible_text[:60]} {det_query}".strip())
        if fused_query:
            parsed["search_query"] = fused_query

        print(
            f"[circle-vision] model={resolved_model} status={status_label} elapsed_ms={elapsed_ms} query={fused_query!r}",
            flush=True,
        )

        # Step 2: PII-gated zero-key Wikipedia/DDG grounding
        ground_res: dict[str, Any] = {"grounded": False, "snippets": [], "sources": [], "grounding_skipped_reason": "not_run"}
        if fused_query:
            if self._ground_fn is not None:
                ground_res = self._ground_fn(fused_query, offline_only=offline_only)
            elif self._chat_fn is None:
                ground_res = ground_entity(fused_query, offline_only=offline_only)

        # Step 3: Grounded synthesis if snippets were retrieved
        snips = ground_res.get("snippets") or []
        sources = ground_res.get("sources") or []
        engine_label = f"{resolved_model} + grounded" if snips else f"{resolved_model} (offline)"
        if snips:
            synth = self._synthesize_grounded_answer(
                model=resolved_model,
                visible_text=visible_text or ocr_fallback,
                visual_description=visual_desc,
                snippets=snips,
                question=prompt,
                lang=lang,
            )
            if synth:
                if synth.get("summary"):
                    parsed["summary"] = synth["summary"]
                if synth.get("title"):
                    parsed["title"] = synth["title"]

        normalized = _normalize_vision_payload(
            parsed,
            raw_fallback=raw_content,
            ocr_text=ocr_fallback,
            deterministic_summary=det_summary,
            deterministic_query=det_query,
        )
        return {
            "ok": not normalized.get("empty_result", False),
            "offline": False,
            "sources": sources,
            "grounding_skipped_reason": ground_res.get("grounding_skipped_reason"),
            "engine": engine_label,
            "provider": "ollama",
            "model": resolved_model,
            "local": True,
            **normalized,
        }
