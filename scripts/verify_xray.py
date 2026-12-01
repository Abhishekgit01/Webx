"""Brave E2E verification for Live Adversarial X-Ray (Closed Shadow DOM, dom_untouched, Esc clear)."""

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

    try:
        with tempfile.TemporaryDirectory(prefix="webx-xray-") as profile_dir:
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
                page.goto(f"{base}/gauntlet.html", wait_until="domcontentloaded", timeout=15000)
                page.wait_for_timeout(900)

                body_before = page.evaluate("() => document.body.innerHTML")

                # Trigger Live Adversarial X-Ray
                _overlay_call(page, "runXrayLens")
                page.wait_for_timeout(800)

                status = _overlay_call(page, "getXrayStatus")
                dom_check = page.evaluate(
                    """() => {
                      const lensHosts = document.querySelectorAll('[data-webx-lens-host="true"]');
                      return {
                        lensHostCount: lensHosts.length,
                        shadowOpen: lensHosts.length ? Boolean(lensHosts[0].shadowRoot) : null,
                        bodyHasWebxClass: Boolean(document.body && document.body.className.includes('webx')),
                        hasInjectedAttr: Boolean(document.querySelector('[data-wxh-injected]')),
                      };
                    }"""
                )

                assert status and status.get("mounted") is True, f"Lens canvas not mounted: {status}"
                assert status.get("count", 0) >= 2, f"Expected Red/Amber X-Ray pins on gauntlet.html, got {status}"
                assert dom_check["lensHostCount"] == 1, f"Expected 1 lens host, got {dom_check}"
                assert dom_check["shadowOpen"] is False, f"Expected closed ShadowRoot (shadowRoot === null), got {dom_check}"
                assert dom_check["bodyHasWebxClass"] is False and dom_check["hasInjectedAttr"] is False, f"Host DOM mutated: {dom_check}"

                # Esc must clear all X-Ray pins cleanly
                page.keyboard.press("Escape")
                page.wait_for_timeout(200)
                after_esc = _overlay_call(page, "getXrayStatus")
                assert after_esc and after_esc.get("count", -1) == 0, f"Esc did not clear pins: {after_esc}"

                print(json.dumps({
                    "ok": True,
                    "pins_rendered": status["count"],
                    "pins_after_esc": after_esc["count"],
                    "dom_untouched": True,
                    "closed_shadow_dom": True,
                }))
                ctx.close()
        return 0
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    raise SystemExit(main())
