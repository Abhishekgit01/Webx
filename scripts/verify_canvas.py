"""Brave E2E verification for Webx Canvas: slider calculator, persistent checklist, workspace.html, 360px & receipt."""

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
OUT_JSON = ROOT / "benchmarks" / "canvas_verify.json"

FIXTURES = {
    "/shop": ("Laptop Deal", "<h1>Laptop Pro 14</h1><p>Priced at ₹54,000 with free shipping.</p>"),
    "/policy": ("Return Policy", "<h1>Return Policy</h1><p>Returns are accepted within 7 days of delivery. Keep original packaging.</p>"),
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
    # Static zero-eval & zero-innerHTML audit on renderer and workspace
    renderer_src = (EXT_DIR / "canvas_renderer.js").read_text(encoding="utf-8")
    workspace_src = (EXT_DIR / "workspace.js").read_text(encoding="utf-8")
    for src_name, src in (("canvas_renderer.js", renderer_src), ("workspace.js", workspace_src)):
        assert "innerHTML" not in src, f"Forbidden innerHTML in {src_name}"
        assert "eval(" not in src, f"Forbidden eval in {src_name}"
        assert "new Function" not in src, f"Forbidden Function constructor in {src_name}"

    settings = load_settings()
    brave_exe = "/usr/bin/brave" if Path("/usr/bin/brave").exists() else str(find_browser(settings))
    server, base = _start_server()

    try:
        with tempfile.TemporaryDirectory(prefix="webx-canvas-") as profile_dir:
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

                for path in ("/shop", "/policy"):
                    pg = ctx.new_page()
                    pg.goto(f"{base}{path}", wait_until="domcontentloaded")

                sp = ctx.new_page()
                sp.set_viewport_size({"width": 360, "height": 760})
                sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
                sp.wait_for_timeout(450)

                # (a) Compose interactive EMI slider calculator
                calc_res = sp.evaluate("() => window.__webxComposeCanvas('Build an EMI calculator')")
                assert calc_res and calc_res.get("ok") is True
                sp.wait_for_timeout(350)

                before_calc = sp.inner_text(".canvas-calc-main")
                # Drag slider and verify live recalculation
                sp.evaluate("""() => {
                    const sl = document.querySelector('.canvas-slider-input');
                    sl.value = String(Number(sl.max));
                    sl.dispatchEvent(new Event('input', { bubbles: true }));
                }""")
                sp.wait_for_timeout(150)
                after_calc = sp.inner_text(".canvas-calc-main")
                assert before_calc != after_calc, f"Expected slider to recalculate EMI: before={before_calc}, after={after_calc}"

                # Check 360px layout & >= 44px controls
                layout_check = sp.evaluate("""() => {
                    const card = document.getElementById('canvas-stage-card');
                    const btns = Array.from(card.querySelectorAll('button, input[type="range"]')).map(el => {
                        const r = el.getBoundingClientRect();
                        return { tag: el.tagName, text: (el.textContent || '').trim(), w: Math.round(r.width), h: Math.round(r.height) };
                    });
                    return {
                        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
                        smallControls: btns.filter(b => b.w < 44 || b.h < 44),
                    };
                }""")
                assert layout_check["overflow"] is False, f"Overflow at 360px: {layout_check}"
                assert layout_check["smallControls"] == [], f"Controls < 44px: {layout_check['smallControls']}"

                # (b) Compose interactive checklist, check an item, verify progress + storage persistence
                chk_res = sp.evaluate("() => window.__webxComposeCanvas('Turn this into a checklist')")
                assert chk_res and chk_res.get("ok") is True
                sp.wait_for_timeout(350)

                before_prog = sp.inner_text(".canvas-progress-label")
                assert before_prog.startswith("0/"), f"Expected 0 done initially, got {before_prog}"
                sp.locator(".canvas-checkbox").first.click()
                sp.wait_for_timeout(250)
                after_prog = sp.inner_text(".canvas-progress-label")
                assert after_prog.startswith("1/"), f"Expected 1 done after click, got {after_prog}"

                persisted = sp.evaluate("() => new Promise(r => chrome.storage.local.get('webxCanvasChecklists', r))")
                chk_map = (persisted or {}).get("webxCanvasChecklists") or {}
                assert any(any(v is True for v in item_map.values()) for item_map in chk_map.values()), f"Checklist not persisted: {chk_map}"

                # (c) Verify workspace.html full-tab expansion
                ws = ctx.new_page()
                ws.goto(f"chrome-extension://{ext_id}/workspace.html", wait_until="domcontentloaded")
                ws.wait_for_timeout(400)
                ws_badge = ws.inner_text(".canvas-verified-badge")
                assert "Zero-Eval Verified" in ws_badge

                # (d) Verify Ed25519 receipt logged canvas_compose
                receipt_res = sp.evaluate(
                    "() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'loop:exportReceipt', payload:{}}, r))"
                )
                events = ((receipt_res or {}).get("receipt") or {}).get("events", [])
                canvas_events = [e for e in events if e.get("action") == "canvas_compose"]
                assert len(canvas_events) >= 2, f"Expected canvas_compose events in receipt: {events}"
                assert canvas_events[-1]["details"]["zero_eval"] is True

                out = {
                    "passed": True,
                    "calc_before": before_calc,
                    "calc_after": after_calc,
                    "checklist_progress": after_prog,
                    "checklist_persisted": True,
                    "workspace_badge": ws_badge,
                    "overflow_at_360": layout_check["overflow"],
                    "small_controls": layout_check["smallControls"],
                    "zero_innerHTML_and_eval": True,
                    "receipt_actions": [e["action"] for e in events],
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
