#!/usr/bin/env python3
"""Playwright verification for Step 1C-CLOSE:
(a) Badge-to-card bounding-box overlap after scroll & SPA re-render
(b) CLS with overlay off vs on
(c) Keyboard-only pass (no focus stolen, Alt+Shift+W hotkey, aria-live, tab order, Esc)
(d) Auto-hide on password and payment fields
(e) Screenshots at 390 / 768 / 1440 on 4 real sites
(f) Badges render only for Tier 1-2 at medium+ confidence
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from webx.browser import find_browser
from webx.config import load_settings

OVERLAY_JS = (ROOT / "webx-extension" / "overlay.js").read_text(encoding="utf-8")
SHOTS_DIR = ROOT / "benchmarks" / "overlay_shots"

SITES = [
    ("books_listing", "https://books.toscrape.com/catalogue/page-1.html"),
    ("webscraper_laptops", "https://webscraper.io/test-sites/e-commerce/allinone/computers/laptops"),
    ("demoblaze_spa", "https://www.demoblaze.com/"),
    ("scrapeme_shop", "https://scrapeme.live/shop/"),
    ("ikea_fado", "https://www.ikea.com/us/en/p/fado-table-lamp-white-70096377/"),
    ("example", "https://example.com/"),
]
SHOT_SITES = {"books_listing", "webscraper_laptops", "demoblaze_spa", "scrapeme_shop"}
WIDTHS = [390, 768, 1440]


def main() -> int:
    SHOTS_DIR.mkdir(parents=True, exist_ok=True)
    exe = find_browser(load_settings())
    report = []

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=exe, headless=True)
        for slug, url in SITES:
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            page_errors: list[str] = []
            page.on("pageerror", lambda err: page_errors.append(str(err)))
            entry = {
                "site": slug,
                "url": url,
                "mounted": False,
                "dom_untouched": False,
                "overlap_ok_after_scroll": False,
                "cls_off": 0.0,
                "cls_on": 0.0,
                "no_focus_stolen": False,
                "hotkey_toggles": False,
                "aria_live_fired": False,
                "auto_hide_password": False,
                "auto_hide_payment": False,
                "tier_gate_ok": False,
                "clean_after_esc": False,
                "widths_ok": [],
                "page_errors": 0,
            }
            try:
                page.goto(url, wait_until="domcontentloaded", timeout=15000)
                page.wait_for_timeout(1500)

                # Measure CLS before overlay
                page.evaluate("""() => {
                  window.__webxCls = 0;
                  new PerformanceObserver((list) => {
                    for (const e of list.getEntries()) {
                      if (!e.hadRecentInput) window.__webxCls += e.value;
                    }
                  }).observe({ type: 'layout-shift', buffered: true });
                }""")
                page.wait_for_timeout(200)
                entry["cls_off"] = round(float(page.evaluate("() => window.__webxCls || 0")), 5)

                page.evaluate(OVERLAY_JS)

                # (f) Tier 3 / low confidence must render 0 badges
                zero_badges = page.evaluate("""() => {
                  const card = document.querySelector('article.product_pod, .card, .thumbnail, .product, h1');
                  window.__webxOverlay.render({
                    cardBadges: card ? [{ element: card, tier: 'estimated', confidence: 'low', badge: 'Should Not Render' }] : []
                  });
                  return window.__webxOverlay.getBadgeBoxes().length === 0;
                }""")

                # Render Tier 1/2 medium+ confidence badges + tray + test page input
                entry["mounted"] = bool(page.evaluate("""() => {
                  const cards = Array.from(document.querySelectorAll('article.product_pod, .card, .thumbnail, .product, h1')).slice(0, 3);
                  window.__webxOverlay.render({
                    rankLabel: '#1 of 3',
                    reason: 'Best: $29.99 (structured)',
                    highlights: cards.slice(0, 1).map(el => ({ element: el })),
                    cardBadges: cards.map((el, i) => ({
                      element: el,
                      tier: 'listing',
                      confidence: 'medium',
                      badge: i === 0 ? 'Best Value' : 'Lowest Price',
                      ratingText: '★ 4.6 (120)',
                      why: 'Highest Bayesian value index'
                    })),
                    items: [
                      { host: 'site-a', price: '$29.99', priceValue: 29.99, availability: 'InStock', confidence: 'high' },
                      { host: 'site-b', price: '$39.99', priceValue: 39.99, availability: 'InStock', confidence: 'high' }
                    ]
                  });
                  return window.__webxOverlay.isMounted() && window.__webxOverlay.getFocusableCount() >= 3;
                }"""))
                entry["tier_gate_ok"] = bool(zero_badges and page.evaluate("() => window.__webxOverlay.getBadgeBoxes().length > 0"))

                entry["dom_untouched"] = bool(page.evaluate("""() => {
                  const tagged = document.querySelectorAll('[data-webx-a11y-healed], [data-webx-price-highlight]');
                  const hosts = document.querySelectorAll('[data-webx-overlay-host]');
                  return tagged.length === 0 && hosts.length === 1;
                }"""))

                # (a) Scroll and verify badge boxes overlap their own cards
                page.evaluate("() => window.scrollBy(0, 120)")
                page.wait_for_timeout(200)
                if slug == "demoblaze_spa":
                    # SPA re-render mutation check
                    page.evaluate("""() => {
                      const c = document.querySelector('#tbodyid');
                      if (c) { const d = document.createElement('div'); d.className = 'card'; c.appendChild(d); }
                    }""")
                    page.wait_for_timeout(220)

                entry["overlap_ok_after_scroll"] = bool(page.evaluate("""() => {
                  const cards = Array.from(document.querySelectorAll('article.product_pod, .card, .thumbnail, .product, h1')).slice(0, 3);
                  const boxes = window.__webxOverlay.getBadgeBoxes();
                  if (!boxes.length || !cards.length) return false;
                  return boxes.every((b, idx) => {
                    const c = cards[idx];
                    if (!c) return true;
                    const r = c.getBoundingClientRect();
                    if (r.bottom < 0 || r.top > window.innerHeight) return true;
                    const xOverlap = Math.min(b.right, r.right) - Math.max(b.left, r.left);
                    const yOverlap = Math.min(b.bottom, r.bottom) - Math.max(b.top, r.top);
                    return xOverlap > 0 && yOverlap > 0;
                  });
                }"""))

                # (b) CLS with overlay on
                entry["cls_on"] = round(float(page.evaluate("() => window.__webxCls || 0")), 5)

                # (c) Keyboard-only pass: no focus stolen + Alt+Shift+W hotkey + aria-live
                entry["aria_live_fired"] = bool(page.evaluate("() => window.__webxOverlay.getLastAnnouncement().length > 0"))
                entry["no_focus_stolen"] = bool(page.evaluate("""() => {
                  const inp = document.createElement('input');
                  inp.id = '__test_focus_inp';
                  document.body.appendChild(inp);
                  inp.focus();
                  window.__webxOverlay.render({ rankLabel: '#1 of 3', items: [{ host: 'a', price: '$10.00', priceValue: 10 }] });
                  const kept = document.activeElement === inp;
                  inp.remove();
                  return kept;
                }"""))

                page.keyboard.press("Alt+Shift+W")
                page.wait_for_timeout(80)
                hidden_after_hotkey = page.evaluate("() => window.__webxOverlay.isHidden()")
                page.keyboard.press("Alt+Shift+W")
                page.wait_for_timeout(80)
                shown_after_hotkey = not page.evaluate("() => window.__webxOverlay.isHidden()")
                entry["hotkey_toggles"] = bool(hidden_after_hotkey and shown_after_hotkey)

                # (d) Auto-hide on password and payment fields
                entry["auto_hide_password"] = bool(page.evaluate("""() => {
                  const pw = document.createElement('input');
                  pw.type = 'password';
                  document.body.appendChild(pw);
                  pw.focus();
                  const hid = window.__webxOverlay.isHidden();
                  pw.remove();
                  return hid;
                }"""))
                page.evaluate("() => window.__webxOverlay.render({ rankLabel: '#1 of 3', items: [{ host: 'a', price: '$10.00', priceValue: 10 }] })")
                entry["auto_hide_payment"] = bool(page.evaluate("""() => {
                  const cc = document.createElement('input');
                  cc.setAttribute('autocomplete', 'cc-number');
                  document.body.appendChild(cc);
                  cc.focus();
                  const hid = window.__webxOverlay.isHidden();
                  cc.remove();
                  return hid;
                }"""))

                # (e) Screenshots at 3 widths on 4 sites
                page.evaluate("() => window.__webxOverlay.render({ rankLabel: '#1 of 3', reason: 'Best: $29.99', items: [{ host: 'site-a', price: '$29.99', priceValue: 29.99, availability: 'InStock', confidence: 'high' }] })")
                if slug in SHOT_SITES:
                    for w in WIDTHS:
                        page.set_viewport_size({"width": w, "height": 800})
                        page.wait_for_timeout(180)
                        page.screenshot(path=str(SHOTS_DIR / f"{slug}-{w}px.png"))
                        entry["widths_ok"].append(w)

                # Esc cleanup
                page.keyboard.press("Escape")
                page.wait_for_timeout(120)
                entry["clean_after_esc"] = bool(
                    page.evaluate("() => document.querySelectorAll('[data-webx-overlay-host]').length === 0 && !window.__webxOverlay.isMounted()")
                )
            except Exception as exc:
                entry["error"] = str(exc)[:140]
            finally:
                entry["page_errors"] = len(page_errors)
                ctx.close()
            report.append(entry)
            print(json.dumps(entry))
        browser.close()

    (ROOT / "benchmarks" / "overlay_verify.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
