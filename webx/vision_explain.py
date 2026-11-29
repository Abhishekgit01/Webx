"""Local Vision Explain Engine for Freehand Circle-to-Search (Ollama gemma3:4b)."""

from __future__ import annotations

import json
import os
import re
from typing import Any, Callable

import httpx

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


def _normalize_vision_payload(parsed: dict[str, Any], raw_fallback: str = "") -> dict[str, Any]:
    kind = str(parsed.get("kind") or "image").strip().lower()
    if kind not in VALID_KINDS:
        kind = "image"

    title = re.sub(r"\s+", " ", str(parsed.get("title") or "")).strip()[:80]
    summary = _cap_sentences(str(parsed.get("summary") or ""), max_sentences=3)
    extracted_text = str(parsed.get("extracted_text") or "").strip()[:800]
    search_query = re.sub(r"\s+", " ", str(parsed.get("search_query") or "")).strip()[:120]

    if not summary and raw_fallback:
        summary = _cap_sentences(raw_fallback, max_sentences=3)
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
        "summary": summary or "Analyzed the selected region.",
        "extracted_text": extracted_text,
        "search_query": search_query,
        "kind": kind,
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
    ) -> dict[str, Any]:
        clean_b64 = re.sub(r"^data:image/[^;]+;base64,", "", (image_base64 or "").strip())
        user_prompt = (prompt or "").strip()
        sel_text = re.sub(r"\s+", " ", str(selected_text or "")).strip()[:300] or "none"
        ctx_text = re.sub(r"\s+", " ", str(surrounding_context or "")).strip()[:400] or "none"

        base_context = (
            "The attached image is ONLY the specific item the user circled on their screen. "
            f"Selected text (if any): {sel_text}. "
            f"Surrounding topic context: {ctx_text}. "
            "Explain ONLY the circled item in 2-3 concise sentences, using the surrounding context solely to give "
            "the right meaning for what the user is studying/viewing. "
            "NEVER describe the browser, chat interface, website name, or say 'This screenshot displays...'. "
            "Set title to the circled item itself (e.g. 'Leaf (Tree Data Structure)'), not the website UI. "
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
                "num_predict": 160,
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

        req_payload = self._build_ollama_request(
            image_base64=clean_b64,
            prompt=prompt,
            selected_text=selected_text,
            surrounding_context=surrounding_context,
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
            return {
                "ok": False,
                "offline": True,
                "error": str(exc)[:180],
                "title": "Local Vision Offline",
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
                normalized = _normalize_vision_payload(data)
                return {
                    "ok": True,
                    "offline": False,
                    "provider": "ollama",
                    "model": self.model,
                    "local": True,
                    **normalized,
                }

        parsed = _extract_json_dict(raw_content)
        normalized = _normalize_vision_payload(parsed, raw_fallback=raw_content)
        return {
            "ok": True,
            "offline": False,
            "provider": "ollama",
            "model": self.model,
            "local": True,
            **normalized,
        }
