"""Brave E2E verification for 1-Click Smart Tab Organizer (groups, duplicates, 360px layout, undo & receipt)."""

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
OUT_JSON = ROOT / "benchmarks" / "tab_organizer_verify.json"

PAGES = {
    "/shop/search?k=washer": ("Shop A Search", "<h1>Search results</h1>"),
    "/shop/product/1": ("Shop B Product", "<h1>Product 1</h1>"),
    "/docs/guide": ("API Docs Guide", "<h1>Documentation</h1>"),
    "/legal/privacy-policy": ("Privacy Policy", "<h1>Privacy Policy</h1>"),
    "/apply/form": ("Application Form", "<h1>Apply Now</h1><form><input name='name'></form>"),
}


def _start_server() -> tuple[ThreadingHTTPServer, str]:
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            path_q = self.path.split("#", 1)[0]
            title, body_inner = PAGES.get(path_q, ("Web Page", "<h1>Page</h1>"))
            html = f"<!doctype html><html><head><meta charset='utf-8'><title>{title}</title></head><body>{body_inner}</body></html>"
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
        with tempfile.TemporaryDirectory(prefix="webx-tabs-") as profile_dir:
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

                # Open 6 mixed tabs (2 shopping, 2 docs/policy, 1 duplicate of docs/guide, 1 form)
                urls = [
                    f"{base}/shop/search?k=washer",
                    f"{base}/shop/product/1",
                    f"{base}/docs/guide",
                    f"{base}/legal/privacy-policy",
                    f"{base}/docs/guide/#section",  # duplicate
                    f"{base}/apply/form",
                ]
                for u in urls:
                    pg = ctx.new_page()
                    pg.goto(u, wait_until="domcontentloaded")

                sp = ctx.new_page()
                sp.set_viewport_size({"width": 360, "height": 760})
                sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
                sp.wait_for_timeout(450)

                # Trigger Organize tabs via quick action button
                sp.click("#organize-tabs-btn")
                sp.wait_for_timeout(700)

                ui_check = sp.evaluate("""() => {
                    const card = document.getElementById('tab-organizer-card');
                    const groups = Array.from(document.querySelectorAll('.tab-group-card')).map(el => ({
                        title: (el.querySelector('strong') || {}).textContent || '',
                        items: el.querySelectorAll('li').length,
                    }));
                    const dupBanner = document.getElementById('tab-organizer-duplicates');
                    const dupBtn = document.getElementById('tab-close-dups-btn');
                    const ungroupBtn = document.getElementById('tab-ungroup-all-btn');
                    const btns = Array.from(card.querySelectorAll('button')).map(b => {
                        const r = b.getBoundingClientRect();
                        return { text: b.textContent.trim(), w: Math.round(r.width), h: Math.round(r.height) };
                    });
                    return {
                        cardVisible: Boolean(card && !card.hidden),
                        groups,
                        dupVisible: Boolean(dupBanner && !dupBanner.hidden),
                        dupText: dupBtn ? dupBtn.textContent.trim() : '',
                        ungroupVisible: Boolean(ungroupBtn),
                        smallButtons: btns.filter(b => b.w < 44 || b.h < 44),
                        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
                        scrollWidth: document.documentElement.scrollWidth,
                        clientWidth: document.documentElement.clientWidth,
                    };
                }""")

                assert ui_check["cardVisible"] is True
                assert ui_check["overflow"] is False, f"Horizontal overflow at 360px: {ui_check}"
                assert ui_check["smallButtons"] == [], f"Buttons smaller than 44x44: {ui_check['smallButtons']}"
                assert ui_check["dupVisible"] is True, "Expected duplicate banner"
                assert "1 duplicate" in ui_check["dupText"]
                group_titles = {g["title"] for g in ui_check["groups"]}
                assert {"Shopping", "Study & Docs"}.issubset(group_titles), f"Missing groups: {ui_check['groups']}"

                # Test Close duplicates
                pages_before_close = len(ctx.pages)
                sp.click("#tab-close-dups-btn")
                sp.wait_for_timeout(450)
                assert len(ctx.pages) == pages_before_close - 1, "Expected duplicate tab to close"

                # Test Ungroup all
                sp.click("#tab-ungroup-all-btn")
                sp.wait_for_timeout(350)
                status_after_ungroup = sp.inner_text("#tab-organizer-status")
                assert "Ungrouped" in status_after_ungroup

                # Verify Ed25519 receipt logged tabs_organize & tabs_close_duplicates
                receipt_res = sp.evaluate(
                    "() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'loop:exportReceipt', payload:{}}, r))"
                )
                actions = [e["action"] for e in ((receipt_res or {}).get("receipt") or {}).get("events", [])]
                assert "tabs_organize" in actions, f"Expected tabs_organize in receipt, got {actions}"
                assert "tabs_close_duplicates" in actions, f"Expected tabs_close_duplicates in receipt, got {actions}"

                out = {
                    "passed": True,
                    "groups": ui_check["groups"],
                    "dup_closed": True,
                    "ungrouped": True,
                    "overflow_at_360": ui_check["overflow"],
                    "small_buttons": ui_check["smallButtons"],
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
