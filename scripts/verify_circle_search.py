"""Brave E2E verification for Freehand Circle-to-Search (lasso, crop, spotlight, answer box, follow-up, Esc)."""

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
OUT_JSON = ROOT / "benchmarks" / "circle_search_verify.json"

FIXTURE_HTML = """<!doctype html>
<html>
<head><meta charset="utf-8"><title>Product Showcase</title></head>
<body style="padding:48px;font-family:system-ui,sans-serif;background:#f8fafc;">
  <h1>Featured Audio</h1>
  <div id="target-card" style="width:280px;padding:18px;border-radius:12px;background:#ffffff;border:1px solid #cbd5e1;">
    <h2 style="margin:0 0 8px;">Sony WH-1000XM5</h2>
    <p style="margin:0 0 8px;color:#475569;">Noise-canceling wireless headphones.</p>
    <strong style="font-size:18px;color:#0f172a;">₹26,990</strong>
  </div>
</body>
</html>"""


def _start_fixture_server() -> tuple[ThreadingHTTPServer, str]:
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            body = FIXTURE_HTML.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format, *args):
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    return server, f"http://127.0.0.1:{port}"


def main() -> int:
    settings = load_settings()
    browser_exe = "/usr/bin/brave" if Path("/usr/bin/brave").exists() else str(find_browser(settings))
    server, base = _start_fixture_server()

    try:
        with tempfile.TemporaryDirectory(prefix="webx-circle-") as profile_dir:
            with sync_playwright() as p:
                ctx = p.chromium.launch_persistent_context(
                    profile_dir,
                    executable_path=browser_exe,
                    headless=False,
                    args=[
                        f"--disable-extensions-except={EXT_DIR}",
                        f"--load-extension={EXT_DIR}",
                        "--no-first-run",
                        "--no-default-browser-check",
                        "--headless=new",
                    ],
                )
                ctx.set_default_timeout(12000)

                # Intercept /vision_explain deterministically (works for SW + page)
                def _handle_vision(route):
                    req = route.request
                    try:
                        body = json.loads(req.post_data or "{}")
                    except Exception:
                        body = {}
                    prompt = str(body.get("prompt") or "").strip()
                    assert body.get("image_base64"), "Expected non-empty cropped image_base64"
                    if prompt:
                        resp = {
                            "ok": True,
                            "offline": False,
                            "provider": "ollama",
                            "model": "gemma3:4b",
                            "local": True,
                            "title": "Follow-up Answer",
                            "summary": f"Answer for '{prompt}': ₹26,990 is a competitive flagship price.",
                            "extracted_text": "Sony WH-1000XM5 ₹26,990",
                            "search_query": "Sony WH-1000XM5 price",
                            "kind": "product",
                        }
                    else:
                        resp = {
                            "ok": True,
                            "offline": False,
                            "provider": "ollama",
                            "model": "gemma3:4b",
                            "local": True,
                            "title": "Sony WH-1000XM5",
                            "summary": "Flagship wireless noise-canceling headphones listed at ₹26,990.",
                            "extracted_text": "Sony WH-1000XM5 ₹26,990",
                            "search_query": "Sony WH-1000XM5 price",
                            "kind": "product",
                        }
                    route.fulfill(
                        status=200,
                        content_type="application/json",
                        body=json.dumps(resp),
                    )

                ctx.route("http://127.0.0.1:8766/vision_explain", _handle_vision)

                sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker")
                sw.on("console", lambda m: print("SW_LOG:", m.text))
                ext_id = sw.url.split("/")[2]

                page = ctx.new_page()
                page.on("console", lambda m: print("PAGE_LOG:", m.text))
                page.goto(f"{base}/product.html", wait_until="domcontentloaded")
                page.wait_for_timeout(400)
                body_count_before = page.evaluate("() => document.body.children.length")

                sp = ctx.new_page()
                sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
                sp.wait_for_timeout(400)

                # Verify Circle to Search pill in Smart Page Brief
                page.bring_to_front()
                sp.bring_to_front()
                sp.click("#refresh-brief-btn")
                sp.wait_for_timeout(450)
                pills = sp.evaluate("() => Array.from(document.querySelectorAll('#page-brief-pills button')).map(b => b.dataset.pillId)")
                assert "circle_search" in pills, f"Missing circle_search pill: {pills}"

                # Launch Circle to Search from side panel
                page.bring_to_front()
                started = sp.evaluate("() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'circle:start', payload:{}}, r))")
                assert started and started.get("ok") is True, f"Failed to start circle search: {started}"
                page.wait_for_timeout(200)

                lasso_state = page.evaluate("() => window.__webxOverlay ? window.__webxOverlay.getCircleSearchState() : null")
                assert lasso_state and lasso_state["active"] is True and lasso_state["hasCanvas"] is True, f"Expected active lasso canvas: {lasso_state}"

                # Draw a freehand circle around #target-card
                card_box = page.locator("#target-card").bounding_box()
                assert card_box is not None
                cx = card_box["x"] + card_box["width"] / 2
                cy = card_box["y"] + card_box["height"] / 2
                rx = card_box["width"] / 2 + 12
                ry = card_box["height"] / 2 + 12

                page.mouse.move(cx + rx, cy)
                page.mouse.down()
                for deg in range(15, 375, 25):
                    import math
                    rad = math.radians(deg)
                    page.mouse.move(cx + rx * math.cos(rad), cy + ry * math.sin(rad))
                page.mouse.up()

                # Wait for captureVisibleTab + /vision_explain roundtrip
                page.wait_for_timeout(900)

                res_state = page.evaluate("() => window.__webxOverlay ? window.__webxOverlay.getCircleSearchState() : null")
                assert res_state is not None
                assert res_state["phase"] == "result", f"Expected result phase, got {res_state}"
                assert res_state["hasSpotlight"] is True, f"Expected spotlight cutout: {res_state}"
                assert res_state["bracketCount"] == 4, f"Expected 4 target-lock brackets, got {res_state}"
                assert res_state["hasAnswerBox"] is True, f"Expected floating glass answer box: {res_state}"
                assert res_state["hasThumbnail"] is True, f"Expected cropped PNG thumbnail preview: {res_state}"
                assert res_state["title"] == "Sony WH-1000XM5", f"Unexpected title: {res_state}"
                assert res_state["kind"] == "product"
                assert res_state["cropRect"]["width"] >= 200 and res_state["cropRect"]["height"] >= 100

                # Submit follow-up question via Enter key inside the floating input
                ok_enter = page.evaluate("() => window.__webxOverlay.typeAndSubmitCircleFollowUp({ prompt: 'Is this a good price?', method: 'enter' })")
                assert ok_enter is True
                page.wait_for_timeout(500)

                follow_state = page.evaluate("() => window.__webxOverlay.getCircleSearchState()")
                assert "competitive flagship price" in follow_state["summary"], f"Enter follow-up did not update answer: {follow_state}"

                # Submit second follow-up question via clicking Send button
                ok_click = page.evaluate("() => window.__webxOverlay.typeAndSubmitCircleFollowUp({ prompt: 'Compare alternatives', method: 'click' })")
                assert ok_click is True
                page.wait_for_timeout(500)

                follow_state2 = page.evaluate("() => window.__webxOverlay.getCircleSearchState()")
                assert "Compare alternatives" in follow_state2["summary"], f"Send button follow-up did not update answer: {follow_state2}"

                # Verify Esc cleans up completely with 0 host DOM mutation
                page.keyboard.press("Escape")
                page.wait_for_timeout(250)
                after_esc = page.evaluate("() => window.__webxOverlay ? window.__webxOverlay.isMounted() : true")
                assert after_esc is False, "Expected overlay unmounted after Esc"
                body_count_after = page.evaluate("() => document.body.children.length")
                assert body_count_before == body_count_after, "Host DOM was mutated!"

                # Verify Ed25519 receipt logged circle_to_search
                receipt_res = sp.evaluate(
                    "() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'loop:exportReceipt', payload:{}}, r))"
                )
                actions = [e["action"] for e in ((receipt_res or {}).get("receipt") or {}).get("events", [])]
                assert "circle_to_search" in actions, f"Expected circle_to_search in receipt, got {actions}"

                out = {
                    "passed": True,
                    "lasso_canvas_opened": True,
                    "crop_rect": res_state["cropRect"],
                    "spotlight_and_brackets": res_state["bracketCount"],
                    "has_thumbnail": res_state["hasThumbnail"],
                    "initial_title": res_state["title"],
                    "followup_summary": follow_state["summary"],
                    "cleaned_on_esc": True,
                    "dom_untouched": True,
                    "receipt_logged": True,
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
