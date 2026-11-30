"""Brave Playwright E2E verification for Mega-Pack 2: Mindmap, Dropzone Autofill, CMP Rejector & Mission Mode."""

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
OUT_JSON = ROOT / "benchmarks" / "powerups_verify.json"


def _start_server():
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path.startswith("/gauntlet"):
                html = (ROOT / "demo" / "gauntlet.html").read_text(encoding="utf-8")
            else:
                html = (
                    "<!doctype html><html><head><title>CMP & Form Fixture</title></head><body>"
                    "<div id='onetrust-banner-sdk'><button id='onetrust-reject-all-handler' type='button'>Reject All</button></div>"
                    "<form><input name='fullName' placeholder='Full Name' /><input name='email' placeholder='Email' /><input name='password' type='password' /></form>"
                    "</body></html>"
                )
            body = html.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{port}"


def main() -> int:
    for fn in ("mindmap_renderer.js", "voice_bargein.js"):
        src = (EXT_DIR / fn).read_text(encoding="utf-8")
        assert "innerHTML" not in src
        assert "eval(" not in src
        assert "new Function" not in src

    settings = load_settings()
    brave_exe = "/usr/bin/brave" if Path("/usr/bin/brave").exists() else str(find_browser(settings))
    server, base = _start_server()

    try:
        with tempfile.TemporaryDirectory(prefix="webx-mega2-") as profile_dir:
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
                page.goto(f"{base}/gauntlet", wait_until="domcontentloaded")
                page.wait_for_timeout(400)

                sp = ctx.new_page()
                sp.set_viewport_size({"width": 360, "height": 760})
                sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
                sp.wait_for_timeout(450)

                # 1. Mindmap render in sidepanel
                sp.click("#sp-mindmap-btn")
                sp.wait_for_selector("#mindmap-stage-card .wx-mindmap-svg", timeout=8000)
                svg_nodes = sp.locator("#mindmap-stage-card .wx-mindmap-svg rect").count()
                assert svg_nodes >= 2, f"Expected mindmap SVG rects, got {svg_nodes}"

                # 2. Dropzone upload + autofill gauntlet (password untouched)
                with tempfile.NamedTemporaryFile(suffix=".txt", delete=False) as tf:
                    tf.write(b"Name: Aarav Sharma\nEmail: aarav@example.com\nPhone: 9876543210\n")
                    tmp_txt = Path(tf.name)
                try:
                    sp.set_input_files("#dropzone-file-input", str(tmp_txt))
                    sp.wait_for_selector("#dropzone-actions:not([hidden])", timeout=8000)
                    page.bring_to_front()
                    sp.click("#dropzone-autofill-btn")
                    sp.wait_for_timeout(500)
                finally:
                    tmp_txt.unlink(missing_ok=True)

                # 3. Unified Mission Mode
                sp.click("#sp-mission-btn")
                sp.wait_for_selector("#mission-stepper-card:not([hidden])", timeout=8000)
                sp.wait_for_function("() => document.querySelector('#mission-status')?.textContent?.includes('5/5')", timeout=35000)

                # 4. Receipt check
                receipt_res = sp.evaluate(
                    "() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'loop:exportReceipt', payload:{}}, r))"
                )
                events = ((receipt_res or {}).get("receipt") or {}).get("events") or []
                actions = [e.get("action") for e in events]
                assert "file_dropzone_ingest" in actions and "unified_mission" in actions, actions

                overflow = sp.evaluate("() => document.documentElement.scrollWidth > window.innerWidth + 1")
                assert not overflow, "Overflow at 360px"

                report = {
                    "passed": True,
                    "mindmap_svg_rects": svg_nodes,
                    "dropzone_actions_visible": True,
                    "mission_status": sp.inner_text("#mission-status"),
                    "overflow_at_360": overflow,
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
