#!/usr/bin/env python3
"""End-to-End Playwright verification for Step 1D (In-page Search Ranker + Cross-Tab Auto-Search).

Scenario 1: Local two-retailer search fixture (ShopA search results + ShopB homepage with search bar).
Scenario 2: Live public catalog/search sites (books.toscrape.com + scrapeme.live/shop/).
"""

from __future__ import annotations

import http.server
import json
import socketserver
import sys
import tempfile
import threading
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from webx.browser import find_browser
from webx.config import load_settings
from webx.receipt import verify_receipt

EXT_DIR = ROOT / "webx-extension"
VERIFY_HTML = ROOT / "verify.html"


def _card_html(title: str, price: str, rating: str, reviews: int) -> str:
    return (
        f'<div class="p-card" style="padding:12px;margin:8px;border:1px solid #ccc;">'
        f'<h3><a href="#item">{title}</a></h3>'
        f'<div class="price">{price}</div>'
        f'<div class="rating">{rating} out of 5 · {reviews} reviews</div>'
        f'</div>'
    )


def _start_shop_servers():
    class _ShopA(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            cards = [
                _card_html("Washing Machine Cover 7kg Waterproof", "₹249", "4.7", 900),
                _card_html("BrandX 6kg Washing Machine Semi Auto", "₹11,990", "4.2", 210),
                _card_html("LG 7kg Front Load Washing Machine", "₹24,500", "4.6", 1200),
                _card_html("Samsung 7kg EcoBubble Washing Machine", "₹22,990", "4.5", 850),
                _card_html("Whirlpool 7kg Top Load Washing Machine", "₹16,490", "4.3", 420),
                _card_html("IFB 7kg Front Load Washing Machine", "₹23,990", "4.4", 310),
                _card_html("Godrej 7kg Top Load Washing Machine", "₹15,490", "4.1", 190),
                _card_html("Haier 7kg Front Load Washing Machine", "₹21,490", "4.4", 510),
            ]
            html = f"<html><head><title>ShopA Search</title></head><body><h1>Results for washing machine 7kg</h1><div class='grid'>{''.join(cards)}</div></body></html>"
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(html.encode("utf-8"))

        def log_message(self, *args):
            pass

    class _ShopB(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            parsed = urlparse(self.path)
            if parsed.path == "/search":
                q = parse_qs(parsed.query).get("q", [""])[0]
                spacer = '<div style="height:1100px;">Sponsored banner</div>'
                cards = [
                    _card_html("ShopB Standard 7kg Washing Machine", "₹19,990", "4.2", 180),
                    _card_html("ShopB Pro 7kg Washing Machine", "₹21,500", "4.5", 400),
                    _card_html("ShopB Value 7kg Washing Machine", "₹15,990", "4.8", 950),
                    _card_html("ShopB Heavy 7kg Washing Machine", "₹25,490", "4.6", 320),
                ]
                html = f"<html><head><title>ShopB Results</title></head><body><h1>Results for {q}</h1><input type='search' aria-label='Search products' value='{q}'/>{spacer}<div class='grid'>{''.join(cards)}</div></body></html>"
            else:
                html = (
                    "<html><head><title>ShopB Home</title></head><body>"
                    "<h1>ShopB Storefront</h1>"
                    "<form action='/search' method='get'>"
                    "<input type='search' name='q' aria-label='Search products' placeholder='Search ShopB...' />"
                    "<button type='submit'>Search</button>"
                    "</form></body></html>"
                )
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(html.encode("utf-8"))

        def log_message(self, *args):
            pass

    srv_a = socketserver.TCPServer(("127.0.0.1", 0), _ShopA)
    srv_b = socketserver.TCPServer(("127.0.0.1", 0), _ShopB)
    threading.Thread(target=srv_a.serve_forever, daemon=True).start()
    threading.Thread(target=srv_b.serve_forever, daemon=True).start()
    return srv_a, srv_b


def main() -> int:
    srv_a, srv_b = _start_shop_servers()
    url_a = f"http://127.0.0.1:{srv_a.server_address[1]}/s?k=washing+machine+7kg"
    url_b = f"http://127.0.0.1:{srv_b.server_address[1]}/"
    brave_path = "/usr/bin/brave" if Path("/usr/bin/brave").exists() else find_browser(load_settings())
    report: dict[str, object] = {}

    try:
        with tempfile.TemporaryDirectory() as user_data_dir:
            with sync_playwright() as p:
                ctx = p.chromium.launch_persistent_context(
                    user_data_dir,
                    executable_path=brave_path,
                    headless=True,
                    args=[
                        "--headless=new",
                        f"--disable-extensions-except={EXT_DIR}",
                        f"--load-extension={EXT_DIR}",
                    ],
                )
                sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=10000)
                ext_id = sw.url.split("/")[2]

                # Scenario 1: Local Two-Retailer Search Fixture
                tab1 = ctx.new_page()
                tab1.goto(url_a, wait_until="domcontentloaded", timeout=8000)
                tab2 = ctx.new_page()
                tab2.goto(url_b, wait_until="domcontentloaded", timeout=8000)
                tab1.bring_to_front()
                tab1.wait_for_timeout(300)

                sp = ctx.new_page()
                sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded", timeout=8000)
                # Ensure background sees Tab 1 as active http tab when Compare Search runs
                sp.evaluate("""async () => {
                  const tabs = await chrome.tabs.query({});
                  const t1 = tabs.find(t => (t.url || '').includes('k=washing+machine+7kg'));
                  if (t1) await chrome.tabs.update(t1.id, { active: true });
                }""")
                sp.wait_for_timeout(200)
                sp.click("#detect-search-btn")
                sp.wait_for_timeout(300)
                detected_q = sp.locator("#search-query-input").input_value()

                sp.click("#compare-search-btn")
                sp.wait_for_selector("#search-compare-results div", timeout=12000)
                results_text = sp.locator("#search-compare-results").inner_text()
                tab2_url_after = tab2.url

                # Click "Switch to tab & highlight" for a Tab 2 winner
                switch_btns = sp.locator("#search-compare-results button", has_text="Switch to tab & highlight")
                switch_count = switch_btns.count()
                if switch_count > 0:
                    switch_btns.first.click()
                    tab2.wait_for_timeout(450)
                tab2_scroll_y = tab2.evaluate("() => window.scrollY")

                # Export and verify the Ed25519 receipt for the cross-tab search
                receipt = sp.evaluate("""async () => {
                  const res = await new Promise((resolve) => {
                    chrome.runtime.sendMessage({ __webx: true, type: "loop:exportReceipt", payload: {} }, resolve);
                  });
                  return res && res.receipt;
                }""")
                py_verify = verify_receipt(receipt) if receipt else None
                vp = ctx.new_page()
                vp.goto(VERIFY_HTML.as_uri(), wait_until="domcontentloaded", timeout=8000)
                vp.fill("#receipt-json", json.dumps(receipt or {}, indent=2))
                vp.click("#verify-btn")
                vp.wait_for_selector("#result:not([hidden])", timeout=5000)
                vp_text = vp.locator("#result").inner_text()

                report["scenario1_local_two_retailer"] = {
                    "detected_query": detected_q,
                    "tab2_auto_searched_url": tab2_url_after,
                    "switch_button_count": switch_count,
                    "tab2_scroll_y": tab2_scroll_y,
                    "has_shopb_winner_in_results": "ShopB Value 7kg Washing Machine" in results_text,
                    "has_why_filtered": "Excluded" in results_text,
                    "receipt_events": [e.get("action") for e in (receipt or {}).get("events", [])],
                    "receipt_verified": bool(py_verify and py_verify.valid and "Verified: hash chain intact & Ed25519 signature valid" in vp_text),
                    "passed": (
                        detected_q == "washing machine 7kg"
                        and "/search?q=washing" in tab2_url_after
                        and "ShopB Value 7kg Washing Machine" in results_text
                        and "Excluded" in results_text
                        and switch_count >= 1
                        and tab2_scroll_y > 0
                        and bool(py_verify and py_verify.valid)
                        and "Verified: hash chain intact & Ed25519 signature valid" in vp_text
                    ),
                }

                # Scenario 2: Live Public Search/Catalog Sites
                live1 = ctx.new_page()
                live1.goto("https://books.toscrape.com/catalogue/category/books/mystery_3/index.html", wait_until="domcontentloaded", timeout=15000)
                live2 = ctx.new_page()
                live2.goto("https://scrapeme.live/shop/", wait_until="domcontentloaded", timeout=15000)
                live2.bring_to_front()
                live2.wait_for_timeout(300)

                live_res = sp.evaluate("""async () => {
                  const tabs = await chrome.tabs.query({});
                  const t1 = tabs.find(t => (t.url || '').includes('books.toscrape.com'));
                  const t2 = tabs.find(t => (t.url || '').includes('scrapeme.live'));
                  if (t2) await chrome.tabs.update(t2.id, { active: true });
                  return await new Promise((resolve) => {
                    chrome.runtime.sendMessage({
                      __webx: true,
                      type: "search:compare",
                      payload: { query: "", selectedTabIds: [t1 && t1.id, t2 && t2.id].filter(Boolean) }
                    }, resolve);
                  });
                }""")
                report["scenario2_live_public"] = {
                    "ok": bool(live_res and live_res.get("ok")),
                    "tabs_compared": len((live_res or {}).get("perTabWinners") or []),
                    "combined_count": len((live_res or {}).get("combined") or []),
                    "passed": bool(live_res and live_res.get("ok")) and len((live_res or {}).get("combined") or []) >= 2,
                }

                ctx.close()
    finally:
        srv_a.shutdown()
        srv_b.shutdown()
        srv_a.server_close()
        srv_b.server_close()

    (ROOT / "benchmarks" / "search_compare_verify.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))
    all_ok = all(bool(v.get("passed")) for v in report.values() if isinstance(v, dict))
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
