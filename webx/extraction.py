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
    """Normalize a raw price string (supports US, EU decimal commas, and Indian grouping)."""
    text = (raw or "").strip()
    if not text:
        return "—", None, "none"

    def _detect_symbol(src: str, hint: str) -> str:
        if "£" in src:
            return "£"
        if "€" in src:
            return "€"
        if "₹" in src:
            return "₹"
        if "¥" in src:
            return "¥"
        if "$" in src:
            return "$"
        return _CURRENCY_SYMBOLS.get(hint.upper(), "$")

    num_match = re.search(r"(\d[\d.,]*\d|\d+)", text)
    if num_match:
        token = num_match.group(1)
        sym = _detect_symbol(text, currency_hint)
        if re.search(r",\d{1,2}$", token):
            try:
                value = float(token.replace(".", "").replace(",", "."))
                return f"{sym}{value:,.2f}", value, "eu-comma"
            except ValueError:
                pass
        if re.match(r"^\d{1,2}(?:,\d{2})+,\d{3}(?:\.\d{1,2})?$", token):
            try:
                value = float(token.replace(",", ""))
                return f"{sym}{value:,.2f}", value, "indian-grouping"
            except ValueError:
                pass

    try:
        from price_parser import Price

        parsed = Price.fromstring(text)
        if parsed.amount is not None:
            value = float(parsed.amount)
            sym = parsed.currency or _detect_symbol(text, currency_hint)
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
    sym = _detect_symbol(text, currency_hint)
    return f"{sym}{value:,.2f}", value, "regex"


def _currency_code(sym: str, hint: str = "") -> str:
    if hint and len(hint.strip()) == 3:
        return hint.strip().upper()
    return {"$": "USD", "£": "GBP", "€": "EUR", "₹": "INR", "¥": "JPY"}.get(sym, "USD")


def _parse_availability(raw: str) -> str:
    txt = (raw or "").lower()
    if "outofstock" in txt or "out of stock" in txt or "soldout" in txt or "unavailable" in txt:
        return "OutOfStock"
    if "preorder" in txt or "pre-order" in txt:
        return "PreOrder"
    if "instock" in txt or "in stock" in txt:
        return "InStock"
    return "Unknown"


def extract_product_with_selectolax(html: str, url: str = "") -> dict[str, Any] | None:
    """Fast HTML product extraction via selectolax (Lexbor) following the strict fallback ladder."""
    try:
        from selectolax.lexbor import LexborHTMLParser as HTMLParser
    except ImportError:
        return None

    tree = HTMLParser(html or "")
    h1 = tree.css_first("h1")
    title = h1.text(strip=True)[:180] if h1 else "Featured product"

    def _pack(
        *,
        name: str,
        raw_price: str,
        currency_hint: str = "",
        method: str,
        confidence: str,
        brand: str = "",
        availability: str = "Unknown",
        shipping: str = "shipping unknown",
        identifiers: dict[str, str] | None = None,
        price_type: str = "exact",
        snippet: str = "",
    ) -> dict[str, Any] | None:
        disp, val, norm_by = normalize_price(raw_price, currency_hint)
        if val is None:
            return None
        sym = disp[0] if disp and disp[0] in "$£€₹¥" else "$"
        return {
            "name": name or title,
            "title": name or title,
            "brand": brand.strip(),
            "price": disp,
            "price_value": val,
            "currency": _currency_code(sym, currency_hint),
            "availability": availability,
            "shipping": shipping or "shipping unknown",
            "identifiers": identifiers or {},
            "url": url,
            "method": f"selectolax:{method}+{norm_by}",
            "confidence": confidence,
            "price_type": price_type,
            "matched_snippet": (snippet or raw_price)[:140],
        }

    # 1. Demo card
    card = tree.css_first("[data-webx-first-product]")
    if card:
        name = card.attributes.get("data-name") or title
        raw = card.attributes.get("data-price") or ""
        if not raw:
            pnode = card.css_first("[data-webx-price], .price")
            raw = pnode.text(strip=True) if pnode else ""
        res = _pack(
            name=name,
            raw_price=raw,
            currency_hint=card.attributes.get("data-currency") or "",
            method="data-attributes",
            confidence="high",
            identifiers={"sku": card.attributes.get("data-sku") or ""} if card.attributes.get("data-sku") else {},
            availability="InStock",
            snippet=raw,
        )
        if res:
            return res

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
                    offer_type = str(offers.get("@type") or "")
                    is_agg = offer_type.lower() == "aggregateoffer" or (
                        offers.get("lowPrice") is not None and offers.get("highPrice") is not None and offers.get("price") is None
                    )
                    raw = offers.get("price") if not is_agg else offers.get("lowPrice")
                    if raw is None:
                        raw = offers.get("lowPrice")
                    cur = str(offers.get("priceCurrency") or "")
                    avail = _parse_availability(str(offers.get("availability") or ""))
                    ship = "shipping unknown"
                    sd = offers.get("shippingDetails")
                    if isinstance(sd, dict):
                        rate = sd.get("shippingRate")
                        if isinstance(rate, dict) and rate.get("value") is not None:
                            ship = f"{rate.get('value')} {rate.get('currency') or cur}".strip()
                    brand_obj = obj.get("brand")
                    brand = brand_obj.get("name", "") if isinstance(brand_obj, dict) else str(brand_obj or "")
                    ids = {k: str(obj[k]) for k in ("gtin", "gtin13", "gtin12", "mpn", "sku") if obj.get(k)}
                    if raw is not None and str(raw).strip():
                        res = _pack(
                            name=str(obj.get("name") or title)[:180],
                            raw_price=str(raw),
                            currency_hint=cur,
                            method="json-ld",
                            confidence="high",
                            brand=brand,
                            availability=avail,
                            shipping=ship,
                            identifiers=ids,
                            price_type="range" if is_agg else "exact",
                            snippet=f"{raw} {cur}".strip(),
                        )
                        if res:
                            return res

    # 3. Microdata
    item = tree.css_first("[itemprop='price'], [itemprop='lowPrice']")
    if item:
        raw = item.attributes.get("content") or item.text(strip=True)
        cur_el = tree.css_first("[itemprop='priceCurrency']")
        cur = (cur_el.attributes.get("content") or cur_el.text(strip=True)) if cur_el else ""
        avail_el = tree.css_first("[itemprop='availability']")
        avail = _parse_availability((avail_el.attributes.get("href") or avail_el.attributes.get("content") or avail_el.text(strip=True)) if avail_el else "")
        res = _pack(name=title, raw_price=raw, currency_hint=cur, method="microdata", confidence="high", availability=avail, snippet=raw)
        if res:
            return res

    # 4. Meta tags
    for sel in ('meta[property="product:price:amount"]', 'meta[property="og:price:amount"]', 'meta[itemprop="price"]'):
        m = tree.css_first(sel)
        if m and m.attributes.get("content"):
            cur_m = tree.css_first('meta[property="product:price:currency"], meta[property="og:price:currency"]')
            cur = cur_m.attributes.get("content", "") if cur_m else ""
            res = _pack(name=title, raw_price=m.attributes["content"], currency_hint=cur, method="meta", confidence="high", snippet=m.attributes["content"])
            if res:
                return res

    # 5. Selectors (skip strikethrough del/s tags)
    for sel in ("[data-webx-price]", "[class*='current-price' i]", "[class*='sale-price' i]", ".price_color", ".product-price", ".price", "[data-price]"):
        for node in tree.css(sel):
            if node.tag in {"del", "s"} or (node.parent and node.parent.tag in {"del", "s"}):
                continue
            raw = node.attributes.get("data-price") or node.attributes.get("content") or node.text(strip=True)
            is_sale = "sale" in sel.lower() or bool(tree.css_first("del, s, [class*='was-price' i], [class*='list-price' i]"))
            res = _pack(
                name=title,
                raw_price=raw,
                method=sel,
                confidence="high" if sel == "[data-webx-price]" else "low",
                price_type="sale" if is_sale else "exact",
                snippet=raw,
            )
            if res:
                return res

    # 6. Regex
    body = tree.body.text(separator=" ", strip=True) if tree.body else ""
    m = re.search(r"(?:US\$|\$|£|€|₹|¥)\s?\d[\d.,]*", body)
    if m:
        res = _pack(name=title, raw_price=m.group(0), method="text-regex", confidence="low", snippet=m.group(0))
        if res:
            return res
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
