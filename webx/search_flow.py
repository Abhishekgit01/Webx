"""Active search query extraction, search-list ranking, and cross-tab search comparison (Step 1D)."""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import parse_qs, urlparse

from selectolax.lexbor import LexborHTMLParser

from .scoring import filter_search_cards, score_options

SEARCH_QUERY_PARAMS = ("k", "q", "_nkw", "query", "search", "s", "term", "keyword", "search_query", "ntt")

_RESULTS_HEADING_RE = re.compile(
    r"(?:showing\s+)?results\s+for\s+[\"'“]?([^\"'”\n\r]{2,120})[\"'”]?",
    re.I,
)


def normalize_query(query: str) -> str:
    return re.sub(r"\s+", " ", (query or "").strip().lower())


def extract_search_query(url: str = "", html: str = "") -> str:
    """Extract active search query from URL params, filled searchbox DOM, or results heading."""
    if url:
        parsed = urlparse(url)
        qs = parse_qs(parsed.query)
        lower_qs = {k.lower(): v for k, v in qs.items()}
        for param in SEARCH_QUERY_PARAMS:
            vals = lower_qs.get(param)
            if vals and vals[0].strip():
                return re.sub(r"\s+", " ", vals[0].strip())

    if html:
        tree = LexborHTMLParser(html)
        for sel in (
            'input[role="searchbox"]',
            '[role="searchbox"]',
            'input[type="search"]',
            'input[name="k"]',
            'input[name="q"]',
            'input[name="_nkw"]',
            'input[name="query"]',
            'input[name="s"]',
            'input[name="term"]',
            'input[name="keyword"]',
        ):
            for node in tree.css(sel):
                val = (node.attributes.get("value") or "").strip()
                if val:
                    return re.sub(r"\s+", " ", val)

        for heading in tree.css("h1, h2, h3, [role='heading']"):
            txt = heading.text(separator=" ", strip=True)
            m = _RESULTS_HEADING_RE.search(txt)
            if m:
                return re.sub(r"\s+", " ", m.group(1).strip())

    return ""


def rank_search_results(
    cards: list[dict[str, Any]],
    query: str = "",
    *,
    prior_m: float = 25.0,
    priorities: dict[str, Any] | None = None,
    exchange_rates: dict[str, float] | None = None,
) -> dict[str, Any]:
    """Filter noise/accessories/outliers, flag spec mismatches, and score qualifying search cards."""
    filtered = filter_search_cards(cards, query=query)
    # Only exact spec matches compete for winning badges when at least 1 exact match exists
    scoring_pool = filtered["exact_matches"] if filtered["exact_matches"] else filtered["qualifying"]
    scored_res = score_options(
        scoring_pool,
        prior_m=prior_m,
        priorities=priorities,
        exchange_rates=exchange_rates,
    )
    # Sort qualifying cards: exact spec matches first (by value_index desc / price asc), then spec_mismatch
    scored_by_title = {id(o): o for o in scored_res.get("scored", [])}
    _ = scored_by_title
    exact_sorted = sorted(
        scored_res.get("scored", []),
        key=lambda o: (-(o.get("value_index") or 0.0), o.get("price_value") or float("inf")),
    )
    mismatch_cards = [c for c in filtered["qualifying"] if c.get("spec_mismatch")]
    return {
        "query": query,
        "qualifying_count": len(filtered["exact_matches"]) if filtered["exact_matches"] else len(filtered["qualifying"]),
        "filtered_out": filtered["filtered_out"],
        "spec_mismatches": mismatch_cards,
        "ranked": exact_sorted + mismatch_cards,
        **scored_res,
    }


def compare_search_tabs(
    tab_results: list[dict[str, Any]],
    query: str = "",
    *,
    prior_m: float = 25.0,
    exchange_rates: dict[str, float] | None = None,
) -> dict[str, Any]:
    """Combine top qualifying candidates across multiple search tabs into a unified comparison."""
    per_tab: list[dict[str, Any]] = []
    combined_pool: list[dict[str, Any]] = []

    for tab in tab_results:
        tab_id = tab.get("tab_id")
        site = tab.get("site") or tab.get("host") or "Site"
        ranked = rank_search_results(
            tab.get("cards") or [],
            query=query,
            prior_m=prior_m,
            exchange_rates=exchange_rates,
        )
        best = (ranked.get("badges") or {}).get("best_value") or (ranked.get("badges") or {}).get("lowest_price")
        per_tab.append({"tab_id": tab_id, "site": site, "best": best, "qualifying_count": ranked["qualifying_count"]})
        for card in ranked.get("ranked", []):
            if not card.get("spec_mismatch"):
                enriched = dict(card)
                enriched["tab_id"] = tab_id
                enriched["site"] = site
                combined_pool.append(enriched)

    unified = score_options(combined_pool, prior_m=prior_m, exchange_rates=exchange_rates)
    return {
        "query": query,
        "per_tab_winners": per_tab,
        "unified": unified,
    }
