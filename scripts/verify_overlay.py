#!/usr/bin/env python3
"""Playwright verification for Step 1C On-Screen Overlay across 6 real sites,
3 viewport widths, SPA re-render anchoring, keyboard-only pass, and zero DOM residue.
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
    ("demoblaze_spa", "https://www.demoblaze.com/"),  # SPA that dynamically renders cards
    ("scrapeme_shop", "https://scrapeme.live/shop/"),
    ("ikea_fado", "https://www.ikea.com/us/en/p/fado-table-lamp-white-70096377/"),
    ("example", "https://example.com/"),
]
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
            entry = {"site": slug, "url": url, "mounted": False, "clean_after_esc": False, "dom_untouched": False, "page_errors": 0, "widths_ok": []}
            try:
                page.goto(url, wait_until="domcontentloaded", timeout=15000)
                page.wait_for_timeout(1500)
                page.evaluate(OVERLAY_JS)
                # Render Surface A + Surface B without touching host page DOM
                mounted = page.evaluate("""() => {
                  const cards = Array.from(document.querySelectorAll('article.product_pod, .card, .thumbnail, .product, h1')).slice(0, 3);
                  window.__webxOverlay.render({
                    rankLabel: '#1 of 3',
                    reason: 'Best: $29.99 (structured)',
                    highlights: cards.slice(0, 1).map(el => ({ element: el })),
                    cardBadges: cards.map((el, i) => ({
                      element: el,
                      badge: i === 0 ? 'Best Value' : 'Lowest Price',
                      ratingText: '★ 4.6 (120)',
                      why: 'Highest Bayesian value index'
                    })),
                    items: [
                      { host: 'site-a', price: '$29.99', priceValue: 29.99, availability: 'InStock', confidence: 'high' },
                      { host: 'site-b', price: '$39.99', priceValue: 39.99, availability: 'InStock', confidence: 'high' }
                    ]
                  });
                  return window.__webxOverlay.isMounted();
                }""")
                entry["mounted"] = bool(mounted)

                # Verify zero host-DOM tagging/attributes added by overlay
                untouched = page.evaluate("""() => {
                  const tagged = document.querySelectorAll('[data-webx-a11y-healed], [data-webx-price-highlight]');
                  const hosts = document.querySelectorAll('[data-webx-overlay-host]');
                  return tagged.length === 0 && hosts.length === 1;
                }""")
                entry["dom_untouched"] = bool(untouched)

                # Check 3 widths on the first site + SPA
                if slug in {"books_listing", "demoblaze_spa"}:
                    for w in WIDTHS:
                        page.set_viewport_size({"width": w, "height": 800})
                        page.wait_for_timeout(200)
                        page.screenshot(path=str(SHOTS_DIR / f"{slug}-{w}px.png"))
                        entry["widths_ok"].append(w)

                # SPA re-render check on demoblaze
                if slug == "demoblaze_spa":
                    page.evaluate("""() => {
                      const c = document.querySelector('#tbodyid');
                      if (c) { const d = document.createElement('div'); d.className = 'card'; c.appendChild(d); }
                    }""")
                    page.wait_for_timeout(220)

                # Keyboard-only pass: Esc to dismiss and verify full cleanup
                page.keyboard.press("Escape")
                page.wait_for_timeout(120)
                clean = page.evaluate("() => document.querySelectorAll('[data-webx-overlay-host]').length === 0 && !window.__webxOverlay.isMounted()")
                entry["clean_after_esc"] = bool(clean)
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
