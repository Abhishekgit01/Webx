"""Brave E2E verification for Two-Voice Local Tab Briefing (player, synced transcript, tab pills, 360px, receipt)."""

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
OUT_JSON = ROOT / "benchmarks" / "tab_briefing_verify.json"

FIXTURES = {
    "/tab1": ("Washer Deal A", "<h1>Washer Deal A</h1><p>LG 7kg front-load washer is priced at ₹16,490 with free installation.</p>"),
    "/tab2": ("Washer Deal B", "<h1>Washer Deal B</h1><p>LG 7kg front-load washer is ₹17,200 including a 2-year extended warranty.</p>"),
    "/tab3": ("Return Policy", "<h1>Return Policy</h1><p>Returns are accepted within 7 days of delivery with zero restocking fee.</p>"),
}


def _start_server() -> tuple[ThreadingHTTPServer, str]:
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            title, inner = FIXTURES.get(self.path, ("Page", "<p>Content</p>"))
            html = f"<!doctype html><html><head><meta charset='utf-8'><title>{title}</title></head><body>{inner}</body></html>"
            body = html.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format, *args):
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
        with tempfile.TemporaryDirectory(prefix="webx-briefing-") as profile_dir:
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

                # Intercept /tab_briefing deterministically for fast, reproducible E2E verification
                def _handle_briefing(route):
                    try:
                        body = json.loads(route.request.post_data or "{}")
                    except Exception:
                        body = {}
                    tabs = body.get("tabs") or []
                    t1 = tabs[0] if len(tabs) > 0 else {"tabId": None, "title": "Tab 1"}
                    t2 = tabs[1] if len(tabs) > 1 else {"tabId": None, "title": "Tab 2"}
                    t3 = tabs[2] if len(tabs) > 2 else {"tabId": None, "title": "Tab 3"}
                    resp = {
                        "ok": True,
                        "headline": "Washer Comparison & Return Terms",
                        "source": "ollama",
                        "tabs_used": len(tabs),
                        "tts_available": False,
                        "turns": [
                            {"speaker": "Juno", "text": "Tab 1 lists the LG 7kg washer at ₹16,490.", "tabId": t1.get("tabId"), "tabLabel": t1.get("title", "Tab 1"), "audio_b64": None},
                            {"speaker": "Mira", "text": "Tab 2 costs ₹17,200 but adds a 2-year warranty.", "tabId": t2.get("tabId"), "tabLabel": t2.get("title", "Tab 2"), "audio_b64": None},
                            {"speaker": "Juno", "text": "Both offers qualify for a 7-day return window.", "tabId": t3.get("tabId"), "tabLabel": t3.get("title", "Tab 3"), "audio_b64": None},
                            {"speaker": "Mira", "text": "Pick Tab 1 for lowest upfront cost or Tab 2 for coverage.", "tabId": t1.get("tabId"), "tabLabel": t1.get("title", "Tab 1"), "audio_b64": None},
                        ],
                    }
                    route.fulfill(status=200, content_type="application/json", body=json.dumps(resp))

                ctx.route("http://127.0.0.1:8766/tab_briefing", _handle_briefing)

                sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker")
                ext_id = sw.url.split("/")[2]

                for path in ("/tab1", "/tab2", "/tab3"):
                    pg = ctx.new_page()
                    pg.goto(f"{base}{path}", wait_until="domcontentloaded")

                sp = ctx.new_page()
                sp.set_viewport_size({"width": 360, "height": 760})
                sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
                sp.wait_for_timeout(450)

                sp.click("#brief-tabs-btn")
                sp.wait_for_timeout(800)

                check = sp.evaluate("""() => {
                    const card = document.getElementById('tab-briefing-card');
                    const headline = (document.getElementById('briefing-headline') || {}).textContent || '';
                    const progress = (document.getElementById('briefing-progress') || {}).textContent || '';
                    const turns = Array.from(document.querySelectorAll('#briefing-transcript .briefing-turn'));
                    const pills = Array.from(document.querySelectorAll('#briefing-transcript .briefing-tab-pill')).map(p => p.textContent.trim());
                    const btns = Array.from(card.querySelectorAll('button')).map(b => {
                        const r = b.getBoundingClientRect();
                        return { text: b.textContent.trim(), w: Math.round(r.width), h: Math.round(r.height) };
                    });
                    return {
                        cardVisible: Boolean(card && !card.hidden),
                        headline,
                        progress,
                        turnCount: turns.length,
                        pillCount: pills.length,
                        pills,
                        smallButtons: btns.filter(b => b.w < 44 || b.h < 44),
                        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
                    };
                }""")

                assert check["cardVisible"] is True
                assert check["turnCount"] == 4, f"Expected 4 turns, got {check}"
                assert check["pillCount"] == 4, f"Expected 4 clickable tab pills, got {check}"
                assert check["smallButtons"] == [], f"Buttons < 44px: {check['smallButtons']}"
                assert check["overflow"] is False, f"Overflow at 360px: {check}"

                # Click Next turn and verify progress updates
                sp.click("#briefing-next-btn")
                sp.wait_for_timeout(200)
                progress2 = sp.inner_text("#briefing-progress")
                assert "Turn 2 of 4" in progress2, f"Expected Turn 2 of 4, got {progress2}"

                # Verify Ed25519 receipt logged tab_briefing
                receipt_res = sp.evaluate(
                    "() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'loop:exportReceipt', payload:{}}, r))"
                )
                actions = [e["action"] for e in ((receipt_res or {}).get("receipt") or {}).get("events", [])]
                assert "tab_briefing" in actions, f"Expected tab_briefing in receipt, got {actions}"

                out = {
                    "passed": True,
                    "headline": check["headline"],
                    "turn_count": check["turnCount"],
                    "tab_pills": check["pills"],
                    "progress_after_next": progress2,
                    "overflow_at_360": check["overflow"],
                    "small_buttons": check["smallButtons"],
                    "receipt_actions": actions,
                }
                OUT_JSON.write_text(json.dumps(out, indent=2), encoding="utf-8")
                print(json.dumps(out, indent=2))
                ctx.close()
        return 0
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    sys.exit(main())
