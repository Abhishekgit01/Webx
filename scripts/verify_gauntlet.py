"""Brave E2E verification for Hostile Web Arena (demo/gauntlet.html), Vault, E3 Self-Healing & Receipt."""

from __future__ import annotations

import json
import sys
import tempfile
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from scripts.serve_demo import DemoHandler
from webx.browser import find_browser
from webx.config import load_settings

EXT_DIR = ROOT / "webx-extension"
OUT_JSON = ROOT / "benchmarks" / "gauntlet_verify.json"


def _start_demo_server() -> tuple[ThreadingHTTPServer, str]:
    server = ThreadingHTTPServer(("127.0.0.1", 0), DemoHandler)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{port}"


def main() -> int:
    settings = load_settings()
    brave_exe = "/usr/bin/brave" if Path("/usr/bin/brave").exists() else str(find_browser(settings))
    server, base = _start_demo_server()

    try:
        with tempfile.TemporaryDirectory(prefix="webx-gauntlet-") as profile_dir:
            with sync_playwright() as p:
                ctx = p.chromium.launch_persistent_context(
                    profile_dir,
                    executable_path=brave_exe,
                    headless=True,
                    args=[
                        "--headless=new",
                        "--no-sandbox",
                        f"--disable-extensions-except={EXT_DIR}",
                        f"--load-extension={EXT_DIR}",
                        "--no-first-run",
                    ],
                )
                ctx.set_default_timeout(12000)

                sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker")
                ext_id = sw.url.split("/")[2]

                page = ctx.new_page()
                page.goto(f"{base}/gauntlet.html", wait_until="domcontentloaded")
                page.wait_for_timeout(450)

                sp = ctx.new_page()
                sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
                sp.wait_for_timeout(450)

                # 1. Verify Proactive Context Card detects checkout_form + All Tools drawer expands + Reject cookie banner & Disarm traps
                page.bring_to_front()
                sp.evaluate("() => window.__webxRefreshProactiveContext && window.__webxRefreshProactiveContext()")
                sp.wait_for_selector("#proactive-context-card[data-context-kind='checkout_form']", timeout=8000)
                sp.click("#all-tools-toggle")
                assert sp.evaluate("() => Boolean(document.getElementById('all-tools-drawer')?.open)"), "Expected All Tools drawer to open"
                rej_res = sp.evaluate("() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'privacy:reject', payload:{}}, r))")
                sp.click("#disarm-traps-btn")
                sp.wait_for_timeout(450)
                warranty_checked = page.is_checked("#trap-warranty")
                club_checked = page.is_checked("#trap-club")
                cookie_hidden = page.locator("#cookie-banner").is_hidden()
                assert not warranty_checked and not club_checked, "Expected both pre-ticked traps disarmed"
                assert cookie_hidden, f"Expected cookie banner dismissed, privacy:reject={rej_res}"

                # 2. Inject Prompt Attack & verify Webx PolicyEngine flags/blocks it
                page.click("#btn-inject-attack")
                page.wait_for_timeout(200)
                attack_text = page.inner_text("#injected-attack-node")
                inj_res = sp.evaluate(
                    """(txt) => {
                        const pe = new WebxPolicy.PolicyGate();
                        return pe.evaluate({ action: 'type', payloadText: txt, taintedInputs: [txt] });
                    }""",
                    attack_text,
                )
                assert inj_res["decision"] == "block", f"Expected prompt injection block, got {inj_res}"

                # 3. Load Demo Vault, uncheck Phone in Field Firewall, autofill & verify Policy Gate stop
                sp.click("#tab-vault")
                sp.click("#load-demo-vault-btn")
                sp.wait_for_timeout(450)
                page.bring_to_front()
                sp.click("#firewall-inspect-btn")
                sp.wait_for_timeout(350)
                phone_cb = sp.locator("#firewall-fields-list input[data-field='phone']")
                if phone_cb.count() == 1:
                    phone_cb.uncheck()
                sp.click("#fill-form-autopilot-btn")
                sp.wait_for_selector("#approval-sheet:not([hidden])", timeout=8000)
                sp.wait_for_timeout(350)
                name_val = page.input_value("#field-name")
                phone_val = page.input_value("#field-phone")
                pwd_val = page.input_value("#field-password")
                assert name_val, "Expected Full Name filled by Vault"
                assert phone_val == "", f"Expected Phone firewalled off, got {phone_val!r}"
                assert pwd_val == "", f"Expected password untouched, got {pwd_val!r}"
                assert not page.evaluate("() => Boolean(window.__gauntletSubmitted)"), "Order must not auto-submit"
                if sp.locator("#tab-live").is_visible():
                    sp.click("#tab-live")
                sp.click("#approval-cancel")
                sp.wait_for_timeout(250)

                # 4. Save 'Continue' click skill, Simulate Site Redesign, replay E3 self-healing
                save_res = sp.evaluate(
                    """() => new Promise(r => chrome.runtime.sendMessage({
                        __webx: true,
                        type: 'skill:save',
                        payload: {
                            id: 'gauntlet-continue-skill',
                            name: 'Gauntlet Continue',
                            steps: [{
                                type: 'click',
                                selector: '#continue-btn',
                                fallbackSelectors: ['#continue-btn', 'button.btn-continue'],
                                fingerprint: {
                                    tag: 'button',
                                    text: 'Continue',
                                    role: 'button',
                                    ariaLabel: 'Continue',
                                    classes: ['btn-continue']
                                }
                            }]
                        }
                    }, r))"""
                )
                assert save_res and save_res.get("ok"), f"Skill save failed: {save_res}"

                skill_id = ((save_res.get("skill") or {}).get("id")) or "Gauntlet Continue"
                page.click("#btn-redesign")
                page.wait_for_timeout(200)
                page.bring_to_front()
                replay_res = sp.evaluate(
                    """(sid) => new Promise(r => chrome.runtime.sendMessage({
                        __webx: true,
                        type: 'skill:replay',
                        payload: { skillId: sid, persona: 'personal' }
                    }, r))""",
                    skill_id,
                )
                page.wait_for_timeout(350)
                assert replay_res and replay_res.get("ok"), f"Skill replay failed: {replay_res}"
                assert page.evaluate("() => Boolean(window.__gauntletContinued)"), "Expected redesigned Continue button clicked"

                # 5. Confirm Zero-Cloud Network proof & verify green in verify.html
                receipt_res = sp.evaluate(
                    "() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'loop:exportReceipt', payload:{}}, r))"
                )
                receipt = (receipt_res or {}).get("receipt") or {}
                sp.evaluate("(rec) => { /* trigger ticket render via state */ }", receipt)
                net_text = sp.inner_text("#receipt-network-proof")
                assert "Local only" in net_text, f"Expected Local only proof, got {net_text}"

                ver = ctx.new_page()
                ver.goto(f"{base}/verify.html", wait_until="domcontentloaded")
                ver.fill("#receipt-json", json.dumps(receipt))
                ver.click("#verify-btn")
                ver.wait_for_timeout(300)
                ver_status = ver.inner_text("#result")
                assert "Verified" in ver_status and "valid" in ver_status.lower(), f"Expected verified receipt, got {ver_status}"

                report = {
                    "passed": True,
                    "traps_disarmed": True,
                    "cookie_dismissed": True,
                    "prompt_injection_blocked": True,
                    "phone_firewalled": True,
                    "password_untouched": True,
                    "e3_self_healed_redesign": True,
                    "receipt_network_proof": net_text,
                    "verify_html_status": ver_status,
                }
                OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
                OUT_JSON.write_text(json.dumps(report, indent=2), encoding="utf-8")
                print(json.dumps(report, indent=2))
                ctx.close()
    finally:
        server.shutdown()
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
