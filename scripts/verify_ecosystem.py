"""Brave E2E verification for signed .webxskill.json import, Guided Spotlight Mode, and MCP dispatch."""

from __future__ import annotations

import json
import subprocess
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
OUT_JSON = ROOT / "benchmarks" / "ecosystem_verify.json"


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
        with tempfile.TemporaryDirectory(prefix="webx-ecosystem-") as profile_dir:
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
                sp.set_viewport_size({"width": 360, "height": 760})
                sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
                sp.wait_for_timeout(450)

                # 1. Import signed demo/express_checkout.webxskill.json
                sp.click("#tab-skills")
                sp.set_input_files("#skill-import-input", str(ROOT / "demo" / "express_checkout.webxskill.json"))
                sp.wait_for_selector("#skill-import-confirm-btn", timeout=8000)
                preview_txt = sp.inner_text("#skill-import-preview")
                assert "Verified Ed25519 Pack" in preview_txt, f"Expected verified pack preview, got {preview_txt}"
                sp.click("#skill-import-confirm-btn")
                sp.wait_for_selector(".skill-guide-btn", timeout=6000)

                # 2. Trigger Guide me -> confirm Shadow DOM spotlight + real user step advancement
                page.bring_to_front()
                sp.click(".skill-guide-btn")
                sp.wait_for_timeout(400)
                mounted_1 = page.evaluate("() => Boolean(window.__webxOverlay && window.__webxOverlay.isMounted())")
                assert mounted_1 is True, "Expected Shadow DOM spotlight on step 1"
                page.click("#field-name")
                sp.wait_for_timeout(350)
                page.click("#field-email")
                sp.wait_for_timeout(350)
                page.click("#continue-btn")
                sp.wait_for_timeout(450)

                # 3. Dispatch live browser task via scripts/mcp_demo_client.py
                page.bring_to_front()
                mcp_proc = subprocess.run(
                    [sys.executable, str(ROOT / "scripts" / "mcp_demo_client.py"), "--action", "scan_traps"],
                    cwd=str(ROOT),
                    capture_output=True,
                    text=True,
                    timeout=15,
                    check=True,
                )
                mcp_out = json.loads(mcp_proc.stdout)
                assert mcp_out["ok"] is True, f"MCP dispatch failed: {mcp_out}"
                assert mcp_out["result"]["receipt_hash"], f"Expected receipt_hash from MCP, got {mcp_out}"

                receipt_res = sp.evaluate(
                    "() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'loop:exportReceipt', payload:{}}, r))"
                )
                events = ((receipt_res or {}).get("receipt") or {}).get("events") or []
                actions = [e.get("action") for e in events]
                assert "guided_spotlight_complete" in actions, f"Expected guided_spotlight_complete, got {actions}"

                report = {
                    "passed": True,
                    "signed_pack_verified": True,
                    "spotlight_mounted": mounted_1,
                    "dom_untouched": page.evaluate("() => !document.querySelector('[data-wxh-injected]')"),
                    "mcp_receipt_hash": mcp_out["result"]["receipt_hash"],
                    "receipt_actions": actions,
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
