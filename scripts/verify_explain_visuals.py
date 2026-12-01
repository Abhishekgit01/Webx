"""Brave E2E verification for Cinema Spotlight, Karaoke Dock & Storyboard (Closed Shadow DOM, dom_untouched, Esc clear)."""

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


def _start_demo_server() -> tuple[ThreadingHTTPServer, str]:
    server = ThreadingHTTPServer(("127.0.0.1", 0), DemoHandler)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{port}"


def _overlay_call(page, method: str, args=None):
    return page.evaluate(
        """({method, args}) => {
          document.documentElement.setAttribute('data-webx-method', method);
          if (args !== undefined) {
            document.documentElement.setAttribute('data-webx-args', JSON.stringify(args));
          } else {
            document.documentElement.removeAttribute('data-webx-args');
          }
          document.dispatchEvent(new Event('__webx_overlay_req'));
          const raw = document.documentElement.getAttribute('data-webx-res');
          document.documentElement.removeAttribute('data-webx-method');
          document.documentElement.removeAttribute('data-webx-args');
          document.documentElement.removeAttribute('data-webx-res');
          return raw ? JSON.parse(raw) : null;
        }""",
        {"method": method, "args": args},
    )


def main() -> int:
    settings = load_settings()
    brave_exe = "/usr/bin/brave" if Path("/usr/bin/brave").exists() else str(find_browser(settings))
    server, base = _start_demo_server()

    sample_beats = [
        {
            "step": 1,
            "label": "Overview",
            "spoken": "Welcome to the Webx shop page featuring curated items.",
            "anchor_quote": "Webx",
            "highlights": ["Overview", "Items"],
        },
        {
            "step": 2,
            "label": "Pricing",
            "spoken": "Compare prices carefully before adding items to your cart.",
            "anchor_quote": "Price",
            "highlights": ["Price", "Cart"],
        },
    ]

    try:
        with tempfile.TemporaryDirectory(prefix="webx-cinema-") as profile_dir:
            with sync_playwright() as p:
                ctx = p.chromium.launch_persistent_context(
                    profile_dir,
                    executable_path=brave_exe,
                    headless=True,
                    args=[
                        "--headless=new",
                        "--no-sandbox",
                        "--disable-gpu",
                        "--no-first-run",
                        f"--disable-extensions-except={EXT_DIR}",
                        f"--load-extension={EXT_DIR}",
                    ],
                )
                ctx.set_default_timeout(12000)
                _ = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker")
                page = ctx.new_page()
                page.goto(f"{base}/shop.html", wait_until="domcontentloaded", timeout=15000)
                page.wait_for_timeout(900)

                started = _overlay_call(page, "startExplainCinema", {"beats": sample_beats, "lang": "en"})
                assert started is True, f"Cinema Spotlight failed to start: {started}"
                page.wait_for_timeout(250)

                st1 = _overlay_call(page, "getExplainCinemaStatus")
                assert st1 and st1.get("active") is True, f"Cinema dock not active: {st1}"
                assert st1.get("shadowOpen") is False, f"Expected closed ShadowRoot: {st1}"
                assert st1.get("spotlightMounted") is True, f"DOM Spotlight not mounted: {st1}"
                assert st1.get("beatIndex") == 0, f"Expected beat 0: {st1}"

                # Advance to Beat 2
                advanced = _overlay_call(page, "nextExplainBeat")
                assert advanced is True, f"Failed to advance beat: {advanced}"
                page.wait_for_timeout(250)
                st2 = _overlay_call(page, "getExplainCinemaStatus")
                assert st2 and st2.get("beatIndex") == 1, f"Expected beat 1 after Next: {st2}"

                # Verify dom_untouched
                dom_check = page.evaluate(
                    """() => ({
                      bodyHasWebxClass: Boolean(document.body && document.body.className.includes('webx')),
                      hasInjectedAttr: Boolean(document.querySelector('[data-wxh-injected]')),
                    })"""
                )
                assert dom_check["bodyHasWebxClass"] is False and dom_check["hasInjectedAttr"] is False

                # Esc removes all visuals cleanly
                page.keyboard.press("Escape")
                page.wait_for_timeout(200)
                st_esc = _overlay_call(page, "getExplainCinemaStatus")
                assert st_esc and st_esc.get("active") is False, f"Esc did not close Cinema dock: {st_esc}"
                assert st_esc.get("spotlightMounted") is False, f"Esc did not clear Spotlight: {st_esc}"

                print(json.dumps({
                    "ok": True,
                    "closed_shadow_dom": True,
                    "dom_untouched": True,
                    "spotlight_mounted": True,
                    "beat_advanced": True,
                    "cleared_on_esc": True,
                }))
                ctx.close()
        return 0
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    raise SystemExit(main())
