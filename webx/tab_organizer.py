"""Deterministic Tab Classifier & Duplicate Detector for 1-Click Smart Tab Organizer."""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import urlparse, urlunparse

GROUP_COLORS: dict[str, str] = {
    "Shopping": "green",
    "Forms & Portals": "orange",
    "Study & Docs": "blue",
    "Media": "purple",
    "Other": "grey",
}

_SHOPPING_DOMAINS = (
    "amazon.",
    "flipkart.",
    "ebay.",
    "ikea.",
    "croma.",
    "myntra.",
    "walmart.",
)
_SHOPPING_URL_RE = re.compile(r"(/search\b|[?&](?:k|_nkw)=|/dp/|/product\b|/gp/product/)", re.I)

_FORMS_RE = re.compile(
    r"(docs\.google\.com/forms|\b(?:forms?|checkout|apply|register|application|survey)\b)",
    re.I,
)

_STUDY_DOMAINS = (
    "wikipedia.org",
    "developer.mozilla.org",
    "github.com",
    "stackoverflow.com",
    "arxiv.org",
    "medium.com",
    "claude.ai",
    "gemini.google.com",
    "chatgpt.com",
)
_STUDY_RE = re.compile(r"(\b(?:docs|documentation|policy|terms|wiki|tutorial|guide)\b|/wiki/)", re.I)

_MEDIA_DOMAINS = (
    "youtube.com",
    "youtu.be",
    "spotify.com",
    "twitch.tv",
    "vimeo.com",
    "netflix.com",
)


def normalize_tab_url(url: str) -> str:
    """Normalize a tab URL for duplicate detection (ignore trailing slash and #hash)."""
    raw = str(url or "").strip()
    if not raw:
        return ""
    try:
        parsed = urlparse(raw)
        path = parsed.path.rstrip("/") if parsed.path != "/" else ""
        return urlunparse((
            parsed.scheme.lower(),
            parsed.netloc.lower(),
            path,
            parsed.params,
            parsed.query,
            "",  # strip #hash
        ))
    except Exception:
        return raw.split("#", 1)[0].rstrip("/")


def is_organizable_tab(tab: dict[str, Any]) -> bool:
    """Return True for non-pinned http:// or https:// tabs."""
    if not isinstance(tab, dict):
        return False
    if tab.get("pinned"):
        return False
    url = str(tab.get("url") or "").strip().lower()
    return url.startswith("http://") or url.startswith("https://")


def classify_tab(url: str, title: str = "") -> str:
    """Deterministically categorize a tab into Shopping, Forms & Portals, Study & Docs, Media, or Other."""
    u = str(url or "").strip()
    t = str(title or "").strip()
    combined = f"{u} {t}"
    try:
        host = urlparse(u).netloc.lower()
    except Exception:
        host = ""

    # 1. Forms & Portals (check before general docs.google.com so Google Forms goes here)
    if "docs.google.com/forms" in u.lower() or _FORMS_RE.search(combined):
        return "Forms & Portals"

    # 2. Shopping
    if any(dom in host for dom in _SHOPPING_DOMAINS) or _SHOPPING_URL_RE.search(u):
        return "Shopping"

    # 3. Media
    if any(dom in host for dom in _MEDIA_DOMAINS):
        return "Media"

    # 4. Study & Docs
    if any(dom in host for dom in _STUDY_DOMAINS) or _STUDY_RE.search(combined):
        return "Study & Docs"

    return "Other"


def plan_tab_organization(tabs: list[dict[str, Any]]) -> dict[str, Any]:
    """Classify tabs into native groups (>= 2 tabs per category) and find exact duplicates."""
    eligible = [t for t in tabs if is_organizable_tab(t)]

    seen_urls: dict[str, dict[str, Any]] = {}
    duplicates: list[dict[str, Any]] = []
    unique_tabs: list[dict[str, Any]] = []

    for tab in eligible:
        norm = normalize_tab_url(str(tab.get("url") or ""))
        if norm and norm in seen_urls:
            duplicates.append({
                "tabId": tab.get("id"),
                "title": str(tab.get("title") or tab.get("url") or "Untitled"),
                "url": str(tab.get("url") or ""),
            })
        else:
            if norm:
                seen_urls[norm] = tab
            unique_tabs.append(tab)

    buckets: dict[str, list[dict[str, Any]]] = {name: [] for name in GROUP_COLORS}
    for tab in unique_tabs:
        cat = classify_tab(str(tab.get("url") or ""), str(tab.get("title") or ""))
        buckets.setdefault(cat, []).append(tab)

    groups: list[dict[str, Any]] = []
    singletons: list[dict[str, Any]] = []

    for cat, members in buckets.items():
        if len(members) >= 2:
            groups.append({
                "title": cat,
                "color": GROUP_COLORS.get(cat, "grey"),
                "tabs": [
                    {
                        "tabId": m.get("id"),
                        "title": str(m.get("title") or m.get("url") or "Untitled"),
                        "url": str(m.get("url") or ""),
                    }
                    for m in members
                ],
                "tabIds": [m.get("id") for m in members if m.get("id") is not None],
            })
        else:
            singletons.extend(members)

    return {
        "total_scanned": len(eligible),
        "groups": groups,
        "singletons": [
            {
                "tabId": s.get("id"),
                "title": str(s.get("title") or s.get("url") or "Untitled"),
                "url": str(s.get("url") or ""),
            }
            for s in singletons
        ],
        "duplicates": duplicates,
        "tabs_grouped": sum(len(g["tabIds"]) for g in groups),
    }
