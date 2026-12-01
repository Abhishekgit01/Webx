"""Two-Voice Local Tab Briefing Generator (Juno + Mira via Ollama gemma3:4b & Underdog Woof)."""

from __future__ import annotations

import base64
import json
import os
import re
from typing import Any, Callable

import httpx

from webx.providers.tts_woof import WoofLocalTTSProvider, format_for_speech

DEFAULT_OLLAMA_BASE_URL = os.getenv("WEBX_OLLAMA_BASE_URL", "http://127.0.0.1:11434")
DEFAULT_BRIEFING_MODEL = os.getenv("WEBX_BRIEFING_MODEL", "gemma3:4b")


def _clean_text(text: str) -> str:
    return re.sub(r"\s+", " ", str(text or "")).strip()


def _cap_words(text: str, max_words: int = 22) -> str:
    cleaned = _clean_text(text)
    if not cleaned:
        return ""
    words = cleaned.split(" ")
    if len(words) <= max_words:
        return cleaned
    clipped = " ".join(words[:max_words]).rstrip(",;:")
    if not clipped.endswith((".", "!", "?")):
        clipped += "."
    return clipped


def _lead_sentence(text: str) -> str:
    cleaned = _clean_text(text)
    if not cleaned:
        return ""
    parts = [p.strip() for p in re.split(r"(?<=[.!?])\s+", cleaned) if len(p.strip()) >= 12]
    return parts[0] if parts else cleaned


def trim_tabs_for_briefing(
    tabs: list[dict[str, Any]],
    *,
    max_tabs: int = 5,
    max_chars: int = 1200,
) -> list[dict[str, Any]]:
    """Trim incoming tabs to at most 5 tabs and ~1,200 chars of text per tab."""
    out: list[dict[str, Any]] = []
    for raw in (tabs or [])[:max_tabs]:
        if not isinstance(raw, dict):
            continue
        title = _clean_text(raw.get("title") or raw.get("url") or "Open Tab")[:90]
        url = _clean_text(raw.get("url") or "")[:240]
        text = _clean_text(raw.get("text") or "")[:max_chars]
        tab_id = raw.get("tabId")
        if tab_id is not None:
            try:
                tab_id = int(tab_id)
            except (TypeError, ValueError):
                tab_id = None
        out.append({
            "tabId": tab_id,
            "title": title,
            "url": url,
            "text": text,
        })
    return out


def build_deterministic_briefing(tabs: list[dict[str, Any]]) -> dict[str, Any]:
    """Build a crisp 4-to-6-turn Juno/Mira dialogue deterministically when Ollama is offline."""
    trimmed = trim_tabs_for_briefing(tabs)
    if not trimmed:
        return {
            "headline": "No Open Tabs to Brief",
            "turns": [
                {
                    "speaker": "Juno",
                    "text": "Open a few webpages first, and I will walk you through them.",
                    "tabId": None,
                    "tabLabel": "Overview",
                },
                {
                    "speaker": "Mira",
                    "text": "Once you have tabs open, tap Brief open tabs for a quick audio summary.",
                    "tabId": None,
                    "tabLabel": "Overview",
                },
            ],
        }

    first = trimmed[0]
    turns: list[dict[str, Any]] = []

    # Turn 1: Juno introduces the first tab
    lead1 = _lead_sentence(first["text"]) or f"Reviewing {first['title']}."
    turns.append({
        "speaker": "Juno",
        "text": _cap_words(f"Starting with {first['title']}: {lead1}", 22),
        "tabId": first["tabId"],
        "tabLabel": first["title"][:32],
    })

    # Turns 2..N: alternate Mira and Juno across remaining tabs
    speakers = ["Mira", "Juno"]
    for idx, tab in enumerate(trimmed[1:4], start=0):
        speaker = speakers[idx % 2]
        lead = _lead_sentence(tab["text"]) or f"Covers details on {tab['title']}."
        turns.append({
            "speaker": speaker,
            "text": _cap_words(f"Next, {tab['title']} highlights: {lead}", 22),
            "tabId": tab["tabId"],
            "tabLabel": tab["title"][:32],
        })

    # Ensure at least 4 turns for a balanced two-voice briefing
    while len(turns) < 4:
        idx = len(turns)
        speaker = "Mira" if idx % 2 == 1 else "Juno"
        ref_tab = trimmed[idx % len(trimmed)]
        msg = (
            f"Overall, you have {len(trimmed)} open tabs ready to compare or act on."
            if idx == len(turns) and len(turns) == 3
            else f"Tap any tab pill below to jump straight to {ref_tab['title']}."
        )
        turns.append({
            "speaker": speaker,
            "text": _cap_words(msg, 22),
            "tabId": ref_tab["tabId"],
            "tabLabel": ref_tab["title"][:32],
        })

    headline = (
        f"Briefing across {len(trimmed)} tabs: {first['title'][:45]}"
        if len(trimmed) > 1
        else f"Briefing: {first['title'][:55]}"
    )
    return {
        "headline": headline,
        "turns": turns[:6],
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


def _normalize_briefing_payload(
    parsed: dict[str, Any],
    trimmed_tabs: list[dict[str, Any]],
) -> dict[str, Any] | None:
    raw_turns = parsed.get("turns")
    if not isinstance(raw_turns, list) or len(raw_turns) < 2:
        return None

    valid_ids = {t["tabId"] for t in trimmed_tabs if t["tabId"] is not None}
    id_to_label = {t["tabId"]: t["title"][:32] for t in trimmed_tabs if t["tabId"] is not None}

    normalized_turns: list[dict[str, Any]] = []
    for idx, item in enumerate(raw_turns[:6]):
        if not isinstance(item, dict):
            continue
        speaker_raw = str(item.get("speaker") or "").strip().lower()
        speaker = "Mira" if speaker_raw == "mira" else ("Juno" if speaker_raw == "juno" else ("Mira" if idx % 2 else "Juno"))
        text = _cap_words(str(item.get("text") or ""), 22)
        if not text:
            continue
        tid = item.get("tabId")
        if tid is not None:
            try:
                tid = int(tid)
            except (TypeError, ValueError):
                tid = None
        if tid not in valid_ids:
            tid = trimmed_tabs[idx % len(trimmed_tabs)]["tabId"] if trimmed_tabs else None
        tab_label = _clean_text(item.get("tabLabel") or id_to_label.get(tid, "") or "Tab")[:32]
        normalized_turns.append({
            "speaker": speaker,
            "text": text,
            "tabId": tid,
            "tabLabel": tab_label,
        })

    if len(normalized_turns) < 2:
        return None

    headline = _clean_text(parsed.get("headline") or "")[:90]
    if not headline:
        headline = f"Tab Briefing ({len(trimmed_tabs)} tabs)"
    return {
        "headline": headline,
        "turns": normalized_turns,
    }


class TabBriefingEngine:
    """Generates a 4-6 turn Juno + Mira audio briefing from open browser tabs."""

    def __init__(
        self,
        *,
        base_url: str = DEFAULT_OLLAMA_BASE_URL,
        model: str = DEFAULT_BRIEFING_MODEL,
        chat_fn: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
        tts_provider: Any | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.model = model
        self._chat_fn = chat_fn
        self.tts = tts_provider if tts_provider is not None else WoofLocalTTSProvider(voice="Juno")

    def _build_ollama_request(self, trimmed_tabs: list[dict[str, Any]]) -> dict[str, Any]:
        tab_summaries = "\n".join(
            f"- tabId={t['tabId']} | title=\"{t['title']}\" | text=\"{t['text']}\""
            for t in trimmed_tabs
        )
        instruction = (
            "Create a crisp 4-to-6-turn podcast-style dialogue between Juno and Mira summarizing the key takeaways, "
            "numbers, and contrasts across these open browser tabs. Each turn MUST be <= 22 words. "
            "Respond ONLY with valid JSON matching: "
            '{"headline": "short title", "turns": [{"speaker": "Juno"|"Mira", "text": "<= 22 words", '
            '"tabId": <number or null>, "tabLabel": "short tab name"}]}.\n'
            f"Tabs:\n{tab_summaries}"
        )
        return {
            "model": self.model,
            "stream": False,
            "think": False,
            "keep_alive": "15m",
            "format": "json",
            "messages": [{"role": "user", "content": instruction}],
            "options": {"num_ctx": 4096, "num_predict": 320, "temperature": 0.2},
        }

    def generate(
        self,
        tabs: list[dict[str, Any]],
        *,
        synthesize_audio: bool = True,
        timeout: float = 10.0,
        eager_tts: bool = False,
    ) -> dict[str, Any]:
        trimmed = trim_tabs_for_briefing(tabs)
        script: dict[str, Any] | None = None
        source = "deterministic_fallback"

        if trimmed:
            req_payload = self._build_ollama_request(trimmed)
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

                raw_content = ""
                if isinstance(data, dict):
                    if isinstance(data.get("message"), dict):
                        raw_content = re.sub(r"<think>.*?</think>", "", str(data["message"].get("content") or ""), flags=re.DOTALL | re.I).strip()
                    elif "turns" in data:
                        script = _normalize_briefing_payload(data, trimmed)
                if script is None and raw_content:
                    script = _normalize_briefing_payload(_extract_json_dict(raw_content), trimmed)
                if script is not None:
                    source = "ollama"
            except Exception:
                script = None

        if script is None:
            script = build_deterministic_briefing(trimmed)
            source = "deterministic_fallback"

        turns_with_audio: list[dict[str, Any]] = []
        tts_available = False
        for turn in script["turns"]:
            audio_b64: str | None = None
            if synthesize_audio and self.tts is not None:
                try:
                    spoken = format_for_speech(turn["text"]) or turn["text"]
                    if not eager_tts and hasattr(self.tts, "get_cached"):
                        wav_bytes = self.tts.get_cached(spoken, voice=turn["speaker"])
                    else:
                        wav_bytes = self.tts.synthesize(spoken, voice=turn["speaker"])
                    if wav_bytes:
                        audio_b64 = base64.b64encode(wav_bytes).decode("ascii")
                        tts_available = True
                except Exception:
                    audio_b64 = None
            turns_with_audio.append({**turn, "audio_b64": audio_b64})

        return {
            "ok": True,
            "headline": script["headline"],
            "turns": turns_with_audio,
            "source": source,
            "tabs_used": len(trimmed),
            "tts_available": tts_available,
            "providers": [
                f"ollama/{self.model}" if source == "ollama" else "deterministic/local",
                "woof_local/Juno+Mira" if tts_available else "browser/SpeechSynthesis",
            ],
            "local": True,
        }
