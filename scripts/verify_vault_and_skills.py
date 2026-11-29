"""Brave E2E verification for Step 6: Zero-Trust Encrypted Vault & Self-Healing Skills."""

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
VERIFY_HTML = ROOT / "verify.html"
OUT_JSON = ROOT / "benchmarks" / "vault_skills_verify.json"


FIXTURES = {
    "/vault_apply.html": """<!doctype html>
<html>
<head><meta charset="utf-8"><title>Fellowship Application</title></head>
<body style="padding:32px;font-family:system-ui,sans-serif;">
  <h1>Fellowship Application</h1>
  <form id="app-form" onsubmit="event.preventDefault(); document.body.dataset.submitted='true';">
    <label>Full Name <input id="f-name" name="full_name" type="text"></label><br><br>
    <label>Email <input id="f-email" name="email" type="email"></label><br><br>
    <label>Phone <input id="f-phone" name="phone" type="tel"></label><br><br>
    <label>GitHub <input id="f-github" name="github" type="url"></label><br><br>
    <label>Account Password <input id="f-pw" name="password" type="password"></label><br><br>
    <label>Describe a recent project <textarea id="f-proj" aria-label="Describe a recent project" rows="3"></textarea></label><br><br>
    <button id="f-submit" type="submit">Submit Application</button>
  </form>
</body>
</html>""",
    "/portal.html": """<!doctype html>
<html>
<head><meta charset="utf-8"><title>Multi-Step Portal</title></head>
<body style="padding:32px;font-family:system-ui,sans-serif;">
  <h1>Hackathon Portal</h1>
  <form id="portal-form" onsubmit="event.preventDefault(); document.body.dataset.submitted='true';">
    <label>Email <input id="p-email" name="email" type="email"></label><br><br>
    <label>Portal Password <input id="p-pw" name="password" type="password"></label><br><br>
    <label>Track
      <select id="p-track" name="track">
        <option value="">Choose…</option>
        <option value="AI">AI</option>
        <option value="Systems">Systems</option>
      </select>
    </label><br><br>
    <div id="step-actions">
      <button id="btn-next" class="primary-cta" type="button" onclick="document.body.dataset.step2='true';">Continue</button>
      <button id="btn-submit" type="submit">Submit Application</button>
    </div>
  </form>
  <script>
    window.simulateSiteRedesign = function() {
      document.getElementById("p-email").value = "";
      document.getElementById("p-pw").value = "";
      document.getElementById("p-track").value = "";
      delete document.body.dataset.step2;
      delete document.body.dataset.submitted;
      const oldBtn = document.getElementById("btn-next");
      const wrap = document.createElement("section");
      wrap.className = "redesigned-wrapper";
      const newBtn = document.createElement("button");
      newBtn.id = "redesigned-step-cta";
      newBtn.className = "new-pill-btn";
      newBtn.type = "button";
      newBtn.textContent = "Continue to Next Step";
      newBtn.onclick = function() { document.body.dataset.step2 = "true"; };
      wrap.appendChild(newBtn);
      oldBtn.replaceWith(wrap);
    };
  </script>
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

                sp = ctx.new_page()
                sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
                sp.wait_for_timeout(450)

                # --- Test 1: Zero-Trust Encrypted Vault + Firewall + Drafting + Ledger ---
                apply_page = ctx.new_page()
                apply_page.goto(f"{base}/vault_apply.html", wait_until="domcontentloaded")
                apply_page.wait_for_timeout(350)

                sp.bring_to_front()
                if sp.locator("#tab-vault").is_visible():
                    sp.click("#tab-vault")
                sp.click("#load-demo-vault-btn")
                sp.wait_for_timeout(500)

                storage_dump = sp.evaluate("() => chrome.storage.local.get(null)")
                enc = storage_dump.get("webxEncryptedVault")
                assert enc and enc.get("ct_b64"), f"Expected encrypted vault in storage: {storage_dump.keys()}"
                enc_str = json.dumps(storage_dump)
                assert "aarav.student@iitb.ac.in" not in enc_str, "Plaintext email leaked into storage!"
                assert "+91 98765 43210" not in enc_str, "Plaintext phone leaked into storage!"

                # Uncheck 'phone' in Field Firewall
                sp.click("#firewall-inspect-btn")
                sp.wait_for_timeout(350)
                phone_cb = sp.locator("#firewall-fields-list input[data-field='phone']")
                assert phone_cb.count() == 1, "Expected phone checkbox in Field Firewall"
                phone_cb.uncheck()

                sp.click("#fill-form-autopilot-btn")
                sp.wait_for_selector("#approval-sheet:not([hidden])", timeout=8000)
                sp.wait_for_timeout(400)

                form_vals = apply_page.evaluate("""() => ({
                  name: document.getElementById('f-name').value,
                  email: document.getElementById('f-email').value,
                  phone: document.getElementById('f-phone').value,
                  github: document.getElementById('f-github').value,
                  pw: document.getElementById('f-pw').value,
                  proj: document.getElementById('f-proj').value,
                  submitted: document.body.dataset.submitted || 'false',
                })""")
                assert form_vals["name"] == "Aarav Sharma"
                assert form_vals["email"] == "aarav.student@iitb.ac.in"
                assert form_vals["phone"] == "", f"Firewall failed; phone was filled: {form_vals['phone']}"
                assert form_vals["pw"] == "", "Password field was touched!"
                assert "Webx" in form_vals["proj"], f"Expected vault-grounded draft in textarea: {form_vals['proj']}"
                assert form_vals["submitted"] == "false", "Form submitted before approval!"

                draft_badges = apply_page.evaluate("() => window.__webxOverlay ? window.__webxOverlay.getDraftBadges() : []")
                assert any("Drafted from Vault" in b for b in draft_badges), f"Missing drafted badge: {draft_badges}"

                if sp.locator("#tab-vault").is_visible():
                    sp.click("#tab-vault")
                sp.evaluate("() => { document.getElementById('data-ledger-details').open = true; }")
                ledger_text = sp.inner_text("#data-ledger-list")
                assert "phone" not in ledger_text, f"Blocked phone appeared in ledger: {ledger_text}"
                assert "email" in ledger_text

                # Dismiss approval sheet before Test 2
                if sp.locator("#tab-live").is_visible():
                    sp.click("#tab-live")
                sp.click("#approval-cancel")
                sp.wait_for_timeout(300)
                apply_page.close()

                results["zero_trust_vault"] = {
                    "passed": True,
                    "ciphertext_present": True,
                    "zero_plaintext_in_storage": True,
                    "phone_blocked_by_firewall": True,
                    "password_untouched": True,
                    "draft_badges": draft_badges,
                    "paused_before_submit": True,
                    "ledger_recorded": True,
                }

                # --- Test 2: Teach-It-Once Record + Live DOM Break + Self-Healing Replay ---
                portal_page = ctx.new_page()
                portal_page.goto(f"{base}/portal.html", wait_until="domcontentloaded")
                portal_page.wait_for_timeout(350)

                sp.bring_to_front()
                if sp.locator("#tab-skills").is_visible():
                    sp.click("#tab-skills")
                sp.click("#skill-record-btn")
                sp.wait_for_timeout(300)

                portal_page.bring_to_front()
                portal_page.fill("#p-email", "aarav.student@iitb.ac.in")
                portal_page.wait_for_timeout(250)
                portal_page.fill("#p-pw", "super-secret-pw")
                portal_page.wait_for_timeout(250)
                portal_page.select_option("#p-track", "AI")
                portal_page.wait_for_timeout(200)
                portal_page.click("#btn-next")
                portal_page.wait_for_timeout(200)
                portal_page.click("#btn-submit")
                portal_page.wait_for_timeout(300)

                sp.bring_to_front()
                sp.fill("#skill-name-input", "Quick Apply")
                sp.click("#skill-stop-save-btn")
                sp.wait_for_timeout(450)

                skills_dump = sp.evaluate("() => chrome.storage.local.get('webxSavedSkills')")
                saved_skills = skills_dump.get("webxSavedSkills") or []
                assert len(saved_skills) >= 1, "Expected saved skill in storage"
                qa_skill = saved_skills[0]
                step_values = [s.get("value") for s in qa_skill["steps"]]
                assert "{{vault.email}}" in step_values, f"Expected {{vault.email}} parameterization: {qa_skill['steps']}"
                assert "super-secret-pw" not in json.dumps(qa_skill), "Password leaked into saved skill!"

                # Simulate Site Redesign & switch Persona to Job Seeker
                portal_page.evaluate("() => window.simulateSiteRedesign()")
                portal_page.wait_for_timeout(200)
                if sp.locator("#tab-vault").is_visible():
                    sp.click("#tab-vault")
                sp.select_option("#vault-persona-select", "Job Seeker")
                sp.wait_for_timeout(300)

                if sp.locator("#tab-skills").is_visible():
                    sp.click("#tab-skills")
                sp.click("#skills-saved-list button.skill-replay-btn")
                sp.wait_for_selector("#approval-sheet:not([hidden])", timeout=10000)
                sp.wait_for_timeout(400)

                replayed_vals = portal_page.evaluate("""() => ({
                  email: document.getElementById('p-email').value,
                  step2: document.body.dataset.step2 || 'false',
                  submitted: document.body.dataset.submitted || 'false',
                })""")
                assert replayed_vals["email"] == "aarav.sharma.eng@example.com", f"Expected Job Seeker email, got {replayed_vals}"
                assert replayed_vals["step2"] == "true", "Healed Continue button was not clicked!"
                assert replayed_vals["submitted"] == "false", "Submit clicked before approval!"

                healed_badges = portal_page.evaluate("() => window.__webxOverlay ? window.__webxOverlay.getHealedBadges() : []")
                assert any("Healed via semantic fingerprint" in b for b in healed_badges), f"Missing healed badge: {healed_badges}"

                # Export receipt and verify in verify.html
                receipt_res = sp.evaluate(
                    "() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'loop:exportReceipt', payload:{}}, r))"
                )
                receipt = (receipt_res or {}).get("receipt")
                assert receipt is not None
                actions = [e["action"] for e in receipt.get("events", [])]
                assert "skill_step_healed" in actions, f"Expected skill_step_healed in receipt: {actions}"

                verify_page = ctx.new_page()
                verify_page.goto(VERIFY_HTML.as_uri(), wait_until="domcontentloaded")
                verify_page.fill("#receipt-json", json.dumps(receipt))
                verify_page.click("#verify-btn")
                verify_page.wait_for_selector("#result:not([hidden])", timeout=5000)
                verify_text = verify_page.inner_text("#result")
                assert "signature valid" in verify_text, f"Receipt verification failed: {verify_text}"

                results["teach_it_once_skills"] = {
                    "passed": True,
                    "parameterized_email": True,
                    "password_omitted": True,
                    "persona_switched_email": replayed_vals["email"],
                    "healed_badges": healed_badges,
                    "paused_before_submit": True,
                    "receipt_actions": actions,
                    "receipt_verified": True,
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
