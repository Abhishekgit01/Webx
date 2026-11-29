"""Python extraction hub (E2): selectolax + price-parser + trafilatura (all optional, fail-soft).

Preserves the exact extraction order:
  1. [data-webx-first-product]
  2. JSON-LD (Product / offers)
  3. Microdata ([itemprop='price'])
  4. Meta tags (product:price:amount, og:price:amount)
  5. Price selectors (.price_color, [class*='current-price' i], [data-price], ...)
  6. Regex fallback
"""

from __future__ import annotations

import json
import re
from typing import Any

_CURRENCY_SYMBOLS = {"USD": "$", "GBP": "£", "EUR": "€", "INR": "₹", "JPY": "¥", "CAD": "$", "AUD": "$"}


def normalize_price(raw: str, currency_hint: str = "") -> tuple[str, float | None, str]:
    """Normalize a raw price string using price-parser when available, else regex."""
    text = (raw or "").strip()
    if not text:
        return "—", None, "none"

    try:
        from price_parser import Price

        parsed = Price.fromstring(text)
        if parsed.amount is not None:
            value = float(parsed.amount)
            sym = parsed.currency or _CURRENCY_SYMBOLS.get(currency_hint.upper(), "$")
            if len(sym) > 2:
                sym = _CURRENCY_SYMBOLS.get(sym.upper(), "$")
            return f"{sym}{value:,.2f}", value, "price-parser"
    except Exception:
        pass

    cleaned = text.replace(",", "")
    match = re.search(r"(\d+(?:\.\d{1,2})?)", cleaned)
    if not match:
        return text or "—", None, "regex-failed"
    try:
        value = float(match.group(1))
    except ValueError:
        return text or "—", None, "regex-failed"
    sym = "$"
    if "£" in text or currency_hint.upper() == "GBP":
        sym = "£"
    elif "€" in text or currency_hint.upper() == "EUR":
        sym = "€"
    elif "₹" in text or currency_hint.upper() == "INR":
        sym = "₹"
    elif "¥" in text or currency_hint.upper() == "JPY":
        sym = "¥"
    return f"{sym}{value:,.2f}", value, "regex"


def extract_product_with_selectolax(html: str, url: str = "") -> dict[str, Any] | None:
    """Fast HTML product extraction via selectolax (Lexbor) following the strict fallback ladder."""
    try:
        from selectolax.lexbor import LexborHTMLParser as HTMLParser
    except ImportError:
        return None

    tree = HTMLParser(html or "")
    h1 = tree.css_first("h1")
    title = h1.text(strip=True)[:180] if h1 else "Featured product"

    # 1. Demo card
    card = tree.css_first("[data-webx-first-product]")
    if card:
        name = card.attributes.get("data-name") or title
        raw = card.attributes.get("data-price") or ""
        if not raw:
            pnode = card.css_first("[data-webx-price], .price")
            raw = pnode.text(strip=True) if pnode else ""
        disp, val, norm_by = normalize_price(raw, card.attributes.get("data-currency") or "")
        if val is not None:
            return {"name": name, "price": disp, "price_value": val, "url": url, "method": f"selectolax:data-attributes+{norm_by}"}

    # 2. JSON-LD
    for script in tree.css('script[type="application/ld+json"]'):
        try:
            data = json.loads(script.text(strip=True) or "null")
        except Exception:
            continue
        objs = data if isinstance(data, list) else [data]
        expanded: list[dict[str, Any]] = []
        for obj in objs:
            if isinstance(obj, dict) and isinstance(obj.get("@graph"), list):
                expanded.extend(i for i in obj["@graph"] if isinstance(i, dict))
            elif isinstance(obj, dict):
                expanded.append(obj)
        for obj in expanded:
            kind = obj.get("@type")
            if kind == "Product" or (isinstance(kind, list) and "Product" in kind):
                offers = obj.get("offers") or {}
                if isinstance(offers, list):
                    offers = offers[0] if offers else {}
                if isinstance(offers, dict):
                    raw = offers.get("price") or offers.get("lowPrice")
                    cur = str(offers.get("priceCurrency") or "")
                    if raw is not None and str(raw).strip():
                        disp, val, norm_by = normalize_price(str(raw), cur)
                        if val is not None:
                            return {
                                "name": str(obj.get("name") or title)[:180],
                                "price": disp,
                                "price_value": val,
                                "url": url,
                                "method": f"selectolax:json-ld+{norm_by}",
                            }

    # 3. Microdata
    item = tree.css_first("[itemprop='price'], [itemprop='lowPrice']")
    if item:
        raw = item.attributes.get("content") or item.text(strip=True)
        cur_el = tree.css_first("[itemprop='priceCurrency']")
        cur = (cur_el.attributes.get("content") or cur_el.text(strip=True)) if cur_el else ""
        disp, val, norm_by = normalize_price(raw, cur)
        if val is not None:
            return {"name": title, "price": disp, "price_value": val, "url": url, "method": f"selectolax:microdata+{norm_by}"}

    # 4. Meta tags
    for sel in ('meta[property="product:price:amount"]', 'meta[property="og:price:amount"]', 'meta[itemprop="price"]'):
        m = tree.css_first(sel)
        if m and m.attributes.get("content"):
            cur_m = tree.css_first('meta[property="product:price:currency"], meta[property="og:price:currency"]')
            cur = cur_m.attributes.get("content", "") if cur_m else ""
            disp, val, norm_by = normalize_price(m.attributes["content"], cur)
            if val is not None:
                return {"name": title, "price": disp, "price_value": val, "url": url, "method": f"selectolax:meta+{norm_by}"}

    # 5. Selectors
    for sel in ("[data-webx-price]", "[class*='current-price' i]", "[class*='sale-price' i]", ".price_color", ".product-price", ".price", "[data-price]"):
        node = tree.css_first(sel)
        if node:
            raw = node.attributes.get("data-price") or node.attributes.get("content") or node.text(strip=True)
            disp, val, norm_by = normalize_price(raw)
            if val is not None:
                return {"name": title, "price": disp, "price_value": val, "url": url, "method": f"selectolax:{sel}+{norm_by}"}

    # 6. Regex
    body = tree.body.text(separator=" ", strip=True) if tree.body else ""
    m = re.search(r"(?:US\$|\$|£|€|₹|¥)\s?\d[\d,]*(?:\.\d{2})?", body)
    if m:
        disp, val, norm_by = normalize_price(m.group(0))
        if val is not None:
            return {"name": title, "price": disp, "price_value": val, "url": url, "method": f"selectolax:text-regex+{norm_by}"}
    return None


def extract_main_content(html: str, url: str = "") -> dict[str, Any]:
    """Extract main readable content using trafilatura (optional) with selectolax fallback."""
    try:
        import trafilatura

        text = trafilatura.extract(html, url=url or None, output_format="markdown", include_links=False)
        if text:
            return {"ok": True, "method": "trafilatura", "content": text.strip()}
    except Exception:
        pass

    try:
        from selectolax.lexbor import LexborHTMLParser as HTMLParser

        tree = HTMLParser(html or "")
        for tag in tree.css("script, style, nav, footer, header"):
            tag.decompose()
        main = tree.css_first("main, article") or tree.body
        text = main.text(separator="\n", strip=True) if main else ""
        return {"ok": bool(text), "method": "selectolax", "content": text}
    except Exception:
        return {"ok": False, "method": "none", "content": ""}
