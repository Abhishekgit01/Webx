"""Brave E2E verification for Step 5: Cursor Explain, Smart Page Brief & Bridge Guard."""

from __future__ import annotations

import json
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from webx.browser import find_browser
from webx.config import load_settings

EXT_DIR = ROOT / "webx-extension"
OUT_JSON = ROOT / "benchmarks" / "cursor_explain_verify.json"


FIXTURES = {
    "/explain.html": """<!doctype html>
<html>
<head><meta charset="utf-8"><title>Checkout Review</title></head>
<body style="padding:40px;font-family:system-ui,sans-serif;">
  <h1>Review Your Order</h1>
  <p>Please review the link, payment button, and terms below before continuing.</p>
  <p style="margin-bottom:130px;"><a id="spoof-link" href="https://evil.example/login?utm_source=newsletter&fbclid=abc123">Sign in to mybank.com</a></p>
  <p style="margin-bottom:130px;"><button id="pay-btn" type="button">Place Order &amp; Pay</button></p>
  <p id="clause-p">By clicking continue you agree to auto-renew billing and mandatory arbitration waiving court claims.</p>
</body>
</html>""",
    "/form_traps.html": """<!doctype html>
<html>
<head><meta charset="utf-8"><title>Checkout &amp; Register</title></head>
<body style="padding:24px;font-family:system-ui,sans-serif;">
  <h1>Complete your registration</h1>
  <p>Enter your contact details below to finish your order.</p>
  <form id="demo-form">
    <input name="full_name" type="text" placeholder="Full name">
    <input name="email" type="email" placeholder="Email">
    <input name="phone" type="tel" placeholder="Phone">
    <input name="city" type="text" placeholder="City">
    <label><input type="checkbox" checked> Auto-renew my subscription monthly</label>
    <button type="submit">Submit</button>
  </form>
</body>
</html>""",
    "/search_list.html": """<!doctype html>
<html>
<head><meta charset="utf-8"><title>Results for washing machine 7kg</title></head>
<body style="padding:24px;font-family:system-ui,sans-serif;">
  <h1>Results for washing machine 7kg</h1>
  <p>Compare top front-load washers with verified ratings and delivery details.</p>
  <div class="product-card"><h2>Washer A 7kg</h2><span class="price">$399</span></div>
  <div class="product-card"><h2>Washer B 7kg</h2><span class="price">$429</span></div>
  <div class="product-card"><h2>Washer C 7kg</h2><span class="price">$459</span></div>
  <div class="product-card"><h2>Washer D 7kg</h2><span class="price">$499</span></div>
</body>
</html>""",
}


class _Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?")[0]
        html = FIXTURES.get(path, "<html><body>Not found</body></html>").encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(html)))
        self.end_headers()
        self.wfile.write(html)

    def log_message(self, format, *args):
        return


def main() -> int:
    server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    port = server.server_address[1]
    base = f"http://127.0.0.1:{port}"
    threading.Thread(target=server.serve_forever, daemon=True).start()

    results: dict = {}
    try:
        with tempfile.TemporaryDirectory() as user_data:
            with sync_playwright() as p:
                brave_path = "/usr/bin/brave" if Path("/usr/bin/brave").exists() else str(find_browser(load_settings()))
                ctx = p.chromium.launch_persistent_context(
                    user_data,
                    executable_path=brave_path,
                    headless=True,
                    args=[
                        "--headless=new",
                        "--no-sandbox",
                        f"--disable-extensions-except={EXT_DIR}",
                        f"--load-extension={EXT_DIR}",
                    ],
                )
                sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=10000)
                ext_id = sw.url.split("/")[2]

                # --- Test 1: Cursor Explain (Link, Button, Clause X-Ray) ---
                explain_page = ctx.new_page()
                explain_page.goto(f"{base}/explain.html", wait_until="domcontentloaded")
                explain_page.wait_for_timeout(400)
                body_count_before = explain_page.evaluate("() => document.body.children.length")

                sp = ctx.new_page()
                sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
                sp.wait_for_timeout(500)

                explain_page.bring_to_front()
                sp.bring_to_front()
                sp.click("#explain-mode-toggle")
                sp.wait_for_timeout(300)
                assert "ON" in sp.inner_text("#explain-mode-toggle")

                explain_page.bring_to_front()
                # 1a. Hover spoofed tracked link
                box = explain_page.locator("#spoof-link").bounding_box()
                explain_page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
                explain_page.wait_for_timeout(450)
                link_tip = explain_page.evaluate("() => window.__webxOverlay ? window.__webxOverlay.getExplainTooltip() : null")
                if link_tip is None:
                    explain_page.locator("#spoof-link").dispatch_event("mouseover")
                    explain_page.wait_for_timeout(300)
                    link_tip2 = explain_page.evaluate("() => window.__webxOverlay ? window.__webxOverlay.getExplainTooltip() : null")
                    dbg = explain_page.evaluate("() => ({ mounted: window.__webxOverlay?.isMounted(), hidden: window.__webxOverlay?.isHidden(), ann: window.__webxOverlay?.getLastAnnouncement() })")
                    raise AssertionError(f"Expected explain tooltip on #spoof-link; dbg={dbg} after_dispatch={link_tip2}")
                assert link_tip["hasCleanLinkButton"] is True, f"Expected Copy clean link button: {link_tip}"
                assert any("mismatch" in b.lower() for b in link_tip["badges"]), f"Expected mismatch badge: {link_tip}"
                assert len(link_tip["line1"]) + len(link_tip["line2"]) <= 160
                assert 0 <= link_tip["left"] and link_tip["right"] <= link_tip["viewportWidth"]
                assert 0 <= link_tip["top"] and link_tip["bottom"] <= link_tip["viewportHeight"]

                # 1b. Hover irreversible button
                explain_page.hover("#pay-btn")
                explain_page.wait_for_timeout(450)
                btn_tip = explain_page.evaluate("() => window.__webxOverlay ? window.__webxOverlay.getExplainTooltip() : null")
                assert btn_tip is not None, "Expected explain tooltip on #pay-btn"
                assert any("irreversible" in b.lower() for b in btn_tip["badges"]), f"Expected irreversible badge: {btn_tip}"
                assert len(btn_tip["line1"]) + len(btn_tip["line2"]) <= 160

                # 1c. Hover dense clause & click Speak
                explain_page.hover("#clause-p")
                explain_page.wait_for_timeout(450)
                clause_tip = explain_page.evaluate("() => window.__webxOverlay ? window.__webxOverlay.getExplainTooltip() : null")
                assert clause_tip is not None, "Expected explain tooltip on #clause-p"
                assert any("caution" in b.lower() for b in clause_tip["badges"]), f"Expected caution badge: {clause_tip}"
                assert clause_tip["hasSpeakButton"] is True

                spoke = explain_page.evaluate("() => window.__webxOverlay ? window.__webxOverlay.clickExplainSpeak() : false")
                assert spoke is True
                explain_page.wait_for_timeout(350)

                # Esc dismisses cleanly with 0 host DOM mutation
                explain_page.keyboard.press("Escape")
                explain_page.wait_for_timeout(200)
                after_esc = explain_page.evaluate("() => window.__webxOverlay ? window.__webxOverlay.getExplainTooltip() : null")
                assert after_esc is None, f"Expected tooltip dismissed on Esc, got {after_esc}"
                body_count_after = explain_page.evaluate("() => document.body.children.length")
                assert body_count_before == body_count_after, "Host DOM was mutated!"

                sp.bring_to_front()
                receipt_res = sp.evaluate(
                    "() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'loop:exportReceipt', payload:{}}, r))"
                )
                actions = [e["action"] for e in ((receipt_res or {}).get("receipt") or {}).get("events", [])]
                assert "tts_speak" in actions, f"Expected tts_speak in receipt, got {actions}"

                results["cursor_explain"] = {
                    "passed": True,
                    "link_badges": link_tip["badges"],
                    "link_has_clean_url": link_tip["hasCleanLinkButton"],
                    "button_badges": btn_tip["badges"],
                    "clause_badges": clause_tip["badges"],
                    "dismissed_on_esc": True,
                    "dom_untouched": True,
                    "tts_logged": True,
                }
                explain_page.close()

                # --- Test 2: Smart Page Brief ---
                form_page = ctx.new_page()
                form_page.goto(f"{base}/form_traps.html", wait_until="domcontentloaded")
                form_page.wait_for_timeout(350)
                sp.bring_to_front()
                sp.click("#refresh-brief-btn")
                sp.wait_for_timeout(450)

                form_type = sp.inner_text("#page-brief-type")
                form_lines = sp.locator("#page-brief-lines li").count()
                form_pills = sp.evaluate(
                    "() => Array.from(document.querySelectorAll('#page-brief-pills button')).map(b => b.dataset.pillId)"
                )
                assert 1 <= form_lines <= 3, f"Expected 1-3 brief lines, got {form_lines}"
                assert "autofill_form" in form_pills, f"Missing autofill_form pill: {form_pills}"
                assert "disarm_traps" in form_pills, f"Missing disarm_traps pill: {form_pills}"
                assert "toggle_explain" in form_pills, f"Missing toggle_explain pill: {form_pills}"

                # Clicking disarm_traps pill executes trap disarm on form_page
                sp.click("#page-brief-pills button[data-pill-id='disarm_traps']")
                sp.wait_for_timeout(400)
                checkbox_checked = form_page.evaluate("() => document.querySelector('input[type=\"checkbox\"]').checked")
                assert checkbox_checked is False, "Expected clicking disarm_traps brief pill to uncheck pre-ticked box"
                form_page.close()

                search_page = ctx.new_page()
                search_page.goto(f"{base}/search_list.html?k=washing+machine+7kg", wait_until="domcontentloaded")
                search_page.wait_for_timeout(350)
                sp.bring_to_front()
                sp.click("#refresh-brief-btn")
                sp.wait_for_timeout(450)
                search_type = sp.inner_text("#page-brief-type")
                search_pills = sp.evaluate(
                    "() => Array.from(document.querySelectorAll('#page-brief-pills button')).map(b => b.dataset.pillId)"
                )
                assert search_type == "Product Search", f"Expected Product Search, got {search_type}"
                assert "compare_search" in search_pills, f"Missing compare_search pill: {search_pills}"
                search_page.close()

                results["smart_page_brief"] = {
                    "passed": True,
                    "form_page_type": form_type,
                    "form_brief_lines": form_lines,
                    "form_pills": form_pills,
                    "disarm_pill_executed": True,
                    "search_page_type": search_type,
                    "search_pills": search_pills,
                }

                # --- Test 3: Security Bridge Guard ---
                local_page = ctx.new_page()
                local_page.goto(f"{base}/explain.html", wait_until="domcontentloaded")
                local_has_bridge = local_page.evaluate("() => typeof window.__webxOverlay !== 'undefined'")
                assert local_has_bridge is True
                local_page.close()

                ext_page = ctx.new_page()
                ext_page.route(
                    "https://example.com/**",
                    lambda route: route.fulfill(
                        status=200,
                        content_type="text/html",
                        body="<html><body><h1>Example Domain</h1></body></html>",
                    ),
                )
                ext_page.goto("https://example.com/", wait_until="domcontentloaded")
                ext_page.wait_for_timeout(300)
                ext_has_bridge = ext_page.evaluate("() => typeof window.__webxOverlay !== 'undefined'")
                ext_gpc = ext_page.evaluate("() => navigator.globalPrivacyControl")
                assert ext_has_bridge is False, "Expected window.__webxOverlay to be undefined on non-localhost origin"
                assert ext_gpc is True, "Expected navigator.globalPrivacyControl === true on external origin"
                ext_page.close()

                results["security_bridge_guard"] = {
                    "passed": True,
                    "localhost_has_bridge": local_has_bridge,
                    "external_has_bridge": ext_has_bridge,
                    "external_gpc": ext_gpc,
                }

                ctx.close()
    finally:
        server.shutdown()

    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    OUT_JSON.write_text(json.dumps(results, indent=2), encoding="utf-8")
    print(json.dumps(results, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
