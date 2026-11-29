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

from datetime import datetime, timezone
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
        if "₹" in src or re.search(r"\b(?:Rs\.?|INR)\b", src, re.I):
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
            sym_low = sym.strip().lower().rstrip(".")
            if sym_low in {"rs", "inr"}:
                sym = "₹"
            elif len(sym) > 2:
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
                    agg = obj.get("aggregateRating") if isinstance(obj.get("aggregateRating"), dict) else {}
                    rating = float(agg["ratingValue"]) if agg.get("ratingValue") is not None else None
                    review_count = int(float(agg["reviewCount"])) if agg.get("reviewCount") is not None else None
                    img_raw = obj.get("image")
                    image = img_raw[0] if isinstance(img_raw, list) and img_raw else (img_raw if isinstance(img_raw, str) else "")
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
                            res["rating"] = rating
                            res["review_count"] = review_count
                            res["image"] = image
                            res["key_specs"] = {}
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

    # 6. Regex (only when product signals exist; never on news/control pages)
    body = tree.body.text(separator=" ", strip=True) if tree.body else ""
    has_product_signal = bool(
        tree.css_first("[data-webx-first-product], [itemtype*='Product'], .product-information, .price_color")
        or re.search(r"\b(add to cart|add to basket|buy now|add to bag|in stock|out of stock)\b", body, re.I)
    )
    if has_product_signal:
        m = re.search(r"(?:US\$|Rs\.?\s?|INR\s?|\$|£|€|₹|¥)\s?\d[\d.,]*", body, re.I)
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


def _make_option(base: dict[str, Any], *, tier: str, confidence: str, quoted_source: str = "") -> dict[str, Any]:
    return {
        "title": base.get("title") or base.get("name") or "Featured product",
        "brand": base.get("brand") or "",
        "price": base.get("price"),
        "price_value": base.get("price_value"),
        "currency": base.get("currency") or "USD",
        "shipping": base.get("shipping") or "shipping unknown",
        "availability": base.get("availability") or "Unknown",
        "rating": base.get("rating"),
        "review_count": base.get("review_count"),
        "key_specs": base.get("key_specs") or {},
        "identifiers": base.get("identifiers") or {},
        "image": base.get("image") or "",
        "price_type": base.get("price_type") or "exact",
        "tier": tier,
        "confidence": confidence,
        "source_evidence": {
            "url": base.get("url") or "",
            "method": base.get("method") or tier,
            "matched_snippet": base.get("matched_snippet") or "",
            "quoted_source": quoted_source or base.get("matched_snippet") or "",
            "card_sig": base.get("card_sig") or {},
            "captured_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        },
    }


MAX_LISTING_CARDS = 60


def extract_listing_cards(html: str, url: str = "", max_cards: int = MAX_LISTING_CARDS) -> list[dict[str, Any]]:
    """Tier 2: detect repeating product cards by DOM-structure similarity."""
    try:
        from selectolax.lexbor import LexborHTMLParser as HTMLParser
    except ImportError:
        return []

    tree = HTMLParser(html or "")
    price_re = re.compile(r"(?:US\$|Rs\.?\s?|INR\s?|\$|£|€|₹|¥)\s?\d[\d.,]*", re.I)
    rating_re = re.compile(r"(\d(?:\.\d)?)\s*(?:/\s*5|out of 5|stars?)", re.I)
    reviews_re = re.compile(r"\b(\d[\d,]*)\s*(?:reviews?|ratings?)\b", re.I)

    best_cards: list[dict[str, Any]] = []
    for parent in tree.css("ul, ol, div, section"):
        groups: dict[tuple[str, str], list[Any]] = {}
        child = parent.child
        while child is not None:
            if child.tag not in {"text", "comment", "script", "style"}:
                cls = (child.attributes.get("class") or "").split()
                sig = (child.tag, cls[0] if cls else "")
                groups.setdefault(sig, []).append(child)
            child = child.next

        for _sig, siblings in groups.items():
            if len(siblings) < 2:
                continue
            parsed_cards: list[dict[str, Any]] = []
            for card in siblings[:max_cards]:
                txt = card.text(separator=" ", strip=True)
                pm = price_re.search(txt)
                if not pm:
                    continue
                disp, val, norm_by = normalize_price(pm.group(0))
                if val is None:
                    continue
                heading = card.css_first("h1, h2, h3, h4, a[title], a")
                title = (
                    (heading.attributes.get("title") if heading else None)
                    or (heading.text(strip=True) if heading else "")
                    or txt[:80]
                ).strip()[:160]
                if not title:
                    continue
                rm = rating_re.search(txt)
                revm = reviews_re.search(txt)
                img_el = card.css_first("img")
                img_url = (img_el.attributes.get("src") or img_el.attributes.get("data-src") or "") if img_el else ""
                sym = disp[0] if disp and disp[0] in "$£€₹¥" else "$"
                first_cls = (card.attributes.get("class") or "").split()[0] if (card.attributes.get("class") or "").split() else ""
                parsed_cards.append(
                    _make_option(
                        {
                            "title": title,
                            "price": disp,
                            "price_value": val,
                            "currency": _currency_code(sym),
                            "availability": _parse_availability(txt),
                            "rating": float(rm.group(1)) if rm else None,
                            "review_count": int(revm.group(1).replace(",", "")) if revm else None,
                            "image": img_url,
                            "url": url,
                            "method": f"listing-card+{norm_by}",
                            "matched_snippet": pm.group(0),
                            "card_sig": {"tag": card.tag, "cls": first_cls, "title": title[:40], "snippet": pm.group(0)},
                        },
                        tier="listing",
                        confidence="medium",
                        quoted_source=pm.group(0),
                    )
                )
            if len(parsed_cards) >= 2 and len(parsed_cards) > len(best_cards):
                best_cards = parsed_cards
    return best_cards


def extract_estimated_with_model(page, router, url: str = "") -> dict[str, Any] | None:
    """Tier 3: accessibility snapshot + constrained local model. Every value must quote snapshot text."""
    if page is None or router is None:
        return None
    from .perception import get_accessibility_snapshot

    snapshot = get_accessibility_snapshot(page, limit=40)
    if not snapshot:
        return None
    snap_lines = [f"[{item['ref']}] ({item['role']}) {item['name']}" for item in snapshot]
    snap_blob = "\n".join(snap_lines)
    schema = {
        "type": "object",
        "properties": {
            "found": {"type": "boolean"},
            "title": {"type": "string"},
            "price_text": {"type": "string"},
            "currency": {"type": "string"},
            "quoted_source": {"type": "string"},
        },
        "required": ["found", "price_text", "quoted_source"],
        "additionalProperties": False,
    }
    prompt = (
        "Extract the main product price ONLY if clearly stated in the accessibility snapshot below. "
        "Copy the exact verbatim substring into quoted_source. If unsure, set found=false.\n\n"
        + snap_blob
    )
    out = router.generate_structured([{"role": "user", "content": prompt}], schema, max_tokens=140, timeout=15.0)
    if not out or not out.get("found"):
        return None
    quoted = str(out.get("quoted_source") or "").strip()
    if not quoted or quoted.lower() not in snap_blob.lower():
        return None  # Anti-hallucination guard: unquoted value rejected
    disp, val, norm_by = normalize_price(str(out.get("price_text") or ""), str(out.get("currency") or ""))
    if val is None:
        return None
    sym = disp[0] if disp and disp[0] in "$£€₹¥" else "$"
    return _make_option(
        {
            "title": str(out.get("title") or "Estimated product")[:180],
            "price": disp,
            "price_value": val,
            "currency": _currency_code(sym, str(out.get("currency") or "")),
            "url": url,
            "method": f"estimated:snapshot+{norm_by}",
            "matched_snippet": quoted[:120],
        },
        tier="estimated",
        confidence="low",
        quoted_source=quoted[:120],
    )


def classify_page_type(html: str, url: str = "") -> str:
    """Classify page BEFORE extraction as 'product', 'listing', or 'other'.

    Checks for a dominant primary product hero first (JSON-LD Product matching
    h1/canonical, og:type=product, or single-product hero with price + buy/cart),
    so product pages with a small related-products footer stay 'product'.
    """
    try:
        from selectolax.lexbor import LexborHTMLParser as HTMLParser
    except ImportError:
        return "other"

    tree = HTMLParser(html or "")
    h1_el = tree.css_first("h1")
    h1_text = h1_el.text(strip=True).lower() if h1_el else ""
    canon_el = tree.css_first('link[rel="canonical"]')
    canon_url = (canon_el.attributes.get("href") or "") if canon_el else ""

    # 1. Check JSON-LD ItemList / CollectionPage vs dominant single Product
    has_item_list = False
    dominant_product_ld = False
    for script in tree.css('script[type="application/ld+json"]'):
        try:
            data = json.loads(script.text(strip=True) or "null")
        except Exception:
            continue
        objs = data if isinstance(data, list) else [data]
        for obj in objs:
            if not isinstance(obj, dict):
                continue
            kind = str(obj.get("@type") or "").lower()
            if kind in {"itemlist", "collectionpage", "searchresultspage"}:
                has_item_list = True
            elif kind == "product":
                ld_name = str(obj.get("name") or "").lower()
                ld_url = str(obj.get("url") or "")
                h1_words = {w for w in re.findall(r"[a-z0-9]+", h1_text) if len(w) > 2}
                ld_words = {w for w in re.findall(r"[a-z0-9]+", ld_name) if len(w) > 2}
                url_match = bool(ld_url and (ld_url in (url or "") or ld_url in canon_url))
                name_match = bool(h1_words and ld_words and (h1_words & ld_words))
                if url_match or name_match or not has_item_list:
                    dominant_product_ld = True

    og_type = tree.css_first('meta[property="og:type"]')
    if og_type and "product" in (og_type.attributes.get("content") or "").lower():
        dominant_product_ld = True

    # Single-product hero check (handles product pages with 2-4 related-product cards below)
    hero_markers = tree.css_first(
        "[data-webx-first-product], .product_main, .product-information, #tbodyid .price-container"
    )
    body = tree.body.text(separator=" ", strip=True) if tree.body else ""
    has_cart_btn = bool(re.search(r"\b(add to cart|add to basket|buy now|add to bag)\b", body, re.I))
    has_price_tok = bool(re.search(r"(?:US\$|Rs\.?\s?|INR\s?|\$|£|€|₹|¥)\s?\d", body, re.I))
    is_detail_url = bool(re.search(r"(/product_details/|/prod\.html\?idp_=|/p/[^/]+-\d+|/shop/[^/]+/[^/]*$)", url or "", re.I))

    if dominant_product_ld or hero_markers or (is_detail_url and has_price_tok) or (h1_text and has_cart_btn and has_price_tok and not has_item_list):
        # Only override to listing if there is an explicit ItemList/category signal with >=6 peer cards
        peer_cards = extract_listing_cards(html, url, max_cards=10)
        if not (has_item_list and len(peer_cards) >= 6):
            return "product"

    # 2. Listing classification: ItemList, >=6 repeating peer cards, or category/collection URL + >=4 peer cards
    peer_cards = extract_listing_cards(html, url, max_cards=10)
    has_listing_url = bool(re.search(r"(/cat/|/category/|/products/?$|/shop/?$|/laptops|/tablets|page-\d+|search)", url or "", re.I))
    if has_item_list or len(peer_cards) >= 6 or (has_listing_url and len(peer_cards) >= 4) or len(tree.css("[itemtype*='Product']")) >= 4:
        return "listing"

    # 3. Secondary product fallback
    if tree.css_first("[itemprop='price']") or (has_cart_btn and has_price_tok):
        return "product"
    return "other"


def anchor_listing_cards_on_page(page, cards: list[dict[str, Any]]) -> tuple[int, bool, str]:
    """Anchor DOM-extracted listing cards directly to their containers (or URL+title for JSON-LD ItemList).

    If anchored_count < 50% of detected cards, sets tray_only=True with an explicit notice.
    """
    if page is None or not cards:
        return len(cards), False, ""

    payload = [
        {
            "url": str((c.get("source_evidence") or {}).get("url") or c.get("url") or ""),
            "title": str(c.get("title") or ""),
            "sig": (c.get("source_evidence") or {}).get("card_sig") or {},
        }
        for c in cards
    ]
    script = r"""
    (items) => {
      const collectAll = (selector, root = document, out = []) => {
        try {
          for (const el of root.querySelectorAll(selector)) out.push(el);
          for (const el of root.querySelectorAll('*')) {
            if (el.shadowRoot) collectAll(selector, el.shadowRoot, out);
          }
        } catch {}
        return out;
      };
      const isVis = (el) => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 12 && r.height > 12;
      };

      const matched = new Set();
      // 1. Direct DOM container matching using card_sig (tag + class + title/snippet)
      for (let i = 0; i < items.length; i++) {
        const sig = items[i].sig || {};
        if (!sig.tag) continue;
        const sel = sig.cls ? `${sig.tag}.${CSS.escape(sig.cls)}` : sig.tag;
        const candidates = collectAll(sel);
        const titleNeedle = (sig.title || '').toLowerCase().slice(0, 24);
        const snipNeedle = (sig.snippet || '').toLowerCase();
        for (const el of candidates) {
          if (!isVis(el) || matched.has(el)) continue;
          const txt = (el.innerText || el.textContent || '').toLowerCase();
          if ((titleNeedle && txt.includes(titleNeedle)) || (snipNeedle && txt.includes(snipNeedle))) {
            matched.add(el);
            break;
          }
        }
      }

      // 2. Fallback: URL + normalized title matching on open-shadow-pierced anchors (e.g. JSON-LD ItemList)
      if (matched.size === 0) {
        const anchors = collectAll('a[href]');
        for (const item of items) {
          const t = (item.title || '').toLowerCase().slice(0, 24);
          for (const a of anchors) {
            if (!isVis(a) || matched.has(a)) continue;
            const atxt = (a.innerText || a.getAttribute('title') || '').toLowerCase();
            if ((t && atxt.includes(t)) || (item.url && a.href === item.url)) {
              matched.add(a);
              break;
            }
          }
        }
      }
      return matched.size;
    }
    """
    try:
        anchored = int(page.evaluate(script, payload))
    except Exception:
        anchored = 0

    total = len(cards)
    if total > 0 and anchored == 0:
        return 0, True, "can't anchor badges on this page"
    if total > 0 and anchored < (0.5 * total):
        return anchored, True, f"partial anchor coverage (<50%: {anchored}/{total})"
    return min(anchored, total), False, ""


def extract_options(
    html: str = "",
    url: str = "",
    *,
    page=None,
    router=None,
    corroborate_regex: bool = False,
) -> dict[str, Any]:
    """Unified tiered extraction interface returning {page_type, tier, confidence, evidence, options}."""
    if not html and page is not None:
        try:
            html = page.content()
        except Exception:
            html = ""

    page_type = classify_page_type(html, url)

    # If classified as listing, never read as a single product
    if page_type == "listing":
        cards = extract_listing_cards(html, url)
        if cards:
            anchored, tray_only, anchor_state = anchor_listing_cards_on_page(page, cards)
            return {
                "page_type": page_type,
                "tier": "listing",
                "confidence": "medium",
                "evidence": cards[0]["source_evidence"],
                "options": cards,
                "anchored_cards": anchored,
                "tray_only": tray_only,
                "anchor_state": anchor_state,
            }

    # Tier 1: structured
    t1 = extract_product_with_selectolax(html, url)
    if t1 and t1.get("confidence") == "high":
        opt = _make_option(t1, tier="structured", confidence="high")
        return {
            "page_type": page_type,
            "tier": "structured",
            "confidence": "high",
            "evidence": opt["source_evidence"],
            "options": [opt],
            "anchored_cards": 1,
            "tray_only": False,
            "anchor_state": "",
        }

    # Tier 2: listing cards fallback
    cards = extract_listing_cards(html, url)
    if cards:
        anchored, tray_only, anchor_state = anchor_listing_cards_on_page(page, cards)
        return {
            "page_type": page_type,
            "tier": "listing",
            "confidence": "medium",
            "evidence": cards[0]["source_evidence"],
            "options": cards,
            "anchored_cards": anchored,
            "tray_only": tray_only,
            "anchor_state": anchor_state,
        }

    # Fallback Tier 1 DOM selector or corroborated regex (off by default)
    if t1:
        is_regex = "text-regex" in str(t1.get("method") or "")
        tier_name = "estimated_regex" if is_regex else "structured"
        conf = t1.get("confidence", "low")
        if is_regex and corroborate_regex:
            # Same container as add-to-cart AND matches product heading
            from selectolax.lexbor import LexborHTMLParser as HTMLParser

            tree = HTMLParser(html or "")
            h1 = tree.css_first("h1")
            heading_txt = h1.text(strip=True).lower() if h1 else ""
            snippet = str(t1.get("matched_snippet") or "").lower()
            for container in tree.css("main, article, section, form, div, body"):
                ctext = container.text(separator=" ", strip=True).lower()
                if snippet and snippet in ctext and re.search(r"\b(add to cart|buy now|add to basket)\b", ctext) and (not heading_txt or heading_txt[:20] in ctext):
                    conf = "medium"
                    break
        opt = _make_option(t1, tier=tier_name, confidence=conf)
        return {
            "page_type": page_type,
            "tier": tier_name,
            "confidence": conf,
            "evidence": opt["source_evidence"],
            "options": [opt],
            "anchored_cards": 1,
            "tray_only": False,
            "anchor_state": "",
        }

    # Tier 3: estimated via compact snapshot + local model
    import time as _time

    t3_start = _time.monotonic()
    est = extract_estimated_with_model(page, router, url)
    t3_ms = round((_time.monotonic() - t3_start) * 1000)
    if est:
        est["tier"] = "estimated_model"
        return {
            "page_type": page_type,
            "tier": "estimated_model",
            "confidence": "low",
            "evidence": est["source_evidence"],
            "options": [est],
            "tier3_latency_ms": t3_ms,
            "anchored_cards": 0,
            "tray_only": True,
            "anchor_state": "",
        }

    return {
        "page_type": page_type,
        "tier": "unreadable",
        "confidence": "none",
        "evidence": {"url": url, "method": "none", "matched_snippet": ""},
        "options": [],
        "tier3_latency_ms": t3_ms if router is not None else 0,
        "anchored_cards": 0,
        "tray_only": False,
        "anchor_state": "",
        "error": "couldn't read",
    }
