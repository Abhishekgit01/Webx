"""Video Lecture Time-Machine: BM25/token-overlap caption matching, v1.2.x YouTube transcripts, disk cache & chapters."""

from __future__ import annotations

import json
import math
import re
from pathlib import Path
from typing import Any, Callable

import httpx

DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434"
DEFAULT_OLLAMA_MODEL = "gemma3:4b"
DEFAULT_TRANSCRIPT_CACHE_DIR = Path(".webx_cache") / "transcripts"
DEFAULT_PREFERRED_LANGUAGES = ("en", "hi", "ta", "kn")

_STOPWORDS = frozenset({
    "the", "a", "an", "is", "are", "was", "were", "to", "of", "in", "on", "at",
    "for", "with", "and", "or", "where", "when", "they", "explain", "explains",
    "jump", "find", "timestamp", "video", "about", "how", "what", "why", "this",
})


def extract_youtube_id(url: str) -> str | None:
    """Extract 11-char YouTube video ID from watch, youtu.be, shorts, or embed URLs."""
    s = str(url or "").strip()
    if not s:
        return None
    m = re.search(r"(?:[?&]v=|youtu\.be/|/embed/|/shorts/)([A-Za-z0-9_-]{11})", s)
    return m.group(1) if m else None


def format_timestamp(seconds: float) -> str:
    """Format seconds as MM:SS (or HH:MM:SS if >= 3600s)."""
    total = max(0, int(round(float(seconds))))
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    if h > 0:
        return f"{h:02d}:{m:02d}:{s:02d}"
    return f"{m:02d}:{s:02d}"


def _normalize_caption_items(raw: Any) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for item in raw or []:
        if isinstance(item, dict):
            text = str(item.get("text") or "").strip()
            start = item.get("start") or 0.0
        else:
            text = str(getattr(item, "text", "") or "").strip()
            start = getattr(item, "start", 0.0) or 0.0
        if text:
            out.append({"start": float(start), "text": re.sub(r"\s+", " ", text)})
    return out


def fetch_youtube_captions(
    video_url: str,
    *,
    languages: tuple[str, ...] | list[str] = DEFAULT_PREFERRED_LANGUAGES,
    cache_dir: Path | None = None,
    return_source: bool = False,
) -> list[dict[str, Any]] | tuple[list[dict[str, Any]], str]:
    """Fetch timestamped captions via disk cache + youtube_transcript_api v1.2.x (with legacy fallback); fail-soft."""
    vid = extract_youtube_id(video_url)
    if not vid:
        return ([], "none") if return_source else []

    cdir = Path(cache_dir) if cache_dir is not None else DEFAULT_TRANSCRIPT_CACHE_DIR
    cache_file = cdir / f"{vid}.json"
    if cache_file.exists():
        try:
            cached = json.loads(cache_file.read_text(encoding="utf-8"))
            items = _normalize_caption_items(cached.get("captions") if isinstance(cached, dict) else cached)
            if items:
                return (items, "cache") if return_source else items
        except Exception:
            pass

    langs = list(languages or DEFAULT_PREFERRED_LANGUAGES)
    out: list[dict[str, Any]] = []
    try:
        from youtube_transcript_api import YouTubeTranscriptApi  # type: ignore

        raw: Any = None
        api = YouTubeTranscriptApi()
        if hasattr(api, "fetch"):
            try:
                fetched = api.fetch(vid, languages=langs)
                raw = fetched.to_raw_data() if hasattr(fetched, "to_raw_data") else list(fetched)
            except Exception:
                if hasattr(api, "list"):
                    tlist = list(api.list(vid))
                    manual = [t for t in tlist if not getattr(t, "is_generated", False)]
                    generated = [t for t in tlist if getattr(t, "is_generated", False)]
                    ordered = manual + generated
                    if ordered:
                        fetched = ordered[0].fetch()
                        raw = fetched.to_raw_data() if hasattr(fetched, "to_raw_data") else list(fetched)
        elif hasattr(YouTubeTranscriptApi, "get_transcript"):
            raw = YouTubeTranscriptApi.get_transcript(vid, languages=langs)

        out = _normalize_caption_items(raw)
    except Exception:
        out = []

    if out:
        try:
            cdir.mkdir(parents=True, exist_ok=True)
            cache_file.write_text(
                json.dumps({"video_id": vid, "captions": out}, ensure_ascii=False),
                encoding="utf-8",
            )
        except Exception:
            pass
        return (out, "youtube_api") if return_source else out

    return ([], "none") if return_source else []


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


def extract_chapters_from_captions(
    captions: list[dict[str, Any]],
    *,
    max_chapters: int = 8,
) -> list[dict[str, Any]]:
    """Distill timestamped captions into 4-8 clean clickable chapters/key moments."""
    clean_caps = _normalize_caption_items(captions)
    if not clean_caps:
        return []
    limit = max(1, min(8, int(max_chapters)))
    if len(clean_caps) <= limit:
        selected = clean_caps
    else:
        target = max(4, limit)
        step = len(clean_caps) / target
        selected = []
        seen_idx: set[int] = set()
        for i in range(target):
            idx = min(len(clean_caps) - 1, int(i * step))
            if idx not in seen_idx:
                seen_idx.add(idx)
                selected.append(clean_caps[idx])

    chapters: list[dict[str, Any]] = []
    for item in selected:
        start = float(item["start"])
        text = item["text"]
        words = text.split()
        short_title = " ".join(words[:7]).rstrip(".,;:")
        if len(words) > 7:
            short_title += "…"
        chapters.append({
            "start": round(start, 2),
            "formatted_time": format_timestamp(start),
            "title": short_title or format_timestamp(start),
            "summary": text[:160],
        })
    return chapters


class VideoTimeMachineEngine:
    """Matches user lecture queries to exact video timestamps and extracts clickable chapters."""

    def __init__(
        self,
        *,
        model: str = DEFAULT_OLLAMA_MODEL,
        base_url: str = DEFAULT_OLLAMA_BASE_URL,
        cache_dir: Path | None = None,
        chat_fn: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
    ) -> None:
        self.model = model
        self.base_url = base_url.rstrip("/")
        self.cache_dir = cache_dir
        self._chat_fn = chat_fn

    def _resolve_captions(
        self,
        *,
        video_url: str = "",
        captions: list[dict[str, Any]] | None = None,
        transcript_source: str = "",
    ) -> tuple[list[dict[str, Any]], str, str]:
        vid = extract_youtube_id(video_url) or ""
        caps = _normalize_caption_items(captions or [])
        # On YouTube, prefer full transcript via youtube_transcript_api/cache over a 1-line live .ytp-caption-segment
        if vid and (not caps or transcript_source == "dom_caption"):
            fetched, src = fetch_youtube_captions(
                video_url,
                cache_dir=self.cache_dir,
                return_source=True,
            )
            if fetched:
                return fetched, src, vid
        if caps:
            return caps, (transcript_source or "dom_track"), vid
        if video_url:
            fetched, src = fetch_youtube_captions(
                video_url,
                cache_dir=self.cache_dir,
                return_source=True,
            )
            return fetched, src, vid
        return [], "none", vid

    def jump(
        self,
        *,
        query: str,
        video_url: str = "",
        captions: list[dict[str, Any]] | None = None,
        transcript_source: str = "",
        timeout: float = 6.0,
    ) -> dict[str, Any]:
        caps, src, vid = self._resolve_captions(
            video_url=video_url,
            captions=captions,
            transcript_source=transcript_source,
        )

        best = score_captions(query, caps)
        if best is None:
            return {
                "ok": True,
                "video_id": vid,
                "timestamp_sec": 0.0,
                "formatted_time": "00:00",
                "matched_caption": "",
                "summary": f"No timestamped captions found for '{query}'.",
                "source": "deterministic_fallback",
                "transcript_source": src,
                "local": True,
            }

        ts = float(best["start"])
        matched = best["text"]
        summary = f"Jumped to {format_timestamp(ts)}: {matched}"
        source = "bm25_local"

        # Optional lightweight local Ollama semantic timestamp + summary refinement (fail-soft)
        if self._chat_fn is not None or len(caps) > 1:
            try:
                if len(caps) > 3:
                    # Sample up to 14 evenly-spaced transcript segments (including start & end) so semantic queries
                    # like "last game" can match segments even without exact keyword overlap.
                    step = max(1, len(caps) // 14)
                    sampled = [caps[i] for i in range(0, len(caps), step)][:14]
                    if best and all(abs(c["start"] - ts) > 1.0 for c in sampled):
                        sampled.insert(0, {"start": ts, "text": matched})
                    cand_lines = "\n".join(
                        f"[{format_timestamp(c['start'])}] {c['text'][:110]}" for c in sampled[:14]
                    )
                    prompt_text = (
                        f"User asked: {query}\n"
                        f"Transcript moments:\n{cand_lines}\n"
                        "Pick the single best matching timestamp [MM:SS] from the list above, "
                        "then write one crisp 1-sentence explanation. Format: [MM:SS] explanation"
                    )
                else:
                    prompt_text = (
                        f"User asked: {query}\n"
                        f"Matched video caption at {format_timestamp(ts)}: {matched}\n"
                        "Write one crisp 1-sentence explanation of what this slide/segment covers."
                    )
                payload = {
                    "model": self.model,
                    "stream": False,
                    "keep_alive": "10m",
                    "messages": [{"role": "user", "content": prompt_text}],
                    "options": {"num_predict": 80, "temperature": 0.1},
                }
                if self._chat_fn is not None:
                    data = self._chat_fn(payload)
                else:
                    r = httpx.post(f"{self.base_url}/api/chat", json=payload, timeout=timeout)
                    r.raise_for_status()
                    data = r.json()
                txt = str(((data or {}).get("message") or {}).get("content") or "").strip()
                if txt:
                    if len(caps) > 3:
                        m_ts = re.search(r"\[?(\d{1,2}):(\d{2})(?::(\d{2}))?\]?", txt)
                        if m_ts:
                            picked_sec = (
                                int(m_ts.group(1)) * 3600 + int(m_ts.group(2)) * 60 + int(m_ts.group(3))
                                if m_ts.group(3) is not None
                                else int(m_ts.group(1)) * 60 + int(m_ts.group(2))
                            )
                            nearest = min(caps, key=lambda c: abs(float(c["start"]) - picked_sec))
                            ts = float(nearest["start"])
                            matched = nearest["text"]
                    summary = txt[:220]
                    source = "ollama"
            except Exception:
                pass

        return {
            "ok": True,
            "video_id": vid,
            "timestamp_sec": ts,
            "formatted_time": format_timestamp(ts),
            "matched_caption": matched,
            "summary": summary,
            "source": source,
            "transcript_source": src,
            "local": True,
        }

    def chapters(
        self,
        *,
        video_url: str = "",
        captions: list[dict[str, Any]] | None = None,
        transcript_source: str = "",
        title: str = "",
        duration: float = 0.0,
        max_chapters: int = 8,
    ) -> dict[str, Any]:
        caps, src, vid = self._resolve_captions(
            video_url=video_url,
            captions=captions,
            transcript_source=transcript_source,
        )
        items = extract_chapters_from_captions(caps, max_chapters=max_chapters)
        if not items and float(duration or 0) > 20.0:
            dur = float(duration)
            labels = ["Opening", "Early Section", "Midpoint", "Late Section", "Final Segment"]
            items = []
            for idx, lbl in enumerate(labels):
                sec = round((dur * 0.85) * (idx / (len(labels) - 1)), 2)
                items.append({
                    "start": sec,
                    "formatted_time": format_timestamp(sec),
                    "title": lbl,
                    "summary": f"{lbl} at {format_timestamp(sec)}",
                })
            src = "video_duration"
        summary_text = " ".join(c["summary"] for c in items[:5])[:500]
        return {
            "ok": True,
            "video_id": vid,
            "title": str(title or "").strip(),
            "chapters": items,
            "captions": caps[:60],
            "summary_text": summary_text,
            "transcript_source": src,
            "local": True,
        }
