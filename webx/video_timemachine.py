"""Video Lecture Time-Machine: BM25/token-overlap caption matching + optional Ollama refinement."""

from __future__ import annotations

import math
import re
from typing import Any, Callable

import httpx

DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434"
DEFAULT_OLLAMA_MODEL = "gemma3:4b"

_STOPWORDS = frozenset({
    "the", "a", "an", "is", "are", "was", "were", "to", "of", "in", "on", "at",
    "for", "with", "and", "or", "where", "when", "they", "explain", "explains",
    "jump", "find", "timestamp", "video", "about", "how", "what", "why", "this",
})


def extract_youtube_id(url: str) -> str | None:
    """Extract 11-char YouTube video ID from watch, youtu.be, or embed URLs."""
    s = str(url or "").strip()
    if not s:
        return None
    m = re.search(r"(?:v=|youtu\.be/|/embed/|/shorts/)([A-Za-z0-9_-]{11})", s)
    return m.group(1) if m else None


def format_timestamp(seconds: float) -> str:
    """Format seconds as MM:SS (or HH:MM:SS if >= 3600s)."""
    total = max(0, int(round(float(seconds))))
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    if h > 0:
        return f"{h:02d}:{m:02d}:{s:02d}"
    return f"{m:02d}:{s:02d}"


def fetch_youtube_captions(video_url: str) -> list[dict[str, Any]]:
    """Fetch timestamped captions via optional youtube_transcript_api; fail-soft to []."""
    vid = extract_youtube_id(video_url)
    if not vid:
        return []
    try:
        from youtube_transcript_api import YouTubeTranscriptApi  # type: ignore

        raw = YouTubeTranscriptApi.get_transcript(vid)
        out: list[dict[str, Any]] = []
        for item in raw or []:
            if isinstance(item, dict) and item.get("text"):
                out.append({
                    "start": float(item.get("start") or 0.0),
                    "text": str(item.get("text") or "").strip(),
                })
        return out
    except Exception:
        return []


def _tokenize(text: str) -> list[str]:
    return [t for t in re.findall(r"[a-z0-9]+", str(text or "").lower()) if t not in _STOPWORDS and len(t) > 1]


def score_captions(query: str, captions: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Score caption segments using BM25-style IDF-weighted token overlap."""
    clean_caps = [
        {"start": float(c.get("start") or 0.0), "text": str(c.get("text") or "").strip()}
        for c in (captions or [])
        if isinstance(c, dict) and str(c.get("text") or "").strip()
    ]
    if not clean_caps:
        return None

    q_tokens = _tokenize(query)
    if not q_tokens:
        return {**clean_caps[0], "score": 0.0}

    n_docs = len(clean_caps)
    df: dict[str, int] = {}
    doc_tokens_list: list[list[str]] = []
    for cap in clean_caps:
        toks = _tokenize(cap["text"])
        doc_tokens_list.append(toks)
        for tok in set(toks):
            df[tok] = df.get(tok, 0) + 1

    avg_dl = sum(len(t) for t in doc_tokens_list) / max(1, n_docs)
    k1 = 1.2
    b = 0.75

    best_idx = 0
    best_score = -1.0
    for idx, toks in enumerate(doc_tokens_list):
        tf_map: dict[str, int] = {}
        for tok in toks:
            tf_map[tok] = tf_map.get(tok, 0) + 1
        dl = len(toks) or 1
        score = 0.0
        for qt in q_tokens:
            tf = tf_map.get(qt, 0)
            if tf == 0:
                continue
            idf = math.log(1.0 + (n_docs - df.get(qt, 0) + 0.5) / (df.get(qt, 0) + 0.5))
            score += idf * (tf * (k1 + 1.0)) / (tf + k1 * (1.0 - b + b * (dl / max(1.0, avg_dl))))
        # Exact phrase bonus
        if " ".join(q_tokens) in clean_caps[idx]["text"].lower():
            score += 2.5
        if score > best_score:
            best_score = score
            best_idx = idx

    return {**clean_caps[best_idx], "score": round(best_score, 4)}


class VideoTimeMachineEngine:
    """Matches user lecture queries to exact video timestamps."""

    def __init__(
        self,
        *,
        model: str = DEFAULT_OLLAMA_MODEL,
        base_url: str = DEFAULT_OLLAMA_BASE_URL,
        chat_fn: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
    ) -> None:
        self.model = model
        self.base_url = base_url.rstrip("/")
        self._chat_fn = chat_fn

    def jump(
        self,
        *,
        query: str,
        video_url: str = "",
        captions: list[dict[str, Any]] | None = None,
        timeout: float = 6.0,
    ) -> dict[str, Any]:
        caps = list(captions or [])
        if not caps and video_url:
            caps = fetch_youtube_captions(video_url)

        best = score_captions(query, caps)
        if best is None:
            return {
                "ok": True,
                "timestamp_sec": 0.0,
                "formatted_time": "00:00",
                "matched_caption": "",
                "summary": f"No timestamped captions found for '{query}'.",
                "source": "deterministic_fallback",
                "local": True,
            }

        ts = float(best["start"])
        matched = best["text"]
        summary = f"Jumped to {format_timestamp(ts)}: {matched}"
        source = "bm25_local"

        # Optional lightweight local Ollama summary refinement (fail-soft)
        if self._chat_fn is not None or len(caps) > 1:
            try:
                payload = {
                    "model": self.model,
                    "stream": False,
                    "keep_alive": "10m",
                    "messages": [{
                        "role": "user",
                        "content": (
                            f"User asked: {query}\n"
                            f"Matched video caption at {format_timestamp(ts)}: {matched}\n"
                            "Write one crisp 1-sentence explanation of what this slide/segment covers."
                        ),
                    }],
                    "options": {"num_predict": 64, "temperature": 0.2},
                }
                if self._chat_fn is not None:
                    data = self._chat_fn(payload)
                else:
                    r = httpx.post(f"{self.base_url}/api/chat", json=payload, timeout=timeout)
                    r.raise_for_status()
                    data = r.json()
                txt = str(((data or {}).get("message") or {}).get("content") or "").strip()
                if txt:
                    summary = txt[:220]
                    source = "ollama"
            except Exception:
                pass

        return {
            "ok": True,
            "timestamp_sec": ts,
            "formatted_time": format_timestamp(ts),
            "matched_caption": matched,
            "summary": summary,
            "source": source,
            "local": True,
        }
