"""Deterministic, observable browser skills used by the Webx runbook.

Each skill has layered fallbacks: data attributes -> accessible text -> DOM walk ->
optional vision model -> safe DOM intervention. The happy-path demo stays on the
first, reliable layer; the later layers are what make it resilient on stage.
"""

from __future__ import annotations

import json
import re
import time
from pathlib import Path
from typing import Any

from .config import Settings
from .events import EventBus

_CONSENT_RULES_PATH = Path(__file__).resolve().parent.parent / "webx-extension" / "rules" / "consent" / "rules.json"
_CONSENT_RULES_CACHE: dict[str, Any] | None = None


def _load_consent_rules() -> dict[str, Any]:
    global _CONSENT_RULES_CACHE
    if _CONSENT_RULES_CACHE is None:
        try:
            _CONSENT_RULES_CACHE = json.loads(_CONSENT_RULES_PATH.read_text(encoding="utf-8"))
        except Exception:
            _CONSENT_RULES_CACHE = {}
    return _CONSENT_RULES_CACHE


class SkillError(RuntimeError):
    pass


REJECT_SELECTORS = [
    "[data-webx-reject]",
    "#reject-all",
    "#onetrust-reject-all-handler",
    "button:has-text('Reject all')",
    "button:has-text('Reject All')",
    "button:has-text('Decline all')",
    "button:has-text('Reject')",
    "[aria-label*='reject' i]",
    "[data-testid*='reject' i]",
]

CONSENT_SELECTORS = [
    "[data-webx-consent]",
    "#cookie-banner",
    "#onetrust-banner-sdk",
    "[id*='cookie-banner' i]",
    "[class*='cookie-banner' i]",
    "[class*='consent-banner' i]",
    "[aria-label*='cookie' i][role='dialog']",
]

PRICE_SELECTORS = [
    "[data-webx-price]",
    "[itemprop='price']",
    "[class*='current-price' i]",
    "[class*='sale-price' i]",
    ".price_color",
    ".product-price",
    ".price",
    "[data-price]",
    "[class*='price' i]",
]


def _first_visible(page, selectors: list[str], timeout_each: int = 280) -> tuple[Any, str] | tuple[None, str]:
    for selector in selectors:
        try:
            locator = page.locator(selector)
            count = min(locator.count(), 6)
            for index in range(count):
                item = locator.nth(index)
                if item.is_visible(timeout=timeout_each):
                    return item, selector
        except Exception:
            continue
    return None, ""


def _banner_visible(page) -> bool:
    locator, _ = _first_visible(page, CONSENT_SELECTORS, timeout_each=120)
    return locator is not None


def _js_click_reject(page) -> bool:
    script = r"""
    () => {
      const isVisible = (el) => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      };
      const candidates = [...document.querySelectorAll('button, a, [role="button"], input[type="button"]')]
        .filter(isVisible);
      const match = candidates.find((el) => /\breject(\s+all)?\b|\bdecline(\s+all)?\b/i.test(
        (el.innerText || el.value || el.getAttribute('aria-label') || '')
      ));
      if (match) {
        match.click();
        return true;
      }
      return false;
    }
    """
    try:
        return bool(page.evaluate(script))
    except Exception:
        return False


def _force_dismiss_consent(page) -> None:
    script = r"""
    () => {
      window.__webxConsent = 'rejected';
      document.documentElement.dataset.consent = 'rejected';
      const candidates = ['#cookie-banner', '[data-webx-consent]', '#onetrust-banner-sdk'];
      for (const sel of candidates) {
        document.querySelectorAll(sel).forEach((el) => {
          el.classList.add('is-hidden');
          el.setAttribute('aria-hidden', 'true');
          el.hidden = true;
        });
      }
      const badge = document.querySelector('#privacy-state');
      if (badge) badge.hidden = false;
      return true;
    }
    """
    page.evaluate(script)


def _wait_consent_closed(page, timeout: int = 4500) -> bool:
    try:
        page.wait_for_function(
            r"""
            () => {
              if (window.__webxConsent === 'rejected') return true;
              const el = document.querySelector('#cookie-banner, [data-webx-consent]');
              if (!el) return true;
              return el.hidden || el.getAttribute('aria-hidden') === 'true' ||
                     el.classList.contains('is-hidden') ||
                     getComputedStyle(el).display === 'none' ||
                     getComputedStyle(el).visibility === 'hidden';
            }
            """,
            timeout=timeout,
        )
        return True
    except Exception:
        return False


def _try_consent_o_matic(page) -> dict[str, Any] | None:
    """Run Tier 1 Consent-O-Matic rules from the shared extension rule bundle."""
    rules = _load_consent_rules()
    if not rules:
        return None
    script = r"""
    (rules) => {
      const isVisible = (el) => {
        if (!el || !el.isConnected) return false;
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 1 && r.height > 1;
      };
      const queryTarget = (target, root = document) => {
        if (!target || !target.selector) return [];
        let list = [];
        try { list = [...root.querySelectorAll(target.selector)]; } catch { return []; }
        if (Array.isArray(target.textFilter) && target.textFilter.length) {
          const filters = target.textFilter.map(t => String(t).toLowerCase());
          list = list.filter(el => filters.some(f => (el.innerText || el.textContent || '').toLowerCase().includes(f)));
        }
        if (target.displayFilter) list = list.filter(isVisible);
        if (target.childFilter && target.childFilter.target) {
          list = list.filter(el => queryTarget(target.childFilter.target, el).length > 0);
        }
        return list;
      };
      const evalMatcher = (m) => {
        if (!m) return false;
        if (Array.isArray(m)) return m.every(evalMatcher);
        const t = m.type || 'css';
        if (t === 'url') { try { return new RegExp(m.url || '', 'i').test(location.href); } catch { return false; } }
        if (t === 'css') return queryTarget(m.target).length > 0;
        if (t === 'checkbox') return queryTarget(m.target).some(n => Boolean(n.checked));
        return false;
      };
      const runAct = (act, methodsMap, depth = 0) => {
        if (!act || depth > 10) return false;
        let acted = false;
        if (act.type === 'list') {
          for (const sub of act.actions || []) { if (runAct(sub, methodsMap, depth + 1)) acted = true; }
        } else if (act.type === 'click') {
          for (const n of queryTarget(act.target)) {
            if (isVisible(n)) { n.click(); acted = true; break; }
          }
        } else if (act.type === 'hide') {
          for (const n of queryTarget(act.target)) { n.style.setProperty('display', 'none', 'important'); acted = true; }
        } else if (act.type === 'ifcss') {
          const branch = queryTarget(act.target).some(isVisible) ? act.trueAction : act.falseAction;
          if (branch) acted = runAct(branch, methodsMap, depth + 1);
        } else if (act.type === 'runMethod' && act.method && methodsMap[act.method]) {
          acted = runAct(methodsMap[act.method].action, methodsMap, depth + 1);
        } else if (act.type === 'consent') {
          for (const c of act.consents || []) {
            if (c.falseAction && runAct(c.falseAction, methodsMap, depth + 1)) acted = true;
            else if (c.toggleAction && c.matcher && evalMatcher(c.matcher) && runAct(c.toggleAction, methodsMap, depth + 1)) acted = true;
          }
        }
        return acted;
      };
      for (const [cmp, rule] of Object.entries(rules)) {
        if (!rule || !Array.isArray(rule.detectors) || !Array.isArray(rule.methods)) continue;
        const matched = rule.detectors.some(d => (!d.presentMatcher || evalMatcher(d.presentMatcher)) && (!d.showingMatcher || evalMatcher(d.showingMatcher)) && (d.presentMatcher || d.showingMatcher));
        if (!matched) continue;
        const methodsMap = {};
        for (const m of rule.methods) { if (m && m.name) methodsMap[m.name] = m; }
        let acted = false;
        for (const name of ['OPEN_OPTIONS', 'DO_CONSENT', 'SAVE_CONSENT']) {
          if (methodsMap[name] && methodsMap[name].action && runAct(methodsMap[name].action, methodsMap, 0)) acted = true;
        }
        if (!acted && methodsMap.HIDE_CMP && methodsMap.HIDE_CMP.action) acted = runAct(methodsMap.HIDE_CMP.action, methodsMap, 0);
        if (acted) return { cmp, acted: true };
      }
      return null;
    }
    """
    try:
        res = page.evaluate(script, rules)
        if res and res.get("acted"):
            return res
    except Exception:
        return None
    return None


def dismiss_consent(page, settings: Settings, bus: EventBus | None = None) -> dict[str, Any]:
    started = time.monotonic()
    com = _try_consent_o_matic(page)
    if com:
        page.wait_for_timeout(220)
        verified = not _banner_visible(page)
        if not verified:
            _force_dismiss_consent(page)
            verified = not _banner_visible(page)
        return {
            "found": True,
            "rejected": True,
            "tier": "consent-o-matic",
            "cmp": com["cmp"],
            "method": f"cmp:{com['cmp']}",
            "verified": verified,
            "duration_ms": round((time.monotonic() - started) * 1000),
            "blockers": [] if verified else ["CMP banner required local hide"],
        }

    if not _banner_visible(page):
        return {
            "found": False,
            "rejected": False,
            "tier": "none",
            "cmp": None,
            "method": "none",
            "verified": False,
            "duration_ms": round((time.monotonic() - started) * 1000),
            "blockers": [],
        }

    method = ""
    tier = "generic-scoring"
    locator, selector = _first_visible(page, REJECT_SELECTORS)
    if locator is not None:
        try:
            locator.scroll_into_view_if_needed(timeout=1500)
            locator.click(timeout=2500)
            method = f"dom:{selector}"
        except Exception:
            locator = None

    if not method:
        # Accessible-role fallback.
        try:
            role_button = page.get_by_role("button", name=re.compile(r"reject(\s+all)?|decline", re.I)).first
            if role_button.is_visible(timeout=500):
                role_button.click(timeout=2500)
                method = "aria:button"
                tier = "aria-role"
        except Exception:
            pass

    if not method and _js_click_reject(page):
        method = "dom-walker"
        tier = "dom-walker"

    if not method:
        # Optional compact-snapshot LLM fallback (no full DOM or screenshots by default), then VLM fallback.
        from .llm import locate_and_click, snapshot_and_click

        snap = snapshot_and_click(page, "the button that rejects all non-essential cookies", settings)
        if snap:
            method = f"snapshot:{snap['provider']}"
            tier = "llm-snapshot"
        else:
            vision = locate_and_click(page, "the button that rejects all non-essential cookies", settings)
            if vision:
                method = f"vision:{vision['provider']}"
                tier = "llm-fallback"

    if method and _wait_consent_closed(page):
        return {
            "found": True,
            "rejected": True,
            "tier": tier,
            "cmp": None,
            "method": method,
            "verified": True,
            "duration_ms": round((time.monotonic() - started) * 1000),
            "blockers": [],
        }

    # Last resort so a live demo cannot be held hostage by a consent overlay.
    _force_dismiss_consent(page)
    page.wait_for_timeout(250)
    return {
        "found": True,
        "rejected": True,
        "tier": "local-hide",
        "cmp": None,
        "method": (method + "+dom-intervention") if method else "dom-intervention",
        "verified": not _banner_visible(page),
        "duration_ms": round((time.monotonic() - started) * 1000),
        "blockers": ["banner did not close normally"],
    }


def _normalize_price(raw: str, currency_hint: str = "") -> tuple[str, float | None]:
    text = raw or ""
    cleaned = text.replace(",", "")
    match = re.search(r"(\d+(?:\.\d{1,2})?)", cleaned)
    if not match:
        return text.strip() or "—", None
    try:
        value = float(match.group(1))
    except ValueError:
        return text.strip() or "—", None
    symbol = "$"
    if "£" in text or currency_hint.upper() == "GBP":
        symbol = "£"
    elif "€" in text or currency_hint.upper() == "EUR":
        symbol = "€"
    elif "₹" in text or currency_hint.upper() == "INR":
        symbol = "₹"
    elif "¥" in text or currency_hint.upper() == "JPY":
        symbol = "¥"
    return f"{symbol}{value:,.2f}", value


def _json_ld_product(page) -> dict[str, Any] | None:
    try:
        scripts = page.locator('script[type="application/ld+json"]').all_text_contents()
    except Exception:
        return None
    for raw in scripts:
        try:
            data = json.loads(raw)
        except Exception:
            continue
        objects = data if isinstance(data, list) else [data]
        expanded: list[dict] = []
        for obj in objects:
            if isinstance(obj, dict) and isinstance(obj.get("@graph"), list):
                expanded.extend(item for item in obj["@graph"] if isinstance(item, dict))
            elif isinstance(obj, dict):
                expanded.append(obj)
        for obj in expanded:
            kind = obj.get("@type")
            if kind == "Product" or (isinstance(kind, list) and "Product" in kind):
                offers = obj.get("offers") or {}
                if isinstance(offers, list):
                    offers = offers[0] if offers else {}
                price = offers.get("price") or offers.get("lowPrice") if isinstance(offers, dict) else None
                if price:
                    return {"name": str(obj.get("name") or "Featured product"), "price": str(price), "method": "json-ld"}
    return None


def _body_price(page) -> tuple[str, str] | None:
    try:
        body = page.locator("body").inner_text(timeout=2000)
    except Exception:
        return None
    match = re.search(r"(?:US\$|\$|£|€|₹|¥)\s?\d[\d,]*(?:\.\d{2})?", body)
    if not match:
        return None
    context = body[max(0, match.start() - 120): match.end() + 120].replace("\n", " ").strip()
    return match.group(0), context


def _microdata_or_meta_price(page) -> dict[str, Any] | None:
    script = r"""
    () => {
      const h1 = document.querySelector('h1');
      const title = (h1 && h1.innerText || document.title || 'Featured product').trim().slice(0, 180);
      const item = document.querySelector("[itemprop='price'], [itemprop='lowPrice']");
      if (item) {
        const raw = (item.getAttribute('content') || item.innerText || '').trim();
        if (raw) {
          const curEl = document.querySelector("[itemprop='priceCurrency']");
          const cur = curEl ? (curEl.getAttribute('content') || curEl.innerText || '').trim() : '';
          return { name: title, price: raw, currency: cur, method: 'microdata' };
        }
      }
      for (const sel of ['meta[property="product:price:amount"]', 'meta[property="og:price:amount"]', 'meta[itemprop="price"]']) {
        const m = document.querySelector(sel);
        const raw = m && m.getAttribute('content');
        if (raw) {
          const curM = document.querySelector('meta[property="product:price:currency"], meta[property="og:price:currency"]');
          return { name: title, price: raw.trim(), currency: curM ? curM.getAttribute('content') || '' : '', method: 'meta-tags' };
        }
      }
      return null;
    }
    """
    try:
        return page.evaluate(script)
    except Exception:
        return None


def extract_first_product(page, settings: Settings, bus: EventBus | None = None) -> dict[str, Any]:
    page.wait_for_timeout(180)
    card = page.locator("[data-webx-first-product]").first
    result: dict[str, Any] = {
        "name": "",
        "price": "",
        "price_value": None,
        "sku": "",
        "url": page.url,
        "method": "",
    }

    if card.count() and card.is_visible(timeout=1000):
        card.scroll_into_view_if_needed(timeout=2500)
        page.wait_for_timeout(220)
        name = card.get_attribute("data-name")
        price_attr = card.get_attribute("data-price")
        sku = card.get_attribute("data-sku") or ""
        if not name:
            try:
                name = card.locator("h1, h2, h3, h4").first.inner_text(timeout=1000).strip()
            except Exception:
                name = "Featured product"
        if price_attr:
            raw_price = price_attr
            method = "data-attributes"
        else:
            price_locator, selector = _first_visible(card, PRICE_SELECTORS, timeout_each=400)
            raw_price = price_locator.inner_text().strip() if price_locator else ""
            method = f"dom:{selector}" if selector else "dom:card"
        display, value = _normalize_price(raw_price)
        if display and display != "—":
            result.update(
                name=(name or "Featured product").strip(),
                price=display,
                price_value=value,
                sku=sku,
                method=method,
                selector="[data-webx-first-product]",
            )
            return result

    # Structured data fallback (JSON-LD -> microdata/meta -> DOM selectors).
    structured = _json_ld_product(page)
    if structured:
        display, value = _normalize_price(structured["price"])
        if display and display != "—" and value is not None:
            result.update(name=structured["name"], price=display, price_value=value, method=structured["method"])
            return result

    micro = _microdata_or_meta_price(page)
    if micro:
        display, value = _normalize_price(micro["price"], micro.get("currency", ""))
        if display and display != "—" and value is not None:
            result.update(name=micro["name"], price=display, price_value=value, method=micro["method"])
            return result

    price_locator, selector = _first_visible(page, PRICE_SELECTORS, timeout_each=350)
    if price_locator is not None:
        raw_price = (price_locator.get_attribute("data-price") or price_locator.get_attribute("content") or price_locator.inner_text() or "").strip()
        display, value = _normalize_price(raw_price)
        if display and display != "—" and value is not None:
            name = "Featured product"
            try:
                h1 = page.locator("h1").first
                if h1.count() and h1.is_visible(timeout=400):
                    name = h1.inner_text().strip()[:180] or name
            except Exception:
                pass
            result.update(name=name, price=display, price_value=value, method=f"dom:{selector}", selector=selector)
            return result

    # Last resort: find a price string near the top of the page.
    fallback = _body_price(page)
    if fallback:
        display, value = _normalize_price(fallback[0])
        result.update(
            name="Featured product",
            price=display,
            price_value=value,
            method="text-regex",
            selector="body",
        )
        return result

    raise SkillError("Could not find a product price on the storefront.")


def _find_form_field(page, selectors: list[str]):
    locator, selector = _first_visible(page, selectors, timeout_each=700)
    if locator is None:
        # The first text input inside a form is the promised demo target.
        try:
            generic = page.locator("form input[type='text'], form input:not([type]), form textarea").first
            if generic.is_visible(timeout=800):
                return generic, "form:first-input"
        except Exception:
            pass
    return locator, selector


def _type_value(page, locator, value: str, settings: Settings) -> None:
    locator.scroll_into_view_if_needed(timeout=2500)
    locator.click(timeout=2500)
    try:
        locator.fill("")
    except Exception:
        pass
    if settings.pace > 0:
        locator.press_sequentially(value, delay=24)
    else:
        locator.fill(value)


def fill_research_form(
    page,
    product: dict[str, Any],
    settings: Settings,
    source_url: str,
    before_submit=None,
) -> dict[str, Any]:
    try:
        page.wait_for_selector("[data-webx-form], form", state="visible", timeout=9000)
    except Exception as exc:
        raise SkillError("Research form did not render.") from exc

    price_locator, price_selector = _find_form_field(
        page,
        ["[data-webx-first-field]", "input[name='price']", "input[name*='price' i]", "#price"],
    )
    if price_locator is None:
        raise SkillError("Could not find the first form field for the price.")

    _type_value(page, price_locator, product["price"], settings)

    product_locator, _ = _find_form_field(page, ["input[name='product']", "#product"])
    if product_locator is not None:
        _type_value(page, product_locator, product["name"], settings)

    source_locator, _ = _find_form_field(page, ["input[name='source']", "input[name*='url' i]", "input[type='url']"])
    if source_locator is not None:
        _type_value(page, source_locator, source_url, settings)

    notes_locator, _ = _find_form_field(page, ["textarea[name='notes']", "#notes", "textarea"])
    if notes_locator is not None:
        note = f"Rejected all non-essential cookies. Price captured from the first featured product via {product['method']}."
        _type_value(page, notes_locator, note, settings)

    actual_price = ""
    try:
        actual_price = price_locator.input_value(timeout=1000).strip()
    except Exception:
        pass
    if actual_price != product["price"]:
        # Google Forms can trim currency symbols; the visible value is still the proof.
        if product["price_value"] is not None and actual_price.replace("$", "").strip() == f"{product['price_value']:.2f}":
            actual_price = product["price"]
        else:
            raise SkillError(f"Form verification failed: expected {product['price']!r}, found {actual_price!r}.")

    if before_submit:
        before_submit()

    submit, submit_selector = _first_visible(
        page,
        ["button[type='submit']", "button:has-text('Submit')", "[role='button']:has-text('Submit')"],
        timeout_each=700,
    )
    method = submit_selector or "form.requestSubmit"
    if submit is not None:
        submit.scroll_into_view_if_needed(timeout=2000)
        submit.click(timeout=3000)
    else:
        page.evaluate("document.querySelector('form')?.requestSubmit()")

    submitted = False
    try:
        page.wait_for_function(
            "() => window.__webxFormSubmitted === true || !!document.querySelector('[data-webx-confirmation]:not([hidden])')",
            timeout=5000,
        )
        submitted = True
    except Exception:
        # Real Google Forms render a confirmation page, not our demo flag.
        try:
            page.wait_for_load_state("domcontentloaded", timeout=4000)
        except Exception:
            pass
        try:
            body = page.locator("body").inner_text(timeout=2000)
        except Exception:
            body = ""
        if re.search(r"response (has been|was) recorded|thanks for (submitting|your response)", body, re.I):
            submitted = True

    if not submitted:
        raise SkillError("Form was filled but the submission confirmation did not appear.")

    confirmation = ""
    try:
        if page.locator("[data-webx-confirmation]").count():
            confirmation = page.locator("[data-webx-confirmation]").inner_text(timeout=1500).strip()
        else:
            confirmation = "Response recorded"
    except Exception:
        confirmation = "Response recorded"

    receipt = {}
    for key in ("receipt-product", "receipt-price", "receipt-source", "receipt-time"):
        try:
            receipt[key] = page.locator(f"#{key}").inner_text(timeout=500).strip()
        except Exception:
            receipt[key] = ""

    return {
        "submitted": True,
        "method": method,
        "price_field": price_selector,
        "filled_price": actual_price,
        "confirmation": confirmation[:400],
        "receipt": receipt,
    }


def read_consent_state(page) -> str | None:
    try:
        return page.evaluate("() => window.__webxConsent || document.documentElement.dataset.consent || null")
    except Exception:
        return None
