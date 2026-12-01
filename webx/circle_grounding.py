"""Free zero-key entity grounding for Circle-to-Search (Wikipedia + DuckDuckGo), PII-gated."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import html
from html.parser import HTMLParser
import os
import re
from typing import Any, Callable
from urllib.parse import parse_qs, quote, quote_plus, unquote, urlparse

import httpx

from webx import pii

USER_AGENT = "WebxLocalAgent/1.0"
DEFAULT_GROUNDING_TIMEOUT = 4.0

_HTML_TAG_RE = re.compile(r"<[^>]+>")
_FROM_CHROME_RE = re.compile(r"\bfrom\s+[^-–|]+-\s*(?:brave search|google search|bing|duckduckgo)\b", re.I)
_NOISE_SUFFIX_RE = re.compile(
    r"(?:\s*[-–|]\s*(?:brave search|google search|wikipedia|pinterest|youtube|reddit|know your meme).*$)",
    re.I,
)
_NOISE_PHRASE_RE = re.compile(
    r"\b(?:meme template|blank template|hd wallpaper|stock photo|royalty free|pin)\b",
    re.I,
)
_STOPWORDS = frozenset({
    "the", "a", "an", "of", "in", "on", "to", "for", "and", "or", "is", "are",
    "as", "at", "by", "from", "with", "meme", "image", "photo", "template", "pic", "picture",
})


def clean_search_query(raw_query: str) -> str:
    """Clean boilerplate noise while preserving up to 12 meaningful words intact."""
    s = str(raw_query or "")
    s = _FROM_CHROME_RE.sub(" ", s)
    s = _NOISE_SUFFIX_RE.sub("", s)
    s = _NOISE_PHRASE_RE.sub(" ", s)
    s = re.sub(r"(?:^|\s)_+(?:\s|$)", " ", s)
    s = s.replace("_", " ")
    s = re.sub(r"[^\w\s'&.-]+", " ", s)
    words = [w for w in re.sub(r"\s+", " ", s).strip().split(" ") if w]
    return " ".join(words[:12])[:140]


def distinctive_tokens(text: str) -> list[str]:
    """Return ordered unique distinctive lowercase tokens excluding stopwords."""
    raw_tokens = re.findall(r"[a-z0-9']+", str(text or "").lower())
    out: list[str] = []
    seen: set[str] = set()
    for tok in raw_tokens:
        tok_clean = tok.strip("'")
        if len(tok_clean) < 2 or tok_clean in _STOPWORDS:
            continue
        if tok_clean not in seen:
            seen.add(tok_clean)
            out.append(tok_clean)
    return out


def score_candidate_relevance(query: str, candidate_text: str) -> tuple[bool, float, int]:
    """Strict relevance gate: require >=2 matching distinctive tokens and >=35% overlap when query has >=3."""
    q_tokens = distinctive_tokens(query)
    if not q_tokens:
        return False, 0.0, 0
    c_set = set(distinctive_tokens(candidate_text))
    hits = sum(1 for t in q_tokens if t in c_set)
    ratio = hits / len(q_tokens)
    min_hits = 1 if len(q_tokens) == 1 else 2
    if hits < min_hits:
        return False, ratio, hits
    if len(q_tokens) >= 3 and ratio < 0.35:
        return False, ratio, hits
    return True, ratio, hits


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


def _default_http_get_text(url: str, headers: dict[str, str], timeout: float) -> str | None:
    try:
        r = httpx.get(url, headers=headers, timeout=timeout, follow_redirects=True)
        if r.status_code >= 400:
            return None
        return r.text
    except Exception:
        return None


class _DDGHtmlParser(HTMLParser):
    """Stdlib HTMLParser extracting organic title, snippet, and URL from html.duckduckgo.com."""

    def __init__(self) -> None:
        super().__init__()
        self.results: list[dict[str, str]] = []
        self._in_title = False
        self._in_snippet = False
        self._cur_title: list[str] = []
        self._cur_snippet: list[str] = []
        self._cur_url = ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = dict(attrs)
        cls = str(attr_map.get("class") or "")
        if tag == "a" and "result__a" in cls:
            self._in_title = True
            self._cur_title = []
            href = str(attr_map.get("href") or "").strip()
            if "uddg=" in href:
                qs = parse_qs(urlparse(href).query)
                if qs.get("uddg"):
                    href = unquote(qs["uddg"][0])
            self._cur_url = href
        elif "result__snippet" in cls:
            self._in_snippet = True
            self._cur_snippet = []

    def handle_endtag(self, tag: str) -> None:
        if tag == "a" and self._in_title:
            self._in_title = False
        elif self._in_snippet and tag in ("a", "div", "span"):
            self._in_snippet = False
            title = re.sub(r"\s+", " ", "".join(self._cur_title)).strip()
            snippet = re.sub(r"\s+", " ", "".join(self._cur_snippet)).strip()
            if title or snippet:
                self.results.append({"title": title, "snippet": snippet, "url": self._cur_url})
            self._cur_title = []
            self._cur_snippet = []
            self._cur_url = ""

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self._cur_title.append(data)
        elif self._in_snippet:
            self._cur_snippet.append(data)


def parse_ddg_html_results(html_text: str, limit: int = 3) -> list[dict[str, str]]:
    """Parse top organic title/snippet/url results from DuckDuckGo HTML."""
    parser = _DDGHtmlParser()
    try:
        parser.feed(str(html_text or ""))
        parser.close()
    except Exception:
        return []
    return [r for r in parser.results if (r.get("title") or r.get("snippet"))][:limit]


def _fetch_ddg_html_grounding(
    query: str,
    http_get_text: Callable[[str, dict[str, str], float], str | None],
    timeout: float,
) -> list[dict[str, str]]:
    headers = {"User-Agent": USER_AGENT, "Accept": "text/html"}
    url = f"https://html.duckduckgo.com/html/?q={quote_plus(query)}"
    raw_html = http_get_text(url, headers, timeout)
    if not raw_html:
        return []
    parsed = parse_ddg_html_results(raw_html, limit=4)
    candidates: list[dict[str, str]] = []
    for item in parsed:
        title = item.get("title") or query
        snip = item.get("snippet") or ""
        if snip or title:
            candidates.append({
                "name": "DuckDuckGo",
                "title": title,
                "url": item.get("url") or "",
                "snippet": f"Web ({title}): {snip}" if snip else title,
            })
    return candidates


def _fetch_wikipedia_grounding(
    query: str,
    http_get: Callable[[str, dict[str, str], float], dict[str, Any] | None],
    timeout: float,
) -> list[dict[str, str]]:
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
    search_url = (
        "https://en.wikipedia.org/w/api.php"
        f"?action=query&list=search&srsearch={quote_plus(query)}&srlimit=3&srprop=snippet&format=json"
    )
    data = http_get(search_url, headers, timeout)
    if not isinstance(data, dict):
        return []
    hits = ((data.get("query") or {}).get("search")) or []
    if not isinstance(hits, list) or not hits:
        return []

    candidates: list[dict[str, str]] = []
    for hit in hits[:3]:
        if not isinstance(hit, dict):
            continue
        title = str(hit.get("title") or "").strip()
        snip = _strip_html(str(hit.get("snippet") or ""))
        if title or snip:
            page_url = f"https://en.wikipedia.org/wiki/{quote(title.replace(' ', '_'))}" if title else ""
            candidates.append({
                "name": "Wikipedia",
                "title": title,
                "url": page_url,
                "snippet": f"Wikipedia ({title}): {snip}" if title else snip,
            })

    # Fetch full REST summary only if the top Wikipedia hit passes our relevance gate
    if candidates:
        top = candidates[0]
        passed, _ratio, _hits = score_candidate_relevance(query, f"{top['title']} {top['snippet']}")
        if passed and top["title"]:
            summary_url = f"https://en.wikipedia.org/api/rest_v1/page/summary/{quote(top['title'].replace(' ', '_'))}"
            summary_data = http_get(summary_url, headers, timeout)
            if isinstance(summary_data, dict):
                extract = str(summary_data.get("extract") or "").strip()
                if extract:
                    top["snippet"] = f"Wikipedia ({top['title']}): {extract[:450]}"
                desktop = ((summary_data.get("content_urls") or {}).get("desktop")) or {}
                if isinstance(desktop, dict) and desktop.get("page"):
                    top["url"] = str(desktop["page"])

    return candidates


def _fetch_ddg_grounding(
    query: str,
    http_get: Callable[[str, dict[str, str], float], dict[str, Any] | None],
    timeout: float,
) -> list[dict[str, str]]:
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
    ddg_url = f"https://api.duckduckgo.com/?q={quote_plus(query)}&format=json&no_html=1&skip_disambig=1"
    data = http_get(ddg_url, headers, timeout)
    if not isinstance(data, dict):
        return []

    candidates: list[dict[str, str]] = []
    heading = str(data.get("Heading") or "").strip()
    abstract = str(data.get("AbstractText") or "").strip()
    abstract_url = str(data.get("AbstractURL") or "").strip()
    if abstract:
        candidates.append({
            "name": "DuckDuckGo",
            "title": heading or query,
            "url": abstract_url,
            "snippet": f"DuckDuckGo ({heading}): {abstract[:400]}" if heading else abstract[:400],
        })
    return candidates


def ground_entity(
    query: str,
    *,
    offline_only: bool = False,
    http_get: Callable[[str, dict[str, str], float], dict[str, Any] | None] | None = None,
    http_get_text: Callable[[str, dict[str, str], float], str | None] | None = None,
    timeout: float = DEFAULT_GROUNDING_TIMEOUT,
) -> dict[str, Any]:
    """Run PII-gated Wikipedia + DuckDuckGo HTML/JSON grounding with strict relevance filtering."""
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
    if http_get_text is not None:
        text_getter = http_get_text
    elif http_get is not None:
        text_getter = lambda *_args, **_kwargs: None
    else:
        text_getter = _default_http_get_text
    raw_candidates: list[dict[str, str]] = []

    with ThreadPoolExecutor(max_workers=3) as pool:
        fut_wiki = pool.submit(_fetch_wikipedia_grounding, cleaned, getter, timeout)
        fut_ddg_html = pool.submit(_fetch_ddg_html_grounding, cleaned, text_getter, timeout)
        fut_ddg_json = pool.submit(_fetch_ddg_grounding, cleaned, getter, timeout)
        for fut in (fut_ddg_html, fut_wiki, fut_ddg_json):
            try:
                raw_candidates.extend(fut.result(timeout=timeout + 1.0))
            except Exception:
                pass

    # Relevance gate: discard low-overlap / unrelated candidates (e.g. "Doge (meme)")
    scored_candidates: list[tuple[float, int, dict[str, str]]] = []
    for cand in raw_candidates:
        combined = f"{cand.get('title', '')} {cand.get('snippet', '')}"
        passed, ratio, hits = score_candidate_relevance(cleaned, combined)
        if passed:
            scored_candidates.append((ratio, hits, cand))

    scored_candidates.sort(key=lambda item: (item[0], item[1]), reverse=True)

    snippets: list[str] = []
    sources: list[dict[str, str]] = []
    seen_urls: set[str] = set()
    for _ratio, _hits, cand in scored_candidates:
        snip = cand.get("snippet", "")
        if snip and snip not in snippets:
            snippets.append(snip)
        src_url = cand.get("url", "")
        if cand.get("title") and src_url not in seen_urls:
            if src_url:
                seen_urls.add(src_url)
            sources.append({"name": cand.get("name", "Web"), "title": cand.get("title", ""), "url": src_url})

    return {
        "grounded": bool(snippets),
        "query": cleaned,
        "snippets": snippets[:5],
        "sources": sources[:4],
        "grounding_skipped_reason": None if snippets else "no_relevant_results",
    }
