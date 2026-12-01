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
    assert r1["params"] == {"skill": "shopping-cheapest-under", "item": "headphones", "budget": 5000}

    r2 = route_deterministic("find cheapest wireless mouse under 1500")
    assert r2 is not None and r2["ok"] is True
    assert r2["action"] == "polyskill_run"
    assert r2["params"] == {"skill": "shopping-cheapest-under", "item": "wireless mouse", "budget": 1500}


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


def test_webx_multipage_teach_by_demo_and_self_test() -> None:
    srv = ThreadingHTTPServer(("127.0.0.1", 0), _ShopHandler)
    srv_other = ThreadingHTTPServer(("127.0.0.1", 0), _ShopHandler)
    port = srv.server_address[1]
    other_port = srv_other.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    threading.Thread(target=srv_other.serve_forever, daemon=True).start()

    try:
        with tempfile.TemporaryDirectory(prefix="webx_polyskill_m4_mp_") as user_data_dir:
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
                    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=15000)
                    ext_id = sw.url.split("/")[2]
                    sp_page = ctx.new_page()
                    sp_page.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")

                    base_url = f"http://127.0.0.1:{port}/"
                    shop_page = ctx.new_page()
                    shop_page.goto(base_url, wait_until="domcontentloaded")

                    tab_id = sp_page.evaluate(
                        """async ([u]) => {
                          const t = (await chrome.tabs.query({})).find(x => x.url && x.url.startsWith(u));
                          return t ? t.id : null;
                        }""",
                        [base_url],
                    )
                    assert tab_id is not None

                    # 0-event Stop & Compile must return explicit error
                    sp_page.evaluate(
                        """async ([tid]) => await chrome.runtime.sendMessage({ __webx: true, type: 'polyskill:demoStart', payload: { tabId: tid } })""",
                        [tab_id],
                    )
                    empty_res = sp_page.evaluate(
                        """async ([tid]) => await chrome.runtime.sendMessage({ __webx: true, type: 'polyskill:demoStopAndCompile', payload: { tabId: tid } })""",
                        [tab_id],
                    )
                    assert empty_res.get("ok") is False
                    assert "No actions were recorded" in (empty_res.get("error") or "")

                    # Real multi-page recording across full HTTP reloads
                    started = sp_page.evaluate(
                        """async ([tid]) => await chrome.runtime.sendMessage({
                          __webx: true,
                          type: 'polyskill:demoStart',
                          payload: { tabId: tid, narration: 'search headphones sort by price low to high under 5000' }
                        })""",
                        [tab_id],
                    )
                    assert started.get("ok") is True

                    # Step 1: search triggers full HTTP reload
                    shop_page.fill("input[name='q']", "headphones")
                    with shop_page.expect_navigation(wait_until="domcontentloaded"):
                        shop_page.click("button[type='submit']")
                    shop_page.wait_for_timeout(250)

                    # Verify events survived reload in chrome.storage.local
                    stored_after_nav = sp_page.evaluate(
                        """async ([tid]) => {
                          const k = 'polyskill_recording_' + tid;
                          const d = await chrome.storage.local.get(k);
                          return d[k] || null;
                        }""",
                        [tab_id],
                    )
                    assert stored_after_nav and stored_after_nav.get("active") is True
                    assert len(stored_after_nav.get("events") or []) >= 2
                    assert any(e.get("kind") == "navigate" for e in stored_after_nav["events"])

                    # Step 2: sort triggers second reload
                    shop_page.eval_on_selector("#s-result-sort-select", "el => { el.style.display = 'block'; }")
                    with shop_page.expect_navigation(wait_until="domcontentloaded"):
                        shop_page.select_option("#s-result-sort-select", "price-asc-rank")
                    shop_page.wait_for_timeout(250)

                    # Stop & Compile
                    compiled = sp_page.evaluate(
                        """async ([tid]) => await chrome.runtime.sendMessage({
                          __webx: true,
                          type: 'polyskill:demoStopAndCompile',
                          payload: { tabId: tid }
                        })""",
                        [tab_id],
                    )
                    assert compiled.get("ok") is True, f"Compile failed: {compiled}"
                    assert compiled.get("eventsCount", 0) >= 3
                    sk = compiled.get("skill") or {}
                    assert sk.get("blueprint") == "shopping_search_sort_open"
                    assert sk.get("teachBack")

                    # Self-Test & Save across multi-page reloads with fresh parameter
                    self_test = sp_page.evaluate(
                        """async ([tid, skillObj]) => await chrome.runtime.sendMessage({
                          __webx: true,
                          type: 'polyskill:selfTest',
                          payload: { tabId: tid, skill: skillObj, params: { item: 'studio', budget: 5000 } }
                        })""",
                        [tab_id, sk],
                    )
                    assert self_test.get("ok") is True, f"Self-test failed: {json.dumps(self_test)}"
                    assert self_test.get("saved") is True
                    assert self_test.get("signedBundle") is not None

                    skills_list = sp_page.evaluate(
                        """async () => await chrome.runtime.sendMessage({ __webx: true, type: 'polyskill:skillsList', payload: {} })"""
                    )
                    assert any(s.get("id") == sk.get("id") for s in (skills_list.get("skills") or []))

                    # Mismatched origin must fail closed with explicit error
                    other_url = f"http://127.0.0.1:{other_port}/"
                    other_page = ctx.new_page()
                    other_page.goto(other_url, wait_until="domcontentloaded")
                    other_tid = sp_page.evaluate(
                        """async ([u]) => {
                          const t = (await chrome.tabs.query({})).find(x => x.url && x.url.startsWith(u));
                          return t ? t.id : null;
                        }""",
                        [other_url],
                    )
                    bad_test = sp_page.evaluate(
                        """async ([tid, skillObj]) => await chrome.runtime.sendMessage({
                          __webx: true,
                          type: 'polyskill:selfTest',
                          payload: { tabId: tid, skill: skillObj }
                        })""",
                        [other_tid, sk],
                    )
                    assert bad_test.get("ok") is False
                    assert "origin mismatch" in (bad_test.get("error") or "").lower()
                finally:
                    ctx.close()
    finally:
        srv.shutdown()
        srv_other.shutdown()


def test_custom_workflow_teach_by_demo_in_sidepanel() -> None:
    class _CustomHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args) -> None:
            return

        def do_GET(self) -> None:
            u = urlparse(self.path)
            if u.path == "/notes":
                html = """<!doctype html><html><head><title>Notes App</title></head><body>
                  <input type="text" aria-label="Quick Note" placeholder="Write a note" />
                  <button type="button" onclick="document.getElementById('saved-msg').textContent = 'Saved: ' + document.querySelector('input').value">Save Note</button>
                  <div id="saved-msg"></div>
                </body></html>"""
            else:
                html = "<h1>404</h1>"
            b = html.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _CustomHandler)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        with tempfile.TemporaryDirectory(prefix="webx_custom_wf_") as user_data_dir:
            exe = os.getenv("PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH")
            if not exe:
                for cand in ("/usr/bin/brave", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/opt/google/chrome/google-chrome"):
                    if Path(cand).exists():
                        exe = cand
                        break
            assert exe, "No Chromium/Brave executable found"
            with sync_playwright() as pw:
                ctx = pw.chromium.launch_persistent_context(
                    user_data_dir,
                    executable_path=exe,
                    headless=True,
                    args=["--headless=new", f"--disable-extensions-except={EXT_DIR}", f"--load-extension={EXT_DIR}"],
                )
                try:
                    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=10000)
                    ext_id = sw.url.split("/")[2]
                    sp = ctx.new_page()
                    sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
                    sp.locator("#quick-skills-btn").click()

                    app_url = f"http://127.0.0.1:{port}/notes"
                    app_page = ctx.new_page()
                    app_page.goto(app_url, wait_until="domcontentloaded")
                    tid = sp.evaluate(
                        """async ([u]) => (await chrome.tabs.query({})).find(t => t.url && t.url.startsWith(u)).id""",
                        [app_url],
                    )

                    assert sp.evaluate("""async ([t]) => await chrome.runtime.sendMessage({__webx: true, type: 'polyskill:demoStart', payload: {tabId: t}})""", [tid]).get("ok") is True
                    app_page.fill("input", "Hello PolySkill")
                    app_page.click("button")
                    app_page.wait_for_timeout(150)

                    compiled = sp.evaluate("""async ([t]) => await chrome.runtime.sendMessage({__webx: true, type: 'polyskill:demoStopAndCompile', payload: {tabId: t}})""", [tid])
                    assert compiled.get("ok") is True, f"Compile failed: {compiled}"
                    sk = compiled["skill"]
                    assert sk["blueprint"] == "custom_workflow"
                    assert "On 127.0.0.1" in sk["teachBack"]
                    assert "SKILL.md" in (sk.get("bundle") or {})

                    app_page.fill("input", "")
                    app_page.evaluate("document.getElementById('saved-msg').textContent = ''")
                    st = sp.evaluate("""async ([t, s]) => await chrome.runtime.sendMessage({__webx: true, type: 'polyskill:selfTest', payload: {tabId: t, skill: s}})""", [tid, sk])
                    assert st.get("ok") is True, f"Self-test failed: {st}"
                    assert st.get("saved") is True
                    assert st.get("signedBundle") is not None
                    assert app_page.locator("#saved-msg").inner_text() == "Saved: Hello PolySkill"
                finally:
                    ctx.close()
    finally:
        srv.shutdown()


def test_sidepanel_record_demo_ui_multipage_reload_and_save() -> None:
    class _TwoPageHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args) -> None:
            return

        def do_GET(self) -> None:
            u = urlparse(self.path)
            if u.path == "/step1":
                html = """<!doctype html><html><head><title>Step 1</title></head><body>
                  <input type="text" aria-label="Project Name" placeholder="Enter project" />
                  <a href="/step2">Go Step 2</a>
                </body></html>"""
            elif u.path == "/step2":
                html = """<!doctype html><html><head><title>Step 2</title></head><body>
                  <button id="finish-btn" type="button" onclick="document.getElementById('done-msg').textContent = 'Confirmed Step 2'">Confirm Finish</button>
                  <div id="done-msg"></div>
                </body></html>"""
            else:
                html = "<h1>404</h1>"
            b = html.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _TwoPageHandler)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        with tempfile.TemporaryDirectory(prefix="webx_sp_rec_") as user_data_dir:
            exe = os.getenv("PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH")
            if not exe:
                for cand in ("/usr/bin/brave", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/opt/google/chrome/google-chrome"):
                    if Path(cand).exists():
                        exe = cand
                        break
            assert exe, "No Chromium/Brave executable found"
            with sync_playwright() as pw:
                ctx = pw.chromium.launch_persistent_context(
                    user_data_dir,
                    executable_path=exe,
                    headless=True,
                    args=["--headless=new", f"--disable-extensions-except={EXT_DIR}", f"--load-extension={EXT_DIR}"],
                )
                try:
                    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=10000)
                    ext_id = sw.url.split("/")[2]

                    app_page = ctx.new_page()
                    app_page.goto(f"http://127.0.0.1:{port}/step1", wait_until="domcontentloaded")

                    sp = ctx.new_page()
                    sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
                    sp.locator("#quick-skills-btn").click()

                    # Click Record Demo directly in the Sidepanel UI
                    sp.locator("#polyskill-record-btn").click()
                    sp.wait_for_function(
                        "() => (document.getElementById('polyskill-run-status')?.textContent || '').includes('Recording on 127.0.0.1')",
                        timeout=5000,
                    )

                    # User interacts with page 1, navigates across full HTTP reload to page 2, and clicks button
                    app_page.fill("input[aria-label='Project Name']", "PolySkill Demo")
                    with app_page.expect_navigation(wait_until="domcontentloaded"):
                        app_page.click("a[href='/step2']")
                    app_page.wait_for_timeout(200)
                    app_page.click("#finish-btn")
                    app_page.wait_for_timeout(200)

                    # Live counter in Sidepanel must show >= 3 captured actions
                    sp.wait_for_function(
                        """() => {
                          const t = document.getElementById('polyskill-run-status')?.textContent || '';
                          const m = t.match(/\\((\\d+) actions? captured\\)/);
                          return m && Number(m[1]) >= 3;
                        }""",
                        timeout=5000,
                    )

                    # Click Stop & Compile in Sidepanel UI
                    sp.locator("#polyskill-compile-btn").click()
                    sp.wait_for_function(
                        "() => (document.getElementById('polyskill-run-status')?.textContent || '').startsWith('Compiled:')",
                        timeout=5000,
                    )
                    assert sp.locator("#polyskill-selftest-btn").is_disabled() is False

                    # Click Self-Test & Save in Sidepanel UI
                    sp.locator("#polyskill-selftest-btn").click()
                    sp.wait_for_function(
                        "() => { const t = document.getElementById('polyskill-run-status')?.textContent || ''; return t.includes('Self-test passed') || t.includes('Self-test failed'); }",
                        timeout=10000,
                    )
                    st_text = sp.locator("#polyskill-run-status").inner_text()
                    assert "Self-test passed & saved!" in st_text, f"Unexpected self-test status: {st_text}"

                    # Verify saved skill is selected in the Skill Library dropdown
                    selected_val = sp.locator("#polyskill-skill-select").input_value()
                    assert selected_val.startswith("demo-") or selected_val.startswith("custom-"), f"Expected saved demo skill in dropdown, got {selected_val}"
                finally:
                    ctx.close()
    finally:
        srv.shutdown()


def test_polyskill_worker_compile_disconnect_and_restricted_url() -> None:
    srv = ThreadingHTTPServer(("127.0.0.1", 0), _ShopHandler)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()

    try:
        with tempfile.TemporaryDirectory(prefix="webx_polyskill_disc_") as user_data_dir:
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
                    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=15000)
                    ext_id = sw.url.split("/")[2]
                    sp = ctx.new_page()
                    sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")

                    # (b) Restricted URL (about:blank) returns friendly message, never "Receiving end does not exist"
                    blank_page = ctx.new_page()
                    blank_page.goto("about:blank")
                    blank_tid = sp.evaluate(
                        """async () => {
                          const t = (await chrome.tabs.query({})).find(x => x.url === 'about:blank');
                          return t ? t.id : null;
                        }"""
                    )
                    assert blank_tid is not None
                    restricted = sp.evaluate(
                        """async ([tid]) => await chrome.runtime.sendMessage({
                          __webx: true,
                          type: 'polyskill:startRecord',
                          payload: { tabId: tid }
                        })""",
                        [blank_tid],
                    )
                    assert restricted.get("ok") is False
                    assert "Cannot record on browser internal page" in (restricted.get("error") or "")
                    assert "Receiving end does not exist" not in (restricted.get("error") or "")

                    # (a) Record on open http tab, then close tab so content script port is gone before stopAndCompile
                    base_url = f"http://127.0.0.1:{port}/"
                    shop_page = ctx.new_page()
                    shop_page.goto(base_url, wait_until="load")
                    shop_tid = sp.evaluate(
                        """async ([u]) => {
                          const t = (await chrome.tabs.query({})).find(x => x.url && x.url.startsWith(u));
                          return t ? t.id : null;
                        }""",
                        [base_url],
                    )
                    assert shop_tid is not None
                    started = sp.evaluate(
                        """async ([tid]) => await chrome.runtime.sendMessage({
                          __webx: true,
                          type: 'polyskill:startRecord',
                          payload: { tabId: tid, narration: 'search headphones' }
                        })""",
                        [shop_tid],
                    )
                    assert started.get("ok") is True

                    shop_page.fill("input[name='q']", "headphones")
                    shop_page.wait_for_timeout(200)
                    # Close tab so content script port is disconnected before stopAndCompile
                    shop_page.close()

                    compiled = sp.evaluate(
                        """async ([tid]) => await chrome.runtime.sendMessage({
                          __webx: true,
                          type: 'polyskill:stopAndCompile',
                          payload: { tabId: tid }
                        })""",
                        [shop_tid],
                    )
                    assert compiled.get("ok") is True, f"Worker compile failed after tab close: {compiled}"
                    assert compiled.get("eventCount", 0) >= 1
                    assert compiled.get("teachBack")
                    assert compiled.get("compiled") is not None
                finally:
                    ctx.close()
    finally:
        srv.shutdown()


def test_arbitrary_custom_workflow_and_policy_halt() -> None:
    class _ArbitraryHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args) -> None:
            return

        def do_GET(self) -> None:
            u = urlparse(self.path)
            if u.path == "/home":
                html = """<!doctype html><html><head><title>Home</title></head><body>
                  <nav><a href="/bestsellers">Bestsellers</a> <a href="/deals">Deals</a></nav>
                  <button id="checkout-btn" type="button" onclick="window.__checkoutClicked = true">Proceed to Checkout</button>
                </body></html>"""
            elif u.path == "/bestsellers":
                html = """<!doctype html><html><head><title>Bestsellers</title></head><body>
                  <h1>Bestsellers</h1>
                  <input type="text" aria-label="Filter note" placeholder="Filter..." />
                  <a href="/item/headphones">Studio Monitor</a>
                </body></html>"""
            elif u.path == "/item/headphones":
                html = """<!doctype html><html><head><title>Studio Monitor</title></head><body>
                  <h1 id="item-title">Studio Monitor</h1>
                </body></html>"""
            else:
                html = "<h1>404</h1>"
            b = html.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _ArbitraryHandler)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        with tempfile.TemporaryDirectory(prefix="webx_arb_demo_") as user_data_dir:
            exe = os.getenv("PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH")
            if not exe:
                for cand in ("/usr/bin/brave", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/opt/google/chrome/google-chrome"):
                    if Path(cand).exists():
                        exe = cand
                        break
            assert exe, "No Chromium/Brave executable found"
            with sync_playwright() as pw:
                ctx = pw.chromium.launch_persistent_context(
                    user_data_dir,
                    executable_path=exe,
                    headless=True,
                    args=["--headless=new", f"--disable-extensions-except={EXT_DIR}", f"--load-extension={EXT_DIR}"],
                )
                try:
                    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=10000)
                    ext_id = sw.url.split("/")[2]

                    app_page = ctx.new_page()
                    app_page.goto(f"http://127.0.0.1:{port}/home", wait_until="domcontentloaded")

                    sp = ctx.new_page()
                    sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
                    sp.locator("#quick-skills-btn").click()

                    # 1. Record arbitrary 3-step workflow: Click Bestsellers -> Type -> Click Studio Monitor
                    sp.locator("#polyskill-record-btn").click()
                    sp.wait_for_function(
                        "() => (document.getElementById('polyskill-run-status')?.textContent || '').includes('Recording on 127.0.0.1')",
                        timeout=5000,
                    )
                    with app_page.expect_navigation(wait_until="domcontentloaded"):
                        app_page.click("a[href='/bestsellers']")
                    app_page.wait_for_timeout(200)
                    app_page.fill("input[aria-label='Filter note']", "wireless")
                    with app_page.expect_navigation(wait_until="domcontentloaded"):
                        app_page.click("a[href='/item/headphones']")
                    app_page.wait_for_timeout(200)

                    sp.locator("#polyskill-compile-btn").click()
                    sp.wait_for_function(
                        "() => (document.getElementById('polyskill-run-status')?.textContent || '').startsWith('Compiled:')",
                        timeout=5000,
                    )
                    status_text = sp.locator("#polyskill-run-status").inner_text()
                    assert '1. Click "Bestsellers"' in status_text
                    assert '2. Type "wireless"' in status_text
                    assert '3. Click "Studio Monitor"' in status_text

                    draft = sp.evaluate("async () => (await chrome.storage.local.get('webx_polyskill_draft_v1')).webx_polyskill_draft_v1")
                    assert draft["blueprint"] == "custom_workflow"
                    assert [s["op"] for s in draft["steps"]] == ["custom_click", "custom_type", "custom_click"]
                    assert draft["params"].get("input_1") == "wireless"

                    # 2. Self-Test & Save replays from startUrl (/home) across reloads
                    sp.locator("#polyskill-selftest-btn").click()
                    sp.wait_for_function(
                        "() => { const t = document.getElementById('polyskill-run-status')?.textContent || ''; return t.includes('Self-test passed') || t.includes('Self-test failed'); }",
                        timeout=12000,
                    )
                    assert "Self-test passed & saved!" in sp.locator("#polyskill-run-status").inner_text()
                    assert app_page.url.endswith("/item/headphones")
                    assert sp.locator("#polyskill-skill-select").input_value().startswith("custom-")
                    assert sp.locator("#polyskill-dynamic-inputs input[data-ps-param='input_1']").input_value() == "wireless"

                    # 3. Recorded Checkout click must still halt cleanly via PolicyGate
                    app_page.goto(f"http://127.0.0.1:{port}/home", wait_until="domcontentloaded")
                    sp.locator("#polyskill-record-btn").click()
                    sp.wait_for_function(
                        "() => (document.getElementById('polyskill-run-status')?.textContent || '').includes('Recording on 127.0.0.1')",
                        timeout=5000,
                    )
                    app_page.click("#checkout-btn")
                    app_page.wait_for_timeout(150)
                    sp.locator("#polyskill-compile-btn").click()
                    sp.wait_for_function(
                        "() => (document.getElementById('polyskill-run-status')?.textContent || '').startsWith('Compiled:')",
                        timeout=5000,
                    )
                    app_page.evaluate("window.__checkoutClicked = false")
                    checkout_draft = sp.evaluate("async () => (await chrome.storage.local.get('webx_polyskill_draft_v1')).webx_polyskill_draft_v1")
                    tid = sp.evaluate("async ([u]) => (await chrome.tabs.query({})).find(t => t.url && t.url.startsWith(u)).id", [f"http://127.0.0.1:{port}/home"])
                    halt_res = sp.evaluate(
                        "async ([t, sk]) => await chrome.runtime.sendMessage({ __webx: true, type: 'polyskill:selfTest', payload: { tabId: t, skill: sk } })",
                        [tid, checkout_draft],
                    )
                    assert halt_res.get("ok") is False
                    assert halt_res.get("haltedByPolicy") is True
                    assert app_page.evaluate("window.__checkoutClicked") is False
                finally:
                    ctx.close()
    finally:
        srv.shutdown()


def test_custom_amazon_search_submit_allowed_and_consequential_blocked() -> None:
    class _AmzSearchHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args) -> None:
            return

        def do_GET(self) -> None:
            u = urlparse(self.path)
            if u.path == "/s":
                html = """<!doctype html><html><head><title>Amazon.in : HEADPHONES</title></head><body>
                  <div class="s-result-item"><h2>Basic Wired Headphones</h2><span class="a-price-whole">349</span></div>
                </body></html>"""
            else:
                html = """<!doctype html><html><head><title>Online Shopping site in India</title></head><body>
                  <form role="search" action="/s" method="get">
                    <input id="twotabsearchtextbox" name="k" type="text" aria-label="Search Amazon.in" placeholder="Search Amazon.in" />
                    <input id="nav-search-submit-button" type="submit" value="Go" />
                  </form>
                </body></html>"""
            b = html.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _AmzSearchHandler)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        with tempfile.TemporaryDirectory(prefix="webx_amz_search_") as user_data_dir:
            exe = os.getenv("PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH")
            if not exe:
                for cand in ("/usr/bin/brave", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/opt/google/chrome/google-chrome"):
                    if Path(cand).exists():
                        exe = cand
                        break
            assert exe, "No Chromium/Brave executable found"
            with sync_playwright() as pw:
                ctx = pw.chromium.launch_persistent_context(
                    user_data_dir,
                    executable_path=exe,
                    headless=True,
                    args=["--headless=new", f"--disable-extensions-except={EXT_DIR}", f"--load-extension={EXT_DIR}"],
                )
                try:
                    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=10000)
                    ext_id = sw.url.split("/")[2]

                    app_page = ctx.new_page()
                    app_page.goto(f"http://127.0.0.1:{port}/", wait_until="domcontentloaded")

                    sp = ctx.new_page()
                    sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
                    sp.locator("#quick-skills-btn").click()

                    sp.locator("#polyskill-record-btn").click()
                    sp.wait_for_function(
                        "() => (document.getElementById('polyskill-run-status')?.textContent || '').includes('Recording on 127.0.0.1')",
                        timeout=5000,
                    )
                    app_page.fill("#twotabsearchtextbox", "HEADPHONES")
                    with app_page.expect_navigation(wait_until="domcontentloaded"):
                        app_page.click("#nav-search-submit-button")
                    app_page.wait_for_timeout(150)

                    sp.locator("#polyskill-compile-btn").click()
                    sp.wait_for_function(
                        "() => (document.getElementById('polyskill-run-status')?.textContent || '').startsWith('Compiled:')",
                        timeout=5000,
                    )
                    sp.locator("#polyskill-selftest-btn").click()
                    sp.wait_for_function(
                        "() => { const t = document.getElementById('polyskill-run-status')?.textContent || ''; return t.includes('Self-test passed') || t.includes('Self-test failed'); }",
                        timeout=12000,
                    )
                    st_text = sp.locator("#polyskill-run-status").inner_text()
                    assert "Self-test passed & saved!" in st_text, f"Expected nav-search-submit-button to be allowed, got: {st_text}"
                    assert "/s?" in app_page.url and "k=HEADPHONES" in app_page.url
                finally:
                    ctx.close()
    finally:
        srv.shutdown()


def test_amazon_noise_filtering_and_bestsellers_visible_link() -> None:
    class _AmzNoiseHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args) -> None:
            return

        def do_GET(self) -> None:
            u = urlparse(self.path)
            if u.path == "/s":
                html = """<!doctype html><html><head><title>Amazon.in : headphones</title></head><body>
                  <div id="hmenu-drawer" aria-hidden="true" style="position:fixed;left:-9999px;top:0;width:200px;height:200px;">
                    <a href="/wrong-drawer-bestsellers">Best Sellers</a>
                  </div>
                  <nav style="padding:12px;"><a id="top-bestsellers" href="/gp/bestsellers">Best Sellers</a></nav>
                  <div class="s-result-item"><h2>Basic Wired Headphones</h2><span class="a-price-whole">349</span></div>
                </body></html>"""
            elif u.path == "/gp/bestsellers":
                html = """<!doctype html><html><head><title>Amazon.in Bestsellers</title></head><body>
                  <h1>Amazon Bestsellers</h1>
                </body></html>"""
            else:
                html = """<!doctype html><html><head><title>Amazon.in</title></head><body>
                  <form role="search" action="/s" method="get" onsubmit="
                    var c = document.getElementById('crid'); c.value='293GKICTRJU9T'; c.dispatchEvent(new Event('input', {bubbles:true}));
                    var s = document.getElementById('sprefix'); s.value='headphones,aps,321'; s.dispatchEvent(new Event('input', {bubbles:true}));
                  ">
                    <select aria-label="Search in"><option>All Categories</option><option>Alexa Skills</option><option>Electronics</option></select>
                    <input id="twotabsearchtextbox" name="k" type="text" aria-label="Search Amazon.in" placeholder="Search Amazon.in" />
                    <input id="crid" name="crid" type="hidden" value="" />
                    <input id="sprefix" name="sprefix" type="hidden" value="" />
                    <button id="nav-search-submit-button" type="submit" aria-label="Go">Go</button>
                  </form>
                </body></html>"""
            b = html.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _AmzNoiseHandler)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        with tempfile.TemporaryDirectory(prefix="webx_amz_noise_") as user_data_dir:
            exe = os.getenv("PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH")
            if not exe:
                for cand in ("/usr/bin/brave", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/opt/google/chrome/google-chrome"):
                    if Path(cand).exists():
                        exe = cand
                        break
            assert exe, "No Chromium/Brave executable found"
            with sync_playwright() as pw:
                ctx = pw.chromium.launch_persistent_context(
                    user_data_dir,
                    executable_path=exe,
                    headless=True,
                    args=["--headless=new", f"--disable-extensions-except={EXT_DIR}", f"--load-extension={EXT_DIR}"],
                )
                try:
                    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=10000)
                    ext_id = sw.url.split("/")[2]

                    app_page = ctx.new_page()
                    app_page.goto(f"http://127.0.0.1:{port}/", wait_until="domcontentloaded")

                    sp = ctx.new_page()
                    sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
                    sp.locator("#quick-skills-btn").click()

                    sp.locator("#polyskill-record-btn").click()
                    sp.wait_for_function(
                        "() => (document.getElementById('polyskill-run-status')?.textContent || '').includes('Recording on 127.0.0.1')",
                        timeout=5000,
                    )
                    app_page.fill("#twotabsearchtextbox", "headphones")
                    with app_page.expect_navigation(wait_until="domcontentloaded"):
                        app_page.click("#nav-search-submit-button")
                    app_page.wait_for_timeout(150)
                    with app_page.expect_navigation(wait_until="domcontentloaded"):
                        app_page.click("#top-bestsellers")
                    app_page.wait_for_timeout(150)

                    sp.locator("#polyskill-compile-btn").click()
                    sp.wait_for_function(
                        "() => (document.getElementById('polyskill-run-status')?.textContent || '').startsWith('Compiled:')",
                        timeout=5000,
                    )
                    draft = sp.evaluate("async () => (await chrome.storage.local.get('webx_polyskill_draft_v1')).webx_polyskill_draft_v1")
                    assert [s["op"] for s in draft["steps"]] == ["custom_type", "custom_click", "custom_click"], f"Unexpected steps: {draft['steps']}"
                    assert "crid" not in json.dumps(draft) and "sprefix" not in json.dumps(draft) and "Alexa Skills" not in json.dumps(draft)

                    sp.locator("#polyskill-selftest-btn").click()
                    sp.wait_for_function(
                        "() => { const t = document.getElementById('polyskill-run-status')?.textContent || ''; return t.includes('Self-test passed') || t.includes('Self-test failed'); }",
                        timeout=12000,
                    )
                    st_text = sp.locator("#polyskill-run-status").inner_text()
                    assert "Self-test passed & saved!" in st_text, f"Unexpected self-test status: {st_text}"
                    assert app_page.url.endswith("/gp/bestsellers"), f"Expected /gp/bestsellers, got {app_page.url}"
                    assert sp.locator("#polyskill-skill-select").input_value().startswith("custom-")
                finally:
                    ctx.close()
    finally:
        srv.shutdown()


if __name__ == "__main__":
    test_voice_router_polyskill_triggers()
    test_webx_extension_polyskill_end_to_end()
    test_webx_multipage_teach_by_demo_and_self_test()
    test_custom_workflow_teach_by_demo_in_sidepanel()
    test_sidepanel_record_demo_ui_multipage_reload_and_save()
    test_polyskill_worker_compile_disconnect_and_restricted_url()
    test_arbitrary_custom_workflow_and_policy_halt()
    test_custom_amazon_search_submit_allowed_and_consequential_blocked()
    test_amazon_noise_filtering_and_bestsellers_visible_link()
    print("PASS: webx-extension PolySkill integration (UI + cold->warm + Ed25519 + PolicyGate + Voice)")
