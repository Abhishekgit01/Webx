"""Brave E2E verification for Visual Blast-Radius Dry-Run (Shadow DOM, PolicyGate, Guardian PIN, Ed25519 Receipt)."""

from __future__ import annotations

import json
import socket
import sys
import tempfile
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from scripts.serve_demo import DemoHandler
from webx.bridge_server import create_bridge_server
from webx.browser import find_browser
from webx.config import load_settings

EXT_DIR = ROOT / "webx-extension"
OUT_JSON = ROOT / "benchmarks" / "dryrun_verify.json"


def _is_port_open(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.4)
        return s.connect_ex((host, port)) == 0


def _start_demo_server() -> tuple[ThreadingHTTPServer, str]:
    try:
        server = ThreadingHTTPServer(("127.0.0.1", 8767), DemoHandler)
    except OSError:
        server = ThreadingHTTPServer(("127.0.0.1", 0), DemoHandler)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{port}"


def _dryrun_call(page, cmd: str, args: dict | None = None):
    return page.evaluate(
        """({cmd, args}) => new Promise((resolve) => {
          const onReady = () => {
            document.removeEventListener('__webx_dryrun_res_ready', onReady);
            const raw = document.documentElement.getAttribute('data-webx-dryrun-res');
            document.documentElement.removeAttribute('data-webx-dryrun-cmd');
            document.documentElement.removeAttribute('data-webx-dryrun-args');
            document.documentElement.removeAttribute('data-webx-dryrun-res');
            resolve(raw ? JSON.parse(raw) : null);
          };
          document.addEventListener('__webx_dryrun_res_ready', onReady);
          document.documentElement.setAttribute('data-webx-dryrun-cmd', cmd);
          document.documentElement.setAttribute('data-webx-dryrun-args', JSON.stringify(args || {}));
          document.dispatchEvent(new Event('__webx_dryrun_req'));
        })""",
        {"cmd": cmd, "args": args or {}},
    )


def main() -> int:
    settings = load_settings()
    brave_exe = "/usr/bin/brave" if Path("/usr/bin/brave").exists() else str(find_browser(settings))
    server, base = _start_demo_server()

    bridge_server = None
    if not _is_port_open("127.0.0.1", 8766):
        bridge_server = create_bridge_server(host="127.0.0.1", port=8766)
        threading.Thread(target=bridge_server.serve_forever, daemon=True).start()

    try:
        with tempfile.TemporaryDirectory(prefix="webx-dryrun-") as profile_dir:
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
                console_errors: list[str] = []
                page.on("pageerror", lambda err: console_errors.append(str(err)))

                page.goto(f"{base}/gauntlet.html", wait_until="domcontentloaded")
                page.wait_for_timeout(500)

                sp = ctx.new_page()
                sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
                sp.wait_for_timeout(400)

                # Verify Dry-Run button exists in Side Panel
                assert sp.locator("#dryrun-toggle-btn").count() == 1, "Missing #dryrun-toggle-btn in sidepanel"

                # 1. Trigger Pre-Flight Dry-Run on gauntlet.html
                page.bring_to_front()
                sim = _dryrun_call(page, "simulate", {"goal": "Checkout Pre-Flight"})
                assert sim and sim.get("active") is True, f"Dry-Run did not activate: {sim}"
                assert sim["lens"]["mounted"] is True
                assert sim["lens"]["closedShadow"] is True
                assert sim["lens"]["haloCount"] >= 4, f"Expected >= 4 halos, got {sim['lens']}"
                assert sim["lens"]["connectorCount"] >= 3, f"Expected >= 3 connectors, got {sim['lens']}"
                assert sim["dom_untouched"] is True

                tiers = [s["tier"] for s in sim["steps"]]
                assert "green" in tiers and "red" in tiers, f"Expected green and red tiers, got {tiers}"
                assert sim["audit"]["external_bytes_leaked"] == 0

                # Verify zero DOM mutation before executing safe steps
                assert page.input_value("#field-name") == "", "Dry-Run simulation must not mutate inputs"
                assert not page.evaluate("() => Boolean(window.__gauntletSubmitted)")

                # 2. Execute Safe Steps Only -> fills safe fields, disarms trap, halts before Red Pay button
                safe_res = _dryrun_call(page, "executeSafe")
                assert safe_res["haltedAtRed"] is True, f"Expected halt at Red wall: {safe_res}"
                assert page.input_value("#field-name") == "Aarav Sharma"
                assert page.input_value("#field-email") == "aarav@example.com"
                assert page.input_value("#field-address") != ""
                assert not page.is_checked("#trap-warranty"), "Expected #trap-warranty disarmed"
                assert not page.evaluate("() => Boolean(window.__gauntletSubmitted)"), "Must NOT submit Red step"

                # 3. Guardian PIN fail-closed gate
                sp.evaluate(
                    "() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'guardian:save', payload:{enabled:true, pin:'1234'}}, r))"
                )
                bad_unlock = _dryrun_call(page, "unlockRed", {"guardianPin": "0000"})
                assert bad_unlock["ok"] is False and bad_unlock.get("guardianBlocked") is True, f"Expected bad PIN blocked: {bad_unlock}"

                good_unlock = _dryrun_call(page, "unlockRed", {"guardianPin": "1234"})
                assert good_unlock["ok"] is True and good_unlock.get("redUnlocked") is True, f"Expected valid PIN unlock: {good_unlock}"

                # 4. Verify Ed25519 Receipt
                ver_res = _dryrun_call(page, "verifyReceipt")
                assert ver_res and ver_res.get("valid") is True, f"Ed25519 receipt verification failed: {ver_res}"

                # 5. Abort (Esc) -> clears all halos & connectors cleanly with dom_untouched: true
                page.keyboard.press("Escape")
                page.wait_for_timeout(200)
                after_abort = _dryrun_call(page, "getState")
                assert after_abort["active"] is False
                assert after_abort["aborted"] is True
                assert after_abort["lens"]["haloCount"] == 0
                assert after_abort["lens"]["connectorCount"] == 0
                assert after_abort["dom_untouched"] is True
                assert len(console_errors) == 0, f"Console page errors: {console_errors}"

                report = {
                    "ok": True,
                    "halos": sim["lens"]["haloCount"],
                    "connectors": sim["lens"]["connectorCount"],
                    "tiers": tiers,
                    "external_bytes_leaked": sim["audit"]["external_bytes_leaked"],
                    "halted_at_red": safe_res["haltedAtRed"],
                    "guardian_pin_fail_closed": True,
                    "ed25519_valid": ver_res["valid"],
                    "dom_untouched": after_abort["dom_untouched"],
                }
                OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
                OUT_JSON.write_text(json.dumps(report, indent=2), encoding="utf-8")
                print(json.dumps(report, indent=2))
                ctx.close()
                return 0
    finally:
        server.shutdown()
        server.server_close()
        if bridge_server is not None:
            bridge_server.shutdown()
            bridge_server.server_close()


if __name__ == "__main__":
    raise SystemExit(main())
