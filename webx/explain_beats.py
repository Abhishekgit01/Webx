"""Structured Cinema Spotlight beats generator for /explain and /voice_explain_page.

Uses local `bonsai-2:4b` (`think: false`, `num_ctx: 4096`, `keep_alive: "15m"`)
with a fast deterministic sentence-splitter fallback for both English (`en`)
and Kannada (`kn`).
"""

from __future__ import annotations

import json
import re
import urllib.request
from typing import Any, Callable

from webx.pii import redact_pii
from webx.voice_router import LANGUAGE_NAMES, resolve_lang_code

_KEY_FACT_RE = re.compile(
    r"(?:₹|Rs\.?|US\$|\$|€|£)\s?[\d,]+(?:\.\d+)?(?:/\w+)?"
    r"|\b\d+(?:\.\d+)?\s?(?:%|M☉|kg|km|ms|s|Hz|GHz|GB|MB|TB|px|days?|months?|years?)\b"
    r"|\b\d+-(?:day|month|year|step|bit|core)\b"
    r"|\b[A-Z]{2,6}\b"
)
_DEFINED_TERM_RE = re.compile(
    r"\b(?:event horizon|general relativity|hawking radiation|spacetime|singularity|"
    r"auto[- ]?renew(?:al)?|cancellation fee|early termination|annual commitment)\b",
    re.IGNORECASE,
)


def _ollama_chat(prompt: str, *, model: str = "bonsai-2:4b", timeout: float = 3.2) -> str:
    payload = {
        "model": model,
        "think": False,
        "stream": False,
        "keep_alive": "15m",
        "options": {"num_ctx": 4096, "num_predict": 380, "temperature": 0.2},
        "messages": [{"role": "user", "content": prompt}],
    }
    req = urllib.request.Request(
        "http://127.0.0.1:11434/api/chat",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    return str(((data.get("message") or {}) if isinstance(data, dict) else {}).get("content") or "")


def _parse_json_obj(raw: str) -> dict[str, Any] | None:
    text = str(raw or "").strip()
    if not text:
        return None
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, re.DOTALL)
    if fenced:
        text = fenced.group(1)
    s, e = text.find("{"), text.rfind("}")
    if s < 0 or e <= s:
        return None
    try:
        obj = json.loads(text[s : e + 1])
        return obj if isinstance(obj, dict) else None
    except Exception:
        return None


def _extract_anchor_quote(sentence: str) -> str:
    words = [w for w in re.split(r"\s+", sentence.strip()) if w]
    if not words:
        return ""
    return " ".join(words[:5]).strip(",.;:!?\"'")


def _extract_highlights(sentence: str, title: str = "") -> list[str]:
    hits: list[str] = []
    for rx in (_KEY_FACT_RE, _DEFINED_TERM_RE):
        for m in rx.findall(sentence):
            clean = str(m).strip(".,;:()")
            if clean and clean.lower() not in {h.lower() for h in hits}:
                hits.append(clean)
            if len(hits) >= 3:
                return hits[:3]
    if not hits and title:
        hits.append(title.split(" - ")[0][:28])
    return hits[:3]


def _fallback_beats(text: str, title: str, lang: str) -> list[dict[str, Any]]:
    raw_paras = [p.strip() for p in re.split(r"\n{2,}", str(text or "")) if len(p.strip()) >= 20]
    lead_block = raw_paras[0] if raw_paras else str(text or "")
    lead_clean = " ".join(lead_block.split())
    lead_sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+", lead_clean) if len(s.strip()) >= 20]

    clean_all = " ".join(str(text or "").split())
    all_sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+", clean_all) if len(s.strip()) >= 20]
    if not all_sents:
        all_sents = [clean_all[:240] or title or "Page overview."]

    # Lead sentence + top section intros + Takeaway from the end of the lead section (never mid-article trivia)
    lead_window = lead_sents if len(lead_sents) >= 2 else all_sents[:4]
    takeaway = lead_window[-1]
    picked: list[str] = [lead_window[0]]
    for p in raw_paras[1:3]:
        p_sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+", " ".join(p.split())) if len(s.strip()) >= 20]
        if p_sents and p_sents[0] not in picked and p_sents[0] != takeaway:
            picked.append(p_sents[0])
    if len(picked) < 3:
        for s in lead_window[1:-1]:
            if s not in picked and s != takeaway:
                picked.append(s)
            if len(picked) >= 3:
                break
    if takeaway not in picked:
        picked.append(takeaway)

    en_labels = ["Overview", "Key Mechanism", "Important Catch", "Takeaway"]
    kn_labels = ["ಪರಿಚಯ", "ಮುಖ್ಯ ಅಂಶ", "ಗಮನಿಸಬೇಕಾದ ಅಂಶ", "ಸಾರಾಂಶ"]
    labels = kn_labels if lang == "kn" else en_labels

    beats: list[dict[str, Any]] = []
    for i, sent in enumerate(picked[:4], start=1):
        anchor = _extract_anchor_quote(sent)
        highlights = _extract_highlights(sent, title)
        if lang == "kn":
            spoken = f"{labels[min(i - 1, 3)]}: {sent[:180]}".strip()
        else:
            spoken = sent[:220]
        beats.append({
            "step": i,
            "label": labels[min(i - 1, 3)],
            "spoken": redact_pii(spoken),
            "anchor_quote": anchor,
            "highlights": highlights,
        })
    return beats


def generate_explain_beats(
    *,
    text: str,
    title: str = "",
    url: str = "",
    lang: str = "en",
    chat_fn: Callable[[str], str] | None = None,
    model: str = "bonsai-2:4b",
) -> dict[str, Any]:
    """Generate 3-4 synchronized Cinema Spotlight beats in `en` or `kn`."""
    safe_text = redact_pii(str(text or ""))[:4000]
    safe_title = redact_pii(str(title or ""))[:140]
    lang_norm = resolve_lang_code(safe_text, lang)

    if lang_norm == "en":
        lang_instruction = (
            'Write "label" and "spoken" in crisp natural English, '
            'and "anchor_quote" as 3-6 exact words copied verbatim from the source text.'
        )
    else:
        lang_name = LANGUAGE_NAMES.get(lang_norm, "English")
        lang_instruction = (
            f'Write "label" and "spoken" in natural everyday {lang_name} using native script, '
            'while keeping "anchor_quote" as 3-6 exact English words copied verbatim from the source text.'
        )
    prompt = (
        "Break this webpage into 3 to 4 ordered guided-tour beats.\n"
        f"{lang_instruction}\n"
        "Return ONLY valid JSON:\n"
        '{"beats": [{"step": 1, "label": "2-4 words", "spoken": "1-2 sentences", "anchor_quote": "3-6 verbatim words", "highlights": ["Key Term"]}]}\n\n'
        f"Title: {safe_title}\nURL: {url}\nText:\n{safe_text}\n"
    )

    beats: list[dict[str, Any]] = []
    used_fallback = False
    caller = chat_fn or (lambda p: _ollama_chat(p, model=model))
    try:
        parsed = _parse_json_obj(caller(prompt))
        raw_beats = parsed.get("beats") if isinstance(parsed, dict) else None
        if not isinstance(raw_beats, list) or not raw_beats:
            raise ValueError("Missing beats array")
        for idx, b in enumerate(raw_beats[:4], start=1):
            if not isinstance(b, dict):
                continue
            spoken = redact_pii(str(b.get("spoken") or "").strip())
            if not spoken:
                continue
            anchor = str(b.get("anchor_quote") or "").strip() or _extract_anchor_quote(safe_text)
            highlights = [redact_pii(str(h))[:36] for h in (b.get("highlights") or []) if h][:3]
            beats.append({
                "step": idx,
                "label": redact_pii(str(b.get("label") or f"Step {idx}"))[:40],
                "spoken": spoken[:260],
                "anchor_quote": anchor[:80],
                "highlights": highlights,
            })
        if not beats:
            raise ValueError("Empty parsed beats")
    except Exception:
        used_fallback = True
        beats = _fallback_beats(safe_text, safe_title, lang_norm)

    return {
        "ok": True,
        "lang": lang_norm,
        "beats": beats,
        "spoken_text": " ".join(b["spoken"] for b in beats),
        "fallback_used": used_fallback,
    }
