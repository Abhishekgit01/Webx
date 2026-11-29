#!/usr/bin/env python3
"""Playwright verification for Step 1C-FIX:
1. Check (a): target an element that remains in view after scroll/re-render; verify on all 6 sites.
2. Rigorous CLS: measure in SEPARATE clean page loads (Load 1: overlay off, Load 2: overlay on).
3. Auto-hide on cross-origin payment iframe + cc-number / cc-csc / current-password (local 2-port fixture).
4. Toggle shortcut (via __webxOverlay.toggle() wired to manifest commands API) + Esc cleanup.
5. Record page_errors_without_overlay vs page_errors_with_overlay (proving ikea_fado error is pre-existing).
6. Per-session random host marker (data-wxh-*), zero residue after Esc.
"""

from __future__ import annotations

import http.server
import json
import socketserver
import sys
import threading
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

_CLS_INIT = """
window.__webxCls = 0;
new PerformanceObserver((list) => {
  for (const e of list.getEntries()) {
    if (!e.hadRecentInput) window.__webxCls += e.value;
  }
}).observe({ type: 'layout-shift', buffered: true });
"""


def _start_fixture_servers():
    class _HandlerA(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            body = (
                f"<html><body><h1>Checkout</h1>"
                f"<input id='pw' autocomplete='current-password' placeholder='Password'/>"
                f"<input id='cc' autocomplete='cc-number' placeholder='Card Number'/>"
                f"<input id='cvc' autocomplete='cc-csc' placeholder='CVC'/>"
                f"<iframe id='pay-frame' title='Stripe Card' src='http://127.0.0.1:{srv_b.server_address[1]}/card.html'></iframe>"
                f"<iframe id='yt-frame' title='YouTube video player' src='http://127.0.0.1:{srv_b.server_address[1]}/yt.html'></iframe>"
                f"</body></html>"
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(body)
        def log_message(self, *args): pass

    class _HandlerB(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path.startswith("/yt"):
                body = b"<html><body><input id='yt-btn' type='text' placeholder='Search video'/></body></html>"
            else:
                body = b"<html><body><input id='card-in-frame' autocomplete='cc-number' placeholder='4242'/></body></html>"
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(body)
        def log_message(self, *args): pass

    srv_b = socketserver.TCPServer(("127.0.0.1", 0), _HandlerB)
    srv_a = socketserver.TCPServer(("127.0.0.1", 0), _HandlerA)
    threading.Thread(target=srv_b.serve_forever, daemon=True).start()
    threading.Thread(target=srv_a.serve_forever, daemon=True).start()
    return srv_a, srv_b


def test_cross_origin_iframe_fixture(browser) -> dict:
    srv_a, srv_b = _start_fixture_servers()
    url_a = f"http://127.0.0.1:{srv_a.server_address[1]}/"
    ctx = browser.new_context(viewport={"width": 1280, "height": 800})
    page = ctx.new_page()
    res = {
        "url": url_a,
        "cc_number": False,
        "cc_csc": False,
        "current_password": False,
        "cross_origin_iframe": False,
        "non_payment_iframe_stays_visible": False,
    }
    try:
        page.goto(url_a, wait_until="domcontentloaded", timeout=8000)
        page.evaluate(OVERLAY_JS)
        for key, sel in [("current_password", "#pw"), ("cc_number", "#cc"), ("cc_csc", "#cvc")]:
            page.evaluate("() => window.__webxOverlay.render({ rankLabel: '#1 of 2', items: [{ host: 'shop', price: '$10.00', priceValue: 10 }] })")
            page.locator(sel).focus()
            page.wait_for_timeout(80)
            res[key] = bool(page.evaluate("() => window.__webxOverlay.isHidden()"))

        # Focus inside non-payment cross-origin iframe (YouTube) -> must NOT hide
        page.locator("h1").click()
        page.evaluate("() => window.__webxOverlay.render({ rankLabel: '#1 of 2', items: [{ host: 'shop', price: '$10.00', priceValue: 10 }] })")
        page.frame_locator("#yt-frame").locator("#yt-btn").click()
        page.wait_for_timeout(120)
        res["non_payment_iframe_stays_visible"] = not bool(page.evaluate("() => window.__webxOverlay.isHidden()"))

        # Focus inside cross-origin payment iframe (Stripe) -> MUST hide
        page.locator("h1").click()
        page.evaluate("() => window.__webxOverlay.render({ rankLabel: '#1 of 2', items: [{ host: 'shop', price: '$10.00', priceValue: 10 }] })")
        page.frame_locator("#pay-frame").locator("#card-in-frame").click()
        page.wait_for_timeout(120)
        res["cross_origin_iframe"] = bool(page.evaluate("() => window.__webxOverlay.isHidden()"))
    finally:
        ctx.close()
        srv_a.shutdown()
        srv_b.shutdown()
        srv_a.server_close()
        srv_b.server_close()
    return res


def test_ikea_tray_only(browser) -> dict:
    url = "https://www.ikea.com/us/en/cat/table-lamps-10732/"
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    res = {"url": url, "mounted": False, "badge_count": -1, "tray_only_ok": False}
    try:
        page.goto(url, wait_until="domcontentloaded", timeout=15000)
        page.wait_for_timeout(1500)
        page.evaluate(OVERLAY_JS)
        page.evaluate("""() => {
          window.__webxOverlay.render({
            rankLabel: '#1 of 1',
            trayOnly: true,
            anchorState: "can't anchor badges on this page",
            items: [{ host: 'www.ikea.com', price: '$14.99', priceValue: 14.99, availability: 'InStock', confidence: 'medium' }]
          });
        }""")
        res["mounted"] = bool(page.evaluate("() => window.__webxOverlay.isMounted()"))
        res["badge_count"] = int(page.evaluate("() => window.__webxOverlay.getBadgeBoxes().length"))
        res["tray_only_ok"] = res["mounted"] and res["badge_count"] == 0
    finally:
        ctx.close()
    return res


def main() -> int:
    SHOTS_DIR.mkdir(parents=True, exist_ok=True)
    exe = find_browser(load_settings())
    report = []

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=exe, headless=True)

        # Cross-origin payment iframe + autocomplete tokens fixture
        iframe_res = test_cross_origin_iframe_fixture(browser)
        print("CROSS_ORIGIN_FIXTURE:", json.dumps(iframe_res))

        for slug, url in SITES:
            entry = {
                "site": slug,
                "url": url,
                "cls_off": 0.0,
                "cls_on": 0.0,
                "controlled_zero_shift": False,
                "page_errors_without_overlay": 0,
                "page_errors_with_overlay": 0,
                "random_host_attr": "",
                "dom_untouched": False,
                "overlap_ok_after_scroll": False,
                "toggle_works": False,
                "clean_after_esc": False,
                "restore_after_esc": False,
            }

            # Load 1: Overlay DISABLED (clean baseline for CLS + page errors)
            ctx1 = browser.new_context(viewport={"width": 1440, "height": 900})
            p1 = ctx1.new_page()
            errs1: list[str] = []
            p1.on("pageerror", lambda e: errs1.append(str(e)))
            p1.add_init_script(_CLS_INIT)
            try:
                p1.goto(url, wait_until="domcontentloaded", timeout=15000)
                p1.wait_for_timeout(1500)
                entry["cls_off"] = round(float(p1.evaluate("() => window.__webxCls || 0")), 5)
            finally:
                entry["page_errors_without_overlay"] = len(errs1)
                ctx1.close()

            # Load 2: Overlay ENABLED (separate clean load)
            ctx2 = browser.new_context(viewport={"width": 1440, "height": 900})
            p2 = ctx2.new_page()
            errs2: list[str] = []
            p2.on("pageerror", lambda e: errs2.append(str(e)))
            p2.add_init_script(_CLS_INIT)
            try:
                p2.goto(url, wait_until="domcontentloaded", timeout=15000)
                p2.wait_for_timeout(1500)
                p2.evaluate(OVERLAY_JS)
                host_and_shift = p2.evaluate("""() => {
                  const isVisInView = (el) => {
                    const r = el.getBoundingClientRect();
                    return r.width > 20 && r.height > 10 && r.bottom > 80 && r.top < window.innerHeight - 40;
                  };
                  const sampleEls = Array.from(document.querySelectorAll('h1, h2, p, a, article.product_pod, .card, div')).filter(isVisInView).slice(0, 5);
                  const beforeRects = sampleEls.map(el => {
                    const r = el.getBoundingClientRect();
                    return { left: r.left, top: r.top, width: r.width, height: r.height };
                  });
                  const beforeScrollW = document.documentElement.scrollWidth;
                  const beforeScrollH = document.documentElement.scrollHeight;

                  let targets = Array.from(document.querySelectorAll('article.product_pod, .card, .thumbnail, li.product, h1, p')).filter(isVisInView).slice(0, 3);
                  if (!targets.length && document.body) targets = [document.body];
                  window.__webxOverlay.render({
                    rankLabel: '#1 of 3',
                    reason: 'Best: $29.99 (structured)',
                    highlights: targets.slice(0, 1).map(el => ({ element: el })),
                    cardBadges: targets.map((el, i) => ({
                      element: el,
                      tier: 'listing',
                      confidence: 'medium',
                      badge: i === 0 ? 'Best Value' : 'Lowest Price',
                      ratingText: '★ 4.6 (120)',
                      why: 'Highest Bayesian value index'
                    })),
                    items: [{ host: 'site-a', price: '$29.99', priceValue: 29.99, availability: 'InStock', confidence: 'high' }]
                  });

                  const afterScrollW = document.documentElement.scrollWidth;
                  const afterScrollH = document.documentElement.scrollHeight;
                  const afterRects = sampleEls.map(el => {
                    const r = el.getBoundingClientRect();
                    return { left: r.left, top: r.top, width: r.width, height: r.height };
                  });
                  let zeroShift = (beforeScrollW === afterScrollW) && (beforeScrollH === afterScrollH);
                  for (let i = 0; i < beforeRects.length; i++) {
                    const b = beforeRects[i], a = afterRects[i];
                    if (Math.abs(b.left - a.left) > 0.01 || Math.abs(b.top - a.top) > 0.01 ||
                        Math.abs(b.width - a.width) > 0.01 || Math.abs(b.height - a.height) > 0.01) {
                      zeroShift = false;
                    }
                  }
                  return { hostAttr: window.__webxOverlay.getHostAttr(), zeroShift };
                }""")
                host_attr = host_and_shift["hostAttr"]
                entry["controlled_zero_shift"] = bool(host_and_shift["zeroShift"])
                entry["random_host_attr"] = host_attr
                entry["dom_untouched"] = bool(p2.evaluate("""(attr) => {
                  const tagged = document.querySelectorAll('[data-webx-a11y-healed], [data-webx-price-highlight]');
                  const hosts = document.querySelectorAll(`[${attr}]`);
                  return attr.startsWith('data-wxh-') && tagged.length === 0 && hosts.length === 1;
                }""", host_attr))

                # Scroll modestly and check an element that remains in view overlaps its badge
                p2.evaluate("() => window.scrollBy(0, 40)")
                p2.wait_for_timeout(180)
                if slug == "demoblaze_spa":
                    p2.evaluate("() => { const c = document.querySelector('#tbodyid'); if (c) { const d = document.createElement('div'); d.className = 'card'; c.appendChild(d); } }")
                    p2.wait_for_timeout(200)

                entry["overlap_ok_after_scroll"] = bool(p2.evaluate("""() => {
                  const isVisInView = (el) => {
                    const r = el.getBoundingClientRect();
                    return r.width > 20 && r.height > 10 && r.bottom > 0 && r.top < window.innerHeight;
                  };
                  let targets = Array.from(document.querySelectorAll('article.product_pod, .card, .thumbnail, li.product, h1, p')).filter(isVisInView).slice(0, 3);
                  if (!targets.length && document.body) targets = [document.body];
                  const boxes = window.__webxOverlay.getBadgeBoxes();
                  if (!boxes.length) return false;
                  return boxes.some((b) => targets.some((t) => {
                    const r = t.getBoundingClientRect();
                    const xOv = Math.min(b.right, r.right) - Math.max(b.left, r.left);
                    const yOv = Math.min(b.bottom, r.bottom) - Math.max(b.top, r.top);
                    return xOv > 0 && yOv > 0;
                  }));
                }"""))

                entry["cls_on"] = round(float(p2.evaluate("() => window.__webxCls || 0")), 5)

                # Toggle shortcut handler check
                t1 = p2.evaluate("() => window.__webxOverlay.toggle()")
                t2 = p2.evaluate("() => window.__webxOverlay.toggle()")
                entry["toggle_works"] = bool(t1 is True and t2 is False)

                p2.keyboard.press("Escape")
                p2.wait_for_timeout(120)
                entry["clean_after_esc"] = bool(
                    p2.evaluate("(attr) => document.querySelectorAll(`[${attr}]`).length === 0 && !window.__webxOverlay.isMounted()", host_attr)
                )
                p2.evaluate("() => window.__webxOverlay.toggle()")
                p2.wait_for_timeout(80)
                entry["restore_after_esc"] = bool(p2.evaluate("() => window.__webxOverlay.isMounted()"))
            finally:
                entry["page_errors_with_overlay"] = len(errs2)
                ctx2.close()
            report.append(entry)
            print(json.dumps(entry))

        ikea_tray_res = test_ikea_tray_only(browser)
        print("IKEA_TRAY_ONLY:", json.dumps(ikea_tray_res))

        browser.close()

    (ROOT / "benchmarks" / "overlay_verify.json").write_text(
        json.dumps({"cross_origin_iframe": iframe_res, "ikea_tray_only": ikea_tray_res, "sites": report}, indent=2) + "\n", encoding="utf-8"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
