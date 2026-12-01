"""Integration Test: PolySkill wired directly into webx-extension (UI, worker, content, trust, voice)."""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from webx.voice_router import route_deterministic

EXT_DIR = ROOT / "webx-extension"

PRODUCTS = [
    {"id": 1, "t": "Studio Pro Headphones", "p": 1499, "mrp": 2999, "unit": "", "deliv": 0},
    {"id": 2, "t": "Basic Wired Headphones", "p": 69, "mrp": 399, "unit": "(₹6,900/100 g)", "deliv": 79},
    {"id": 3, "t": "JBL Tune Headphones", "p": 3499, "mrp": 4999, "unit": "", "deliv": 0},
    {"id": 4, "t": "Budget Earphones", "p": 89, "mrp": 299, "unit": "", "deliv": 45},
    {"id": 5, "t": "Clip-On Headphones", "p": 199, "mrp": 599, "unit": "", "deliv": 40},
    {"id": 6, "t": "Sport Neckband Headphones", "p": 249, "mrp": 799, "unit": "", "deliv": 0},
    {"id": 7, "t": "Classic Foam Headphones", "p": 239, "mrp": 699, "unit": "", "deliv": 50},
    {"id": 8, "t": "Over-Ear Studio Headphones", "p": 999, "mrp": 1999, "unit": "", "deliv": 0},
]


class _ShopHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args) -> None:
        return

    def do_GET(self) -> None:
        u = urlparse(self.path)
        qs = parse_qs(u.query)
        if u.path == "/":
            html = """<!doctype html><html><head><meta charset="utf-8"><title>Webx Shop</title></head><body>
              <h1>Webx Store</h1>
              <form action="/search" method="GET">
                <input type="text" role="combobox" aria-autocomplete="list" aria-label="Search store" name="q" />
                <button type="submit">Search</button>
              </form>
            </body></html>"""
        elif u.path == "/search":
            q = (qs.get("q") or [""])[0].lower()
            sort = (qs.get("sort") or qs.get("s") or [""])[0]
            items = [x for x in PRODUCTS if q in x["t"].lower()]
            if sort in ("asc", "price-asc-rank"):
                items = sorted(items, key=lambda x: x["p"])
            cards = "".join(
                f'<div class="product-card s-result-item" data-component-type="s-search-result">'
                f'<h3><a href="/dp/B00{x["id"]}?id={x["id"]}" target="_blank">{x["t"]}</a></h3>'
                f'<span class="a-price"><span class="a-offscreen">₹{x["p"]}</span></span>'
                f'<span class="a-size-base a-color-secondary">{x["unit"]}</span>'
                f'<span class="a-price" data-a-strike="true"><span class="a-offscreen">₹{x["mrp"]}</span></span>'
                f'{("<span>₹" + str(x["deliv"]) + " delivery</span>") if x["deliv"] else ""}'
                f'</div>'
                for x in items
            )
            html = f"""<!doctype html><html><head><meta charset="utf-8"><title>Results</title></head><body>
              <div class="s-carousel-container">
                <div class="product-card"><span>Sponsored</span><a href="/product?id=98">EPOS Pro</a><span>₹24,990</span></div>
              </div>
              <div class="s-result-item AdHolder" data-component-type="sp-sponsored-result">
                <span>Sponsored</span>
                <h3><a href="https://sponsored-ads.amazon.in/clk/bose">Bose QuietComfort Ultra Headphones</a></h3>
                <span class="a-price"><span class="a-offscreen">₹49,900</span></span>
              </div>
              <select id="s-result-sort-select" name="s" aria-label="Sort by:" style="display:none"
                onchange="location.href='/search?q={q}&s=' + this.value">
                <option value="relevanceblender">Featured</option>
                <option value="price-asc-rank">Price: Low to High</option>
                <option value="price-desc-rank">Price: High to Low</option>
              </select>
              <div class="grid">{cards}</div>
            </body></html>"""
        elif u.path.startswith("/dp/") or u.path == "/product":
            pid = int((qs.get("id") or ["2"])[0])
            prod = next((x for x in PRODUCTS if x["id"] == pid), PRODUCTS[1])
            html = f"""<!doctype html><html><head><meta charset="utf-8"><title>{prod["t"]}</title></head><body>
              <h1>{prod["t"]}</h1><p>₹{prod["p"]}</p>
            </body></html>"""
        else:
            html = "<h1>404</h1>"

        body = html.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def test_voice_router_polyskill_triggers() -> None:
    r1 = route_deterministic("run skill for headphones under 5000")
    assert r1 is not None and r1["ok"] is True
    assert r1["action"] == "polyskill_run"
    assert r1["params"] == {"item": "headphones", "budget": 5000}

    r2 = route_deterministic("find cheapest wireless mouse under 1500")
    assert r2 is not None and r2["ok"] is True
    assert r2["action"] == "polyskill_run"
    assert r2["params"] == {"item": "wireless mouse", "budget": 1500}


def test_webx_extension_polyskill_end_to_end() -> None:
    srv = ThreadingHTTPServer(("127.0.0.1", 0), _ShopHandler)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()

    try:
        with tempfile.TemporaryDirectory(prefix="webx_polyskill_int_") as user_data_dir:
            exe = os.getenv("PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH")
            if not exe:
                for cand in (
                    "/usr/bin/brave",
                    "/usr/bin/chromium",
                    "/usr/bin/chromium-browser",
                    "/opt/google/chrome/google-chrome",
                ):
                    if Path(cand).exists():
                        exe = cand
                        break
            assert exe, "No Chromium/Brave executable found for extension test"

            with sync_playwright() as pw:
                ctx = pw.chromium.launch_persistent_context(
                    user_data_dir,
                    executable_path=exe,
                    headless=True,
                    args=[
                        "--headless=new",
                        f"--disable-extensions-except={EXT_DIR}",
                        f"--load-extension={EXT_DIR}",
                    ],
                )
                try:
                    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=10000)
                    ext_id = sw.url.split("/")[2]

                    sp_page = ctx.new_page()
                    sp_page.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")

                    # Verify sidepanel quick-open Skills button + PolySkill card
                    sp_page.locator("#quick-skills-btn").click()
                    assert sp_page.locator("#panel-skills").is_visible()
                    assert sp_page.locator("#polyskill-card").is_visible()
                    assert sp_page.locator("#polyskill-trust-badge").inner_text().strip() == "PolicyGate + Ed25519 Verified"

                    # Clear any adapters and navigate a shop tab
                    sp_page.evaluate("async () => await chrome.runtime.sendMessage({__webx: true, type: 'polyskill:adaptersClear'})")

                    shop_page = ctx.new_page()
                    base_url = f"http://127.0.0.1:{port}/"
                    shop_page.goto(base_url, wait_until="domcontentloaded")

                    # Cold run via webx background polyskill:run
                    cold = sp_page.evaluate(
                        """async ([u]) => {
                          const tab = (await chrome.tabs.query({})).find(t => t.url && t.url.startsWith(u));
                          return await chrome.runtime.sendMessage({
                            __webx: true,
                            type: 'polyskill:run',
                            payload: { tabId: tab.id, skill: 'cheapest_under', params: { item: 'headphones', budget: 5000 }, rankMode: 'none' }
                          });
                        }""",
                        [base_url],
                    )
                    assert cold.get("ok") is True, f"Cold run failed: {json.dumps(cold)}"
                    assert cold.get("error") is None
                    assert cold["steps"][1]["id"] == "sort" and cold["steps"][1]["ok"] is True
                    assert cold["steps"][2].get("price") == 69
                    assert cold["steps"][2].get("control") != "Bose QuietComfort Ultra Headphones"
                    assert cold.get("signedBundle") is not None
                    assert isinstance(cold["signedBundle"].get("publicKeyJwk"), dict)
                    assert isinstance(cold["signedBundle"].get("signature"), str)

                    # Ed25519 receipt + manifest bundle verification on content script
                    ver = sp_page.evaluate(
                        """async ([u, b, rc]) => {
                          const tab = (await chrome.tabs.query({})).find(t => t.url && t.url.startsWith(u));
                          return await chrome.tabs.sendMessage(tab.id, {
                            __webx: true,
                            type: 'polyskill:verifyBundle',
                            payload: { signedBundle: b, receipts: rc }
                          });
                        }""",
                        [f"http://127.0.0.1:{port}", cold.get("signedBundle"), cold.get("receipts")],
                    )
                    assert ver.get("valid") is True, f"Ed25519 bundle verify failed: {ver}"

                    # PolicyGate blocks side-effect intents fail-closed
                    gate = sp_page.evaluate(
                        """async ([u]) => {
                          const tab = (await chrome.tabs.query({})).find(t => t.url && t.url.startsWith(u));
                          return await chrome.tabs.sendMessage(tab.id, {
                            __webx: true,
                            type: 'polyskill:enforceTrust',
                            payload: { ctx: { site: '127.0.0.1', action: 'click', targetText: 'Place Order / Checkout' } }
                          });
                        }""",
                        [f"http://127.0.0.1:{port}"],
                    )
                    assert gate.get("allowed") is False, f"PolicyGate should block checkout: {gate}"

                    # Warm run on fresh tab -> 0 model calls
                    warm_page = ctx.new_page()
                    warm_page.goto(base_url, wait_until="domcontentloaded")
                    warm = sp_page.evaluate(
                        """async ([u, oldId]) => {
                          const tabs = (await chrome.tabs.query({})).filter(t => t.url && t.url.startsWith(u) && t.id !== oldId);
                          const tab = tabs[tabs.length - 1];
                          return await chrome.runtime.sendMessage({
                            __webx: true,
                            type: 'polyskill:run',
                            payload: { tabId: tab.id, skill: 'cheapest_under', params: { item: 'headphones', budget: 5000 }, rankMode: 'none' }
                          });
                        }""",
                        [base_url, cold.get("tabId") or -1],
                    )
                    assert warm.get("ok") is True, f"Warm run failed: {json.dumps(warm)}"
                    assert warm.get("modelCalls", -1) == 0
                    assert warm["steps"][2].get("price") == 69
                finally:
                    ctx.close()
    finally:
        srv.shutdown()


if __name__ == "__main__":
    test_voice_router_polyskill_triggers()
    test_webx_extension_polyskill_end_to_end()
    print("PASS: webx-extension PolySkill integration (UI + cold->warm + Ed25519 + PolicyGate + Voice)")
