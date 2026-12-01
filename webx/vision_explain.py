"""Local Vision Explain Engine for Freehand Circle-to-Search (Ollama gemma3:4b)."""

from __future__ import annotations

import base64
import json
import os
import re
import shutil
import subprocess
from typing import Any, Callable

import httpx

from webx.voice_router import LANGUAGE_NAMES, resolve_lang_code

DEFAULT_OLLAMA_BASE_URL = os.getenv("WEBX_OLLAMA_BASE_URL", "http://127.0.0.1:11434")
DEFAULT_VISION_MODEL = os.getenv("WEBX_VISION_MODEL", "gemma3:4b")

VALID_KINDS = frozenset({"product", "chart", "text", "ui", "image"})
OFFLINE_MESSAGE = "Start local bridge & Ollama gemma3:4b for Circle to Search"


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
    summary = _cap_sentences(str(parsed.get("summary") or ""), max_sentences=3)
    if summary.lower() == "analyzed the selected region.":
        summary = ""
    extracted_text = str(parsed.get("extracted_text") or ocr_text or "").strip()[:800]
    search_query = re.sub(r"\s+", " ", str(parsed.get("search_query") or deterministic_query or "")).strip()[:120]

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
    """Calls local Ollama /api/chat with gemma3:4b vision and fails soft when offline."""

    def __init__(
        self,
        *,
        base_url: str = DEFAULT_OLLAMA_BASE_URL,
        model: str = DEFAULT_VISION_MODEL,
        chat_fn: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.model = model
        self._chat_fn = chat_fn

    def _build_ollama_request(
        self,
        *,
        image_base64: str,
        prompt: str = "",
        selected_text: str = "",
        surrounding_context: str = "",
        lang: str = "en",
    ) -> dict[str, Any]:
        clean_b64 = re.sub(r"^data:image/[^;]+;base64,", "", (image_base64 or "").strip())
        user_prompt = (prompt or "").strip()
        sel_text = re.sub(r"\s+", " ", str(selected_text or "")).strip()[:300] or "none"
        ctx_text = re.sub(r"\s+", " ", str(surrounding_context or "")).strip()[:400] or "none"
        eff_lang = resolve_lang_code("", lang)
        lang_name = LANGUAGE_NAMES.get(eff_lang, "English")
        lang_hint = f" Write title and summary in natural {lang_name}." if eff_lang != "en" else ""

        base_context = (
            "The attached image is ONLY the specific item the user circled on their screen. "
            f"Selected text / image metadata: {sel_text}. "
            f"Surrounding topic context: {ctx_text}. "
            "Explain ONLY the circled item in 2-3 concise sentences, using the surrounding context solely to give "
            "the right meaning for what the user is studying/viewing. "
            "NEVER describe the browser, chat interface, website name, or say 'This screenshot displays...'. "
            "Set title to the circled item itself (e.g. 'Apple Watch Series 9'), not the website UI."
            f"{lang_hint} "
        )

        if user_prompt:
            instruction = (
                f"{base_context}"
                f"Answer this specific follow-up question about the circled item: \"{user_prompt}\". "
                "Respond ONLY with valid JSON matching: "
                '{"title": "...", "summary": "direct 2-3 sentence answer", '
                '"extracted_text": "relevant text if any", "search_query": "short search query if useful else empty", '
                '"kind": "product|chart|text|ui|image"}.'
            )
        else:
            instruction = (
                f"{base_context}"
                "Extract readable text or equations into extracted_text, and suggest a clean search_query if it is "
                "a searchable product or topic. "
                "Respond ONLY with valid JSON matching: "
                '{"title": "...", "summary": "...", "extracted_text": "...", '
                '"search_query": "...", "kind": "product|chart|text|ui|image"}.'
            )

        return {
            "model": self.model,
            "think": False,
            "stream": False,
            "keep_alive": "10m",
            "format": "json",
            "messages": [
                {
                    "role": "user",
                    "content": instruction,
                    "images": [clean_b64],
                }
            ],
            "options": {
                "num_predict": 180,
                "temperature": 0.1,
            },
        }

    def explain(
        self,
        *,
        image_base64: str,
        prompt: str = "",
        selected_text: str = "",
        surrounding_context: str = "",
        page_url: str = "",
        lang: str = "en",
        timeout: float = 32.0,
    ) -> dict[str, Any]:
        _ = page_url  # Intentionally excluded from LLM prompt so model never fixates on chat/browser URL.
        clean_b64 = re.sub(r"^data:image/[^;]+;base64,", "", (image_base64 or "").strip())
        if not clean_b64:
            return {
                "ok": False,
                "offline": False,
                "error": "No cropped image provided.",
                "title": "No Selection",
                "summary": "Draw a circle around a region on the page to analyze it.",
                "extracted_text": "",
                "search_query": "",
                "kind": "image",
            }

        det_summary = re.sub(r"\s+", " ", str(selected_text or surrounding_context or "")).strip()[:220]
        det_query = re.sub(r"\s+", " ", str(selected_text or "")).strip()[:80]
        req_payload = self._build_ollama_request(
            image_base64=clean_b64,
            prompt=prompt,
            selected_text=selected_text,
            surrounding_context=surrounding_context,
            lang=lang,
        )

        try:
            if self._chat_fn is not None:
                data = self._chat_fn(req_payload)
            else:
                r = httpx.post(
                    f"{self.base_url}/api/chat",
                    json=req_payload,
                    timeout=timeout,
                )
                r.raise_for_status()
                data = r.json()
        except Exception as exc:
            ocr_txt = _run_local_ocr(clean_b64)
            if ocr_txt or det_summary:
                fallback_sum = (
                    _cap_sentences(f"OCR text: {ocr_txt}", max_sentences=2)
                    if ocr_txt
                    else f"Couldn't reach vision model. {det_summary}"
                )
                return {
                    "ok": bool(ocr_txt),
                    "offline": True,
                    "error": str(exc)[:180],
                    "title": det_query[:60] or "Visual Selection",
                    "summary": fallback_sum,
                    "extracted_text": ocr_txt,
                    "search_query": det_query or ocr_txt[:80],
                    "kind": "text" if ocr_txt else "image",
                    "provider": "ocr_fallback" if ocr_txt else "dom_fallback",
                    "model": "tesseract" if ocr_txt else "dom",
                    "local": True,
                }
            return {
                "ok": False,
                "offline": True,
                "error": str(exc)[:180],
                "title": "Couldn't read this region",
                "summary": OFFLINE_MESSAGE,
                "extracted_text": "",
                "search_query": "",
                "kind": "ui",
                "provider": "ollama",
                "model": self.model,
                "local": True,
            }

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
                    "provider": "ollama",
                    "model": self.model,
                    "local": True,
                    **normalized,
                }

        parsed = _extract_json_dict(raw_content)
        ocr_fallback = ""
        if not parsed.get("summary") and self._chat_fn is None:
            ocr_fallback = _run_local_ocr(clean_b64)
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
            "provider": "ollama",
            "model": self.model,
            "local": True,
            **normalized,
        }
