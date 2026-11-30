"""Brave Playwright E2E verification for Mega-Pack 1: 7 Everyday Browser Superpowers."""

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
OUT_JSON = ROOT / "benchmarks" / "everyday_superpowers_verify.json"


def _start_server():
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path.startswith("/linked"):
                html = "<!doctype html><html><head><title>Peeked Article</title></head><body><p>Local inference keeps your browsing private and fast. Zero cloud trackers are sent.</p></body></html>"
            else:
                html = (
                    "<!doctype html><html><head><title>Superpowers Fixture</title></head><body>"
                    "<article><h1>Smart Grocery & Tech Deals</h1>"
                    "<p>Read this clean article paragraph with useful analysis for Comfort Lens extraction.</p>"
                    "<div id='deal-a'>Organic Oats 425g — ₹100</div>"
                    "<div id='deal-b'>SSD 256 GB — ₹18944</div>"
                    "<p>Convenience Fee ₹49 and Platform Fee ₹15</p>"
                    "<a id='peek-link' href='/linked'>Read Privacy Spec</a> "
                    "<button id='btn-1' type='button'>Inspect Deal</button>"
                    "<input id='target-input' type='text' placeholder='Target form field' />"
                    "</article></body></html>"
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
    sp_ui_src = (EXT_DIR / "superpowers_ui.js").read_text(encoding="utf-8")
    assert "innerHTML" not in sp_ui_src
    assert "eval(" not in sp_ui_src
    assert "new Function" not in sp_ui_src

    settings = load_settings()
    brave_exe = "/usr/bin/brave" if Path("/usr/bin/brave").exists() else str(find_browser(settings))
    server, base = _start_server()

    try:
        with tempfile.TemporaryDirectory(prefix="webx-sp-") as profile_dir:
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
                page.goto(f"{base}/shop?utm_source=test&fbclid=123&item=oats", wait_until="domcontentloaded")
                page.wait_for_timeout(400)
                dom_before = page.evaluate("() => ({ text: document.querySelector('article').innerText, count: document.querySelector('article').children.length })")

                sp = ctx.new_page()
                sp.set_viewport_size({"width": 360, "height": 760})
                sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
                sp.wait_for_timeout(450)

                # 1. Clean Link Copier
                clean_res = sp.evaluate(
                    "() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'link:copyClean', payload:{url:'https://example.com/p?utm_source=x&fbclid=y&k=1'}}, r))"
                )
                assert clean_res["removedCount"] == 2 and clean_res["cleanUrl"] == "https://example.com/p?k=1", clean_res

                page.bring_to_front()
                # 2. Numbered Click badges (dom_untouched: true)
                num_res = sp.evaluate("() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'sp:toggleNumbers'}, r))")
                assert num_res["ok"] and num_res["active"] and num_res["count"] >= 2, num_res
                page.keyboard.press("Escape")
                page.wait_for_timeout(150)

                # 3. Unit-Price X-Ray
                unit_res = sp.evaluate("() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'sp:unitPriceScan'}, r))")
                assert unit_res["ok"] and unit_res["count"] >= 2 and len(unit_res["fees"]) >= 2, unit_res

                # 4. Comfort Lens toggle + Esc
                comf_res = sp.evaluate("() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'sp:toggleComfort'}, r))")
                assert comf_res["ok"] and comf_res["open"], comf_res
                page.keyboard.press("Escape")
                page.wait_for_timeout(150)

                # 5. Multi-Clipboard Hopper toggle
                hop_res = sp.evaluate("() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'sp:toggleHopper'}, r))")
                assert hop_res["ok"] and hop_res["open"], hop_res

                # 6. Link Peek via Hover + Space + Esc dismiss
                page.hover("#peek-link")
                page.keyboard.press("Space")
                page.wait_for_timeout(350)
                page.keyboard.press("Escape")
                page.wait_for_timeout(150)

                dom_after = page.evaluate("() => ({ text: document.querySelector('article').innerText, count: document.querySelector('article').children.length })")
                assert dom_before == dom_after, f"Host DOM mutated! {dom_before} -> {dom_after}"

                # 7. Context Workspace save & restore + Tab Hibernation
                ws_save = sp.evaluate(
                    "() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'workspace:save', payload:{name:'Stage Prep', closeTabs:false}}, r))"
                )
                assert ws_save["ok"] and ws_save["workspace"]["name"] == "Stage Prep", ws_save
                ws_restore = sp.evaluate(
                    f"() => new Promise(r => chrome.runtime.sendMessage({{__webx:true, type:'workspace:restore', payload:{{id:'{ws_save['workspace']['id']}'}}}}, r))"
                )
                assert ws_restore["ok"] and ws_restore["restoredCount"] >= 1, ws_restore

                sp.bring_to_front()
                hib = sp.evaluate("() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'tabs:hibernate', payload:{skipDiscard:true}}, r))")
                assert hib["ok"] and hib["count"] >= 1, hib

                # 360px overflow + >=44px controls check
                layout = sp.evaluate(
                    """() => {
                        const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
                        const small = [...document.querySelectorAll('#everyday-tools-pills button')].filter(b => {
                            const r = b.getBoundingClientRect();
                            return r.width > 0 && r.height > 0 && (r.width < 44 || r.height < 44);
                        }).map(b => b.textContent);
                        return { overflow, small };
                    }"""
                )
                assert not layout["overflow"], "Overflow at 360px"
                assert not layout["small"], f"Small buttons: {layout['small']}"

                report = {
                    "passed": True,
                    "dom_untouched": True,
                    "clean_link_removed": clean_res["removedCount"],
                    "numbered_targets": num_res["count"],
                    "unit_price_count": unit_res["count"],
                    "hidden_fees_count": len(unit_res["fees"]),
                    "comfort_lens_open": comf_res["open"],
                    "hopper_open": hop_res["open"],
                    "workspace_restored": ws_restore["restoredCount"],
                    "hibernated_count": hib["count"],
                    "overflow_at_360": layout["overflow"],
                    "small_controls": layout["small"],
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
