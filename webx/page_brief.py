"""Smart Page Brief ("What matters on this page?") — Step 5.

Deterministically inspects any webpage (0 ms, no LLM required) to produce:
- A page type badge (Product Search, Product Page, Form / Application,
  Article / Policy, Checkout / Traps, or Web Page)
- A concise 2-3 line TL;DR from title, main heading, and top lead sentences
- Context-aware action pills driven by live element counts on the page
"""

from __future__ import annotations

import re
from typing import Any

import trafilatura
from selectolax.lexbor import LexborHTMLParser as HTMLParser

from webx.form_autopilot import is_sensitive_control
from webx.price_history import supports_price_history
from webx.table_ripper import extract_tables
from webx.trap_shield import scan_page_traps


def _clean_text(text: str) -> str:
    return re.sub(r"\s+", " ", str(text or "")).strip()


def _detect_page_type(
    url: str,
    title: str,
    *,
    listing_cards: int,
    form_fields: int,
    traps_count: int,
    has_price: bool,
) -> str:
    u = (url or "").lower()
    t = (title or "").lower()
    if traps_count >= 1 and any(k in u or k in t for k in ("checkout", "cart", "subscribe", "billing", "payment")):
        return "Checkout / Traps"
    if listing_cards >= 4 or any(k in u for k in ("/search", "?k=", "?q=", "_nkw=")):
        return "Product Search"
    if form_fields >= 3 or any(k in u or k in t for k in ("apply", "register", "signup", "form", "application")):
        return "Form / Application"
    if any(k in u or k in t for k in ("policy", "terms", "privacy", "faq", "help", "article", "guide", "docs")):
        return "Article / Policy"
    if has_price:
        return "Product Page"
    if traps_count >= 1:
        return "Checkout / Traps"
    return "Web Page"


def _extract_tldr_lines(html: str, title: str) -> list[str]:
    tree = HTMLParser(html or "")
    h1_node = tree.css_first("h1")
    h1_text = _clean_text(h1_node.text()) if h1_node else ""
    clean_title = _clean_text(title)
    if not clean_title:
        title_node = tree.css_first("title")
        clean_title = _clean_text(title_node.text()) if title_node else ""

    lines: list[str] = []
    headline = h1_text or clean_title
    if headline:
        lines.append(headline[:120])

    extracted = ""
    try:
        extracted = trafilatura.extract(html or "", include_comments=False, include_tables=False) or ""
    except Exception:
        extracted = ""

    lead_source = _clean_text(extracted)
    if not lead_source:
        paras = [_clean_text(p.text()) for p in tree.css("main p, article p, p") if len(_clean_text(p.text())) >= 28]
        lead_source = " ".join(paras[:3])

    if lead_source:
        sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", lead_source) if len(s.strip()) >= 20]
        for s in sentences:
            if headline and s.lower() == headline.lower():
                continue
            clipped = s if len(s) <= 130 else s[:127].rstrip() + "…"
            lines.append(clipped)
            if len(lines) >= 3:
                break

    if not lines:
        lines.append("Active webpage loaded and ready for Webx inspection.")
    return lines[:3]


def _count_listing_cards(tree: HTMLParser) -> int:
    selectors = [
        "[data-component-type='s-search-result']",
        ".s-item",
        ".product-card",
        ".product-item",
        "[data-asin]",
        "article.product_pod",
    ]
    best = 0
    for sel in selectors:
        cnt = len(tree.css(sel))
        if cnt > best:
            best = cnt
    return best


def _count_fillable_fields(tree: HTMLParser) -> int:
    count = 0
    for node in tree.css("input, select, textarea"):
        tag = node.tag.lower()
        attrs = node.attributes or {}
        itype = (attrs.get("type") or ("text" if tag == "input" else tag)).lower()
        if itype in {"hidden", "submit", "button", "reset", "image", "checkbox", "radio", "file"}:
            continue
        name = attrs.get("name") or ""
        id_attr = attrs.get("id") or ""
        placeholder = attrs.get("placeholder") or ""
        aria = attrs.get("aria-label") or ""
        ac = attrs.get("autocomplete") or ""
        if is_sensitive_control({
            "type": itype,
            "name": name,
            "id": id_attr,
            "aria-label": aria,
            "placeholder": placeholder,
            "autocomplete": ac,
        }):
            continue
        count += 1
    return count


def _count_unlabeled_controls(tree: HTMLParser) -> int:
    unlabeled = 0
    for node in tree.css("button, [role='button'], input:not([type='hidden'])"):
        attrs = node.attributes or {}
        has_label = bool(
            _clean_text(node.text())
            or _clean_text(attrs.get("aria-label") or "")
            or _clean_text(attrs.get("title") or "")
            or _clean_text(attrs.get("placeholder") or "")
            or _clean_text(attrs.get("value") or "")
        )
        if not has_label:
            unlabeled += 1
    return unlabeled


def build_action_pills(counts: dict[str, int]) -> list[dict[str, Any]]:
    """Build live context-aware action pills from page counts."""
    pills: list[dict[str, Any]] = []
    if counts.get("listing_cards", 0) >= 4:
        n = counts["listing_cards"]
        pills.append({"id": "compare_search", "label": f"Compare {n} results across tabs", "count": n})
    if counts.get("form_fields", 0) >= 3:
        n = counts["form_fields"]
        pills.append({"id": "autofill_form", "label": f"Autofill {n} form fields", "count": n})
    if counts.get("traps", 0) >= 1:
        n = counts["traps"]
        pills.append({"id": "disarm_traps", "label": f"Disarm {n} page traps", "count": n})
    if counts.get("table_rows", 0) >= 3:
        n = counts["table_rows"]
        pills.append({"id": "inspect_table", "label": f"Inspect table ({n} rows)", "count": n})
    if counts.get("has_price_history", 0) >= 1:
        pills.append({"id": "price_history", "label": "Check price history", "count": 0})
    if counts.get("unlabeled_controls", 0) >= 1:
        n = counts["unlabeled_controls"]
        pills.append({"id": "heal_a11y", "label": f"Heal {n} unlabeled controls", "count": n})
    pills.append({"id": "toggle_explain", "label": "Toggle Cursor Explain", "count": 0})
    return pills


def generate_page_brief(url: str, html: str, title: str = "") -> dict[str, Any]:
    """Generate Smart Page Brief for an HTML document."""
    tree = HTMLParser(html or "")
    listing_cards = _count_listing_cards(tree)
    form_fields = _count_fillable_fields(tree)
    unlabeled = _count_unlabeled_controls(tree)

    tables = extract_tables(html or "")
    table_rows = tables[0]["row_count"] if tables else 0

    trap_scan = scan_page_traps(html, url)
    traps_count = len(trap_scan.get("traps", []))
    if trap_scan.get("cookie_banner", {}).get("present") and traps_count == 0:
        traps_count = 1

    body_text = _clean_text(tree.body.text()) if tree.body else ""
    has_price = bool(re.search(r"(?:\$|€|£|₹)\s*\d[\d,]*(?:\.\d{2})?", body_text))
    has_ph = supports_price_history(url) or (has_price and any(store in (url or "").lower() for store in ("amazon", "flipkart", "myntra", "croma")))

    page_type = _detect_page_type(
        url,
        title,
        listing_cards=listing_cards,
        form_fields=form_fields,
        traps_count=traps_count,
        has_price=has_price,
    )
    tldr_lines = _extract_tldr_lines(html, title)
    counts = {
        "listing_cards": listing_cards,
        "form_fields": form_fields,
        "traps": traps_count,
        "unlabeled_controls": unlabeled,
        "table_rows": table_rows,
        "has_price_history": 1 if has_ph else 0,
    }
    pills = build_action_pills(counts)

    return {
        "url": url,
        "page_type": page_type,
        "tldr_lines": tldr_lines,
        "counts": counts,
        "pills": pills,
        "tables": tables,
    }
