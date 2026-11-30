"""Brave Playwright E2E verification for Mega-Pack 3: WebMCP, Memory, Guardian PIN, Pocket & Community Lists."""

from __future__ import annotations

import base64
import io
import json
import sys
import tempfile
import threading
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from webx.browser import find_browser
from webx.config import load_settings

EXT_DIR = ROOT / "webx-extension"
OUT_JSON = ROOT / "benchmarks" / "full_ecosystem_v3_verify.json"


def _make_wav_b64() -> str:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(24000)
        wf.writeframes(b"\x00\x00" * 1200)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _start_server():
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            html = (ROOT / "demo" / "gauntlet.html").read_text(encoding="utf-8")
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
    settings = load_settings()
    brave_exe = "/usr/bin/brave" if Path("/usr/bin/brave").exists() else str(find_browser(settings))
    server, base = _start_server()

    try:
        with tempfile.TemporaryDirectory(prefix="webx-v3-") as profile_dir:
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
                page.wait_for_timeout(400)

                sp = ctx.new_page()
                sp.set_viewport_size({"width": 360, "height": 760})
                sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
                sp.wait_for_timeout(450)
                dom_before = page.evaluate("() => document.querySelector('form') ? document.querySelector('form').innerText : document.body.innerText")

                # 1. WebMCP Polyfill + Dev Studio
                page.bring_to_front()
                sp.click("#sp-dev-studio-btn")
                sp.wait_for_selector("#dev-studio-card:not([hidden])", timeout=8000)
                scores_text = sp.inner_text("#dev-studio-scores")
                assert "Overall" in scores_text and "Agent/WebMCP" in scores_text, scores_text

                # 2. Local Memory record, search & wipe
                sp.evaluate("() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'memory:record', payload:{title:'Gauntlet Phone', domain:'127.0.0.1', kind:'vault_ledger', summary:'Shared phone number', shared_fields:['phone']}}, r))")
                sp.fill("#memory-query-input", "phone")
                sp.click("#memory-search-btn")
                sp.wait_for_timeout(300)
                mem_txt = sp.inner_text("#memory-results")
                assert "Gauntlet Phone" in mem_txt, mem_txt
                sp.click("#memory-clear-btn")
                sp.wait_for_timeout(200)

                # 3. Guardian Mode PIN blocking
                g_save = sp.evaluate("() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'guardian:save', payload:{enabled:true, pin:'4321'}}, r))")
                assert g_save["ok"] and g_save["enabled"], g_save
                g_block = sp.evaluate("() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'loop:resume', payload:{approved:true, guardianPin:'0000'}}, r))")
                assert g_block["guardianBlocked"] is True, g_block

                # 4. Community Trap Ruleset import
                sp.set_input_files("#community-trap-file", str(ROOT / "demo" / "community_traps_india.json"))
                sp.wait_for_timeout(300)
                comm_txt = sp.inner_text("#community-trap-count")
                assert "4 active community rules" in comm_txt, comm_txt

                # 5. Pocket WAV bundle (if bridge running)
                wav_b64 = _make_wav_b64()
                pocket_res = sp.evaluate(
                    f"() => new Promise(r => chrome.runtime.sendMessage({{__webx:true, type:'pocket:bundle', payload:{{topic:'gauntlet', turns:[{{audio_b64:'{wav_b64}'}}]}}}}, r))"
                )
                assert pocket_res and pocket_res.get("ok"), pocket_res

                dom_after = page.evaluate("() => document.querySelector('form') ? document.querySelector('form').innerText : document.body.innerText")
                assert dom_before == dom_after, "Host DOM text mutated!"

                overflow = sp.evaluate("() => document.documentElement.scrollWidth > window.innerWidth + 1")
                assert not overflow, "Overflow at 360px"

                report = {
                    "passed": True,
                    "dom_untouched": True,
                    "dev_studio_scores": scores_text,
                    "memory_hit": True,
                    "guardian_blocked_wrong_pin": g_block["guardianBlocked"],
                    "community_rules_status": comm_txt,
                    "pocket_bundle_bytes": pocket_res["bytes"],
                    "overflow_at_360": overflow,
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
