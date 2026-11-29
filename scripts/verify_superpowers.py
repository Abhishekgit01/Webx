#!/usr/bin/env python3
"""End-to-end Playwright + Brave verification for Step 4 Everyday Superpowers:
1. Task Mode: cross-tab Q&A ("What is the cancellation fee and deadline?"), evidence highlight, Focus Mode, Woof TTS receipt.
2. Smart Form Autopilot: 8 messy fields filled from device-only vault, password/cc untouched, Policy Gate pause before Submit, Ed25519 receipt + verify.html, approve & submit.
3. Trap & Cookie/GPC Shield: navigator.globalPrivacyControl === true, scan traps (>=3 badges), disarm cookie banner & pre-ticked checkboxes, auto-renewal badge kept, signed receipt.
"""

from __future__ import annotations

import http.server
import json
import socketserver
import sys
import tempfile
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from webx.browser import find_browser
from webx.config import load_settings
from webx.receipt import verify_receipt

EXT_DIR = ROOT / "webx-extension"
VERIFY_HTML = ROOT / "verify.html"


def _start_fixture_server():
    class _Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/policy.html":
                html = """<!doctype html><html><head><title>Booking Cancellation Policy</title></head><body>
                <nav><a href="/">Home</a> <a href="/faq.html">FAQ</a></nav>
                <aside><p>Promoted Ads: Save 50% on luggage today.</p></aside>
                <main>
                  <h1>Cancellation Policy</h1>
                  <p id="target-policy">Cancellations within 14 days incur a $25 cancellation fee. Full refunds apply before the deadline.</p>
                  <p>Customer support is available Monday through Friday from 9am to 5pm.</p>
                </main>
                </body></html>"""
            elif self.path == "/faq.html":
                html = """<!doctype html><html><head><title>Shipping FAQ</title></head><body>
                <main>
                  <h1>Shipping FAQ</h1>
                  <p>Standard shipping takes 3 to 5 business days for domestic orders.</p>
                  <p>International tracking updates every 24 hours.</p>
                </main>
                </body></html>"""
            elif self.path == "/apply.html":
                html = """<!doctype html><html><head><title>Internship Application</title></head><body>
                <main>
                  <h1>Apply Now</h1>
                  <form id="apply-form" onsubmit="event.preventDefault(); window.__submitted = true; document.getElementById('confirmation').hidden = false;">
                    <div><span>Applicant Name</span><input name="f1" placeholder="Applicant Name" /></div>
                    <div><span>Mobile No.</span><input name="f2" placeholder="Mobile No." /></div>
                    <div><span>Pin Code</span><input name="f3" placeholder="Pin Code" /></div>
                    <div><span>Institution/Company</span><input name="f4" placeholder="Institution/Company" /></div>
                    <div><span>Email</span><input type="email" name="f5" placeholder="Email" /></div>
                    <div><span>City</span><input name="f6" placeholder="City" /></div>
                    <div><span>GitHub Profile</span><input type="url" name="f7" placeholder="GitHub Profile" /></div>
                    <div><span>Bio / Notes</span><textarea name="f8" placeholder="Bio / Notes"></textarea></div>
                    <div><span>Password</span><input id="pw" type="password" autocomplete="current-password" name="pw" /></div>
                    <div><span>Card Number</span><input id="cc" type="text" autocomplete="cc-number" name="cardnumber" /></div>
                    <button id="submit-btn" type="submit">Submit Application</button>
                  </form>
                  <div id="confirmation" hidden>Submitted!</div>
                </main>
                </body></html>"""
            elif self.path == "/checkout_traps.html":
                html = """<!doctype html><html><head><title>Checkout</title></head><body>
                <div id="cookie-banner" role="dialog" style="padding:12px;border:1px solid #ccc;">
                  <p>We use cookies for analytics and ads.</p>
                  <button id="reject-cookies" type="button" onclick="document.getElementById('cookie-banner').style.display='none';">Reject all</button>
                </div>
                <main>
                  <h1>Complete Your Order</h1>
                  <form>
                    <label><input id="optin-news" type="checkbox" checked /> Subscribe to promotional newsletter</label><br/>
                    <label><input id="optin-warranty" type="checkbox" checked /> Add $19 device protection plan</label><br/>
                    <p id="renew-clause">Subscription auto-renews at $29/month and you will be automatically billed unless cancelled.</p>
                    <button type="button">No thanks, I hate saving money</button>
                  </form>
                </main>
                </body></html>"""
            else:
                html = "<html><body><h1>404</h1></body></html>"
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(html.encode("utf-8"))

        def log_message(self, *args):
            pass

    srv = socketserver.TCPServer(("127.0.0.1", 0), _Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def main() -> int:
    srv = _start_fixture_server()
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    exe = find_browser(load_settings())
    results: dict[str, object] = {}

    try:
        with tempfile.TemporaryDirectory() as user_data_dir:
            with sync_playwright() as p:
                brave_path = "/usr/bin/brave" if Path("/usr/bin/brave").exists() else exe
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

                # --- Scenario 1: Task Mode ---
                policy_page = ctx.new_page()
                policy_page.goto(f"{base}/policy.html", wait_until="domcontentloaded")
                faq_page = ctx.new_page()
                faq_page.goto(f"{base}/faq.html", wait_until="domcontentloaded")

                sp = ctx.new_page()
                sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
                sp.wait_for_timeout(400)

                sp.fill("#task-question-input", "What is the cancellation fee and deadline?")
                sp.click("#task-ask-btn")
                sp.wait_for_selector("#task-answers-list:not([hidden])", timeout=10000)
                sp.wait_for_timeout(400)

                answers_text = sp.inner_text("#task-answers-list")

                assert "$25 cancellation fee" in answers_text, f"Missing quote in answers: {answers_text}"

                sp.wait_for_timeout(500)
                policy_debug = policy_page.evaluate("""() => ({
                  hasOverlay: Boolean(window.__webxOverlay),
                  isMounted: window.__webxOverlay ? window.__webxOverlay.isMounted() : false,
                  evidenceBoxes: window.__webxOverlay ? window.__webxOverlay.getEvidenceBoxes() : [],
                  bodyChildren: document.body.children.length,
                })""")


                ev_boxes = policy_page.evaluate("() => window.__webxOverlay ? window.__webxOverlay.getEvidenceBoxes() : []")
                assert len(ev_boxes) >= 1, f"Expected >=1 evidence box on policy.html, got {ev_boxes}"

                policy_page.bring_to_front()
                sp.bring_to_front()
                sp.click("#focus-mode-toggle")
                sp.wait_for_timeout(300)
                focus_active = policy_page.evaluate("() => window.__webxOverlay ? window.__webxOverlay.isFocusModeActive() : false")
                assert focus_active is True, "Expected Focus Mode to be active on policy.html"

                task_receipt_res = sp.evaluate(
                    "() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'loop:exportReceipt', payload:{}}, r))"
                )
                task_receipt = (task_receipt_res or {}).get("receipt")
                assert task_receipt is not None
                task_actions = [e["action"] for e in task_receipt.get("events", [])]
                assert "task_mode_answer" in task_actions or "tts_speak" in task_actions
                results["task_mode"] = {
                    "passed": True,
                    "evidence_boxes": len(ev_boxes),
                    "focus_mode_active": focus_active,
                    "receipt_actions": task_actions,
                }

                # Close policy/faq so next tab is unambiguously active HTTP tab
                policy_page.close()
                faq_page.close()

                # --- Scenario 2: Smart Form Autopilot ---
                apply_page = ctx.new_page()
                apply_page.goto(f"{base}/apply.html", wait_until="domcontentloaded")
                apply_page.wait_for_timeout(300)

                sp.bring_to_front()
                if sp.locator("#tab-vault").is_visible():
                    sp.click("#tab-vault")
                sp.evaluate("() => { const d = document.getElementById('profile-vault-details'); if (d) d.open = true; }")
                sp.wait_for_timeout(200)
                sp.click("#load-demo-profile-btn")
                sp.wait_for_timeout(200)
                sp.click("#fill-form-autopilot-btn")
                sp.wait_for_selector("#approval-sheet:not([hidden])", timeout=10000)
                sp.wait_for_timeout(300)

                mapping_text = sp.inner_text("#autopilot-mapping")
                assert "✓" in mapping_text, f"Expected verified checkmarks in mapping: {mapping_text}"
                approval_text = sp.inner_text("#approval-sheet")
                assert "Submit" in approval_text or "approval" in approval_text.lower()

                form_state = apply_page.evaluate("""() => ({
                  f1: document.querySelector('input[name="f1"]').value,
                  f2: document.querySelector('input[name="f2"]').value,
                  f3: document.querySelector('input[name="f3"]').value,
                  f4: document.querySelector('input[name="f4"]').value,
                  f5: document.querySelector('input[name="f5"]').value,
                  f6: document.querySelector('input[name="f6"]').value,
                  f7: document.querySelector('input[name="f7"]').value,
                  f8: document.querySelector('textarea[name="f8"]').value,
                  pw: document.querySelector('#pw').value,
                  cc: document.querySelector('#cc').value,
                  submitted: Boolean(window.__submitted),
                })""")
                for k in ("f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8"):
                    assert form_state[k], f"Field {k} was not filled: {form_state}"
                assert form_state["pw"] == "", f"Password field must stay empty! {form_state}"
                assert form_state["cc"] == "", f"Card field must stay empty! {form_state}"
                assert form_state["submitted"] is False, "Form must pause before Submit!"

                auto_receipt_res = sp.evaluate(
                    "() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'loop:exportReceipt', payload:{}}, r))"
                )
                auto_receipt = (auto_receipt_res or {}).get("receipt")
                vr = verify_receipt(auto_receipt)
                assert vr.valid is True, f"Autopilot receipt invalid: {vr.reason}"
                ff_events = [e for e in auto_receipt["events"] if e["action"] == "form_fill_autopilot"]
                assert ff_events and len(ff_events[0]["details"]["filled_fields"]) == 8
                assert ff_events[0]["details"]["target_origin"] == base

                # Verify inside verify.html
                vpage = ctx.new_page()
                vpage.goto(VERIFY_HTML.as_uri(), wait_until="domcontentloaded")
                vpage.fill("#receipt-json", json.dumps(auto_receipt, indent=2))
                vpage.click("#verify-btn")
                vpage.wait_for_selector("#result:not([hidden])", timeout=5000)
                v_status = vpage.inner_text("#result")
                assert "signature valid" in v_status, f"verify.html failed: {v_status}"
                vpage.close()

                # Now approve submit
                sp.click("#approval-approve")
                sp.wait_for_timeout(400)
                submitted_after = apply_page.evaluate("() => Boolean(window.__submitted)")
                assert submitted_after is True, "Form should submit after approval"
                results["form_autopilot"] = {
                    "passed": True,
                    "filled_count": len(ff_events[0]["details"]["filled_fields"]),
                    "sensitive_untouched": True,
                    "paused_before_submit": True,
                    "submitted_after_approve": submitted_after,
                    "receipt_valid": vr.valid,
                }
                apply_page.close()

                # --- Scenario 3: Trap & Cookie/GPC Shield ---
                trap_page = ctx.new_page()
                trap_page.goto(f"{base}/checkout_traps.html", wait_until="domcontentloaded")
                trap_page.wait_for_timeout(300)

                gpc_val = trap_page.evaluate("() => navigator.globalPrivacyControl")
                assert gpc_val is True, f"Expected navigator.globalPrivacyControl === true, got {gpc_val}"

                sp.bring_to_front()
                if sp.locator("#tab-live").is_visible():
                    sp.click("#tab-live")
                sp.click("#scan-traps-btn")
                sp.wait_for_selector("#trap-list:not([hidden])", timeout=10000)
                sp.wait_for_timeout(300)

                trap_list_text = sp.inner_text("#trap-list")
                assert "Pre-ticked" in trap_list_text or "Auto-renewal" in trap_list_text, trap_list_text
                trap_badges_before = trap_page.evaluate("() => window.__webxOverlay ? window.__webxOverlay.getTrapBadges() : []")
                assert len(trap_badges_before) >= 3, f"Expected >=3 trap badges, got {trap_badges_before}"

                sp.click("#disarm-traps-btn")
                sp.wait_for_timeout(500)

                trap_after = trap_page.evaluate("""() => ({
                  bannerDisplay: getComputedStyle(document.getElementById('cookie-banner')).display,
                  newsChecked: document.getElementById('optin-news').checked,
                  warrantyChecked: document.getElementById('optin-warranty').checked,
                  badges: window.__webxOverlay ? window.__webxOverlay.getTrapBadges() : [],
                })""")
                assert trap_after["bannerDisplay"] == "none", f"Cookie banner still visible: {trap_after}"
                assert trap_after["newsChecked"] is False, "Newsletter checkbox still checked"
                assert trap_after["warrantyChecked"] is False, "Warranty checkbox still checked"
                assert any("Auto-renewal" in b["text"] for b in trap_after["badges"]), f"Missing auto-renewal badge: {trap_after['badges']}"

                trap_receipt_res = sp.evaluate(
                    "() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'loop:exportReceipt', payload:{}}, r))"
                )
                trap_receipt = (trap_receipt_res or {}).get("receipt")
                vr_trap = verify_receipt(trap_receipt)
                assert vr_trap.valid is True, f"Trap receipt invalid: {vr_trap.reason}"
                assert any(e["action"] == "trap_disarm" for e in trap_receipt["events"])

                results["trap_shield"] = {
                    "passed": True,
                    "gpc_dom_signal": gpc_val,
                    "badges_before_disarm": len(trap_badges_before),
                    "banner_hidden": True,
                    "checkboxes_unchecked": True,
                    "badges_after_disarm": len(trap_after["badges"]),
                    "receipt_valid": vr_trap.valid,
                }

                ctx.close()
    finally:
        srv.shutdown()

    out_path = ROOT / "benchmarks" / "superpowers_verify.json"
    out_path.write_text(json.dumps(results, indent=2), encoding="utf-8")
    print(json.dumps(results, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
