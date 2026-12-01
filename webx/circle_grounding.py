"""Free zero-key entity grounding for Circle-to-Search (Wikipedia + DuckDuckGo), PII-gated."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import html
import os
import re
from typing import Any, Callable
from urllib.parse import quote, quote_plus

import httpx

from webx import pii

USER_AGENT = "WebxLocalAgent/1.0 (+https://github.com/Abhishekgit01/Webx)"
DEFAULT_GROUNDING_TIMEOUT = 3.5

_HTML_TAG_RE = re.compile(r"<[^>]+>")
_NOISE_SUFFIX_RE = re.compile(
    r"(?:\s*[-–|]\s*(?:brave search|google search|wikipedia|pinterest|youtube|reddit|know your meme).*$)",
    re.I,
)
_NOISE_PHRASE_RE = re.compile(
    r"\b(?:meme template|blank template|hd wallpaper|stock photo|royalty free|pin|image|photo)\b",
    re.I,
)


def clean_search_query(raw_query: str) -> str:
    """Clean punctuation/search-engine noise from a Circle-to-Search query."""
    s = str(raw_query or "").replace("_", " ")
    s = _NOISE_SUFFIX_RE.sub("", s)
    s = _NOISE_PHRASE_RE.sub(" ", s)
    s = re.sub(r"[^\w\s'&.-]+", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s[:120]


def check_grounding_allowed(query: str, *, offline_only: bool = False) -> tuple[bool, str | None]:
    """Fail-closed PII & offline-mode check before any outbound grounding request."""
    if offline_only or os.getenv("WEBX_OFFLINE_ONLY", "").strip().lower() in ("1", "true", "yes"):
        return False, "offline_mode"
    cleaned = str(query or "").strip()
    if not cleaned:
        return False, "empty_query"
    if pii.contains_pii(cleaned):
        return False, "pii_detected"
    return True, None


def _strip_html(text: str) -> str:
    unescaped = html.unescape(str(text or ""))
    return re.sub(r"\s+", " ", _HTML_TAG_RE.sub(" ", unescaped)).strip()


def _default_http_get(url: str, headers: dict[str, str], timeout: float) -> dict[str, Any] | None:
    try:
        r = httpx.get(url, headers=headers, timeout=timeout, follow_redirects=True)
        if r.status_code >= 400:
            return None
        data = r.json()
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def _fetch_wikipedia_grounding(
    query: str,
    http_get: Callable[[str, dict[str, str], float], dict[str, Any] | None],
    timeout: float,
) -> tuple[list[str], list[dict[str, str]]]:
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
    search_url = (
        "https://en.wikipedia.org/w/api.php"
        f"?action=query&list=search&srsearch={quote_plus(query)}&srlimit=3&srprop=snippet&format=json"
    )
    data = http_get(search_url, headers, timeout)
    if not isinstance(data, dict):
        return [], []
    hits = ((data.get("query") or {}).get("search")) or []
    if not isinstance(hits, list) or not hits:
        return [], []

    snippets: list[str] = []
    sources: list[dict[str, str]] = []
    top_title = ""
    for hit in hits[:3]:
        if not isinstance(hit, dict):
            continue
        title = str(hit.get("title") or "").strip()
        snip = _strip_html(str(hit.get("snippet") or ""))
        if title and not top_title:
            top_title = title
        if snip:
            snippets.append(f"Wikipedia ({title}): {snip}" if title else snip)

    if top_title:
        summary_url = f"https://en.wikipedia.org/api/rest_v1/page/summary/{quote(top_title.replace(' ', '_'))}"
        summary_data = http_get(summary_url, headers, timeout)
        page_url = f"https://en.wikipedia.org/wiki/{quote(top_title.replace(' ', '_'))}"
        if isinstance(summary_data, dict):
            extract = str(summary_data.get("extract") or "").strip()
            if extract:
                snippets.insert(0, f"Wikipedia ({top_title}): {extract[:450]}")
            desktop = ((summary_data.get("content_urls") or {}).get("desktop")) or {}
            if isinstance(desktop, dict) and desktop.get("page"):
                page_url = str(desktop["page"])
        sources.append({"name": "Wikipedia", "title": top_title, "url": page_url})

    return snippets, sources


def _fetch_ddg_grounding(
    query: str,
    http_get: Callable[[str, dict[str, str], float], dict[str, Any] | None],
    timeout: float,
) -> tuple[list[str], list[dict[str, str]]]:
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
    ddg_url = f"https://api.duckduckgo.com/?q={quote_plus(query)}&format=json&no_html=1&skip_disambig=1"
    data = http_get(ddg_url, headers, timeout)
    if not isinstance(data, dict):
        return [], []

    snippets: list[str] = []
    sources: list[dict[str, str]] = []
    heading = str(data.get("Heading") or "").strip()
    abstract = str(data.get("AbstractText") or "").strip()
    abstract_url = str(data.get("AbstractURL") or "").strip()
    if abstract:
        snippets.append(f"DuckDuckGo ({heading}): {abstract[:400]}" if heading else abstract[:400])
        sources.append({"name": "DuckDuckGo", "title": heading or query, "url": abstract_url})

    related = data.get("RelatedTopics") or []
    if isinstance(related, list):
        for item in related[:3]:
            if isinstance(item, dict) and item.get("Text"):
                snippets.append(f"DuckDuckGo: {str(item['Text']).strip()[:240]}")

    return snippets, sources


def ground_entity(
    query: str,
    *,
    offline_only: bool = False,
    http_get: Callable[[str, dict[str, str], float], dict[str, Any] | None] | None = None,
    timeout: float = DEFAULT_GROUNDING_TIMEOUT,
) -> dict[str, Any]:
    """Run PII-gated Wikipedia + DuckDuckGo grounding for a cleaned query."""
    raw = str(query or "").strip()
    allowed_raw, reason_raw = check_grounding_allowed(raw, offline_only=offline_only)
    if not allowed_raw:
        return {
            "grounded": False,
            "query": "",
            "snippets": [],
            "sources": [],
            "grounding_skipped_reason": reason_raw,
        }
    cleaned = clean_search_query(raw)
    allowed, reason = check_grounding_allowed(cleaned, offline_only=offline_only)
    if not allowed:
        return {
            "grounded": False,
            "query": cleaned,
            "snippets": [],
            "sources": [],
            "grounding_skipped_reason": reason,
        }

    getter = http_get or _default_http_get
    snippets: list[str] = []
    sources: list[dict[str, str]] = []

    with ThreadPoolExecutor(max_workers=2) as pool:
        fut_wiki = pool.submit(_fetch_wikipedia_grounding, cleaned, getter, timeout)
        fut_ddg = pool.submit(_fetch_ddg_grounding, cleaned, getter, timeout)
        try:
            w_snips, w_srcs = fut_wiki.result(timeout=timeout + 1.0)
            snippets.extend(w_snips)
            sources.extend(w_srcs)
        except Exception:
            pass
        try:
            d_snips, d_srcs = fut_ddg.result(timeout=timeout + 1.0)
            snippets.extend(d_snips)
            sources.extend(d_srcs)
        except Exception:
            pass

    return {
        "grounded": bool(snippets),
        "query": cleaned,
        "snippets": snippets[:5],
        "sources": sources[:4],
        "grounding_skipped_reason": None if snippets else "no_results",
    }
