#!/usr/bin/env python3
"""Playwright E2E verification for Narrated Live Diagrams & Terms Timeline."""

from __future__ import annotations

import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from playwright.sync_api import sync_playwright

from webx.browser import find_browser
from webx.config import Settings

EXT_DIR = ROOT / "webx-extension"

TERMS_HTML = (
    "<!doctype html><html><body>"
    "<h1>Creative Plan Offer Terms</h1>"
    "<p>Start with a 7-day free trial. Introductory rate is ₹398.99/mo for the first year.</p>"
    "<p>After the offer term, your plan will automatically renew at ₹699.01/mo.</p>"
    "<p>12-month commitment applies; cancellation fee applies after 14 days.</p>"
    "</body></html>"
)


def main() -> int:
    browser_exe = "/usr/bin/brave" if Path("/usr/bin/brave").exists() else str(find_browser(Settings()))
    with tempfile.TemporaryDirectory() as user_data_dir:
        with sync_playwright() as p:
            context = p.chromium.launch_persistent_context(
                user_data_dir=user_data_dir,
                executable_path=browser_exe,
                headless=True,
                args=[
                    "--headless=new",
                    "--no-sandbox",
                    "--disable-gpu",
                    "--no-first-run",
                    f"--disable-extensions-except={EXT_DIR}",
                    f"--load-extension={EXT_DIR}",
                ],
                accept_downloads=False,
                permissions=[],
            )
            try:
                sw = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
                page = context.new_page()
                # Stop bridge to verify offline fallback diagram works
                page.route("http://127.0.0.1:8766/**", lambda route: route.abort())
                page.route(
                    "https://adobe-terms.example.test/**",
                    lambda route: route.fulfill(status=200, content_type="text/html", body=TERMS_HTML),
                )
                page.goto("https://adobe-terms.example.test/offer", wait_until="domcontentloaded", timeout=8000)
                page.wait_for_timeout(600)

                res = sw.evaluate(
                    """async () => {
                      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
                      const [{ result }] = await chrome.scripting.executeScript({
                        target: { tabId: tabs[0].id },
                        func: async () => {
                          const nd = window.__webxNarratedDiagram;
                          const lc = window.__webxLensCanvas;
                          if (!nd || !lc) return { ok: false };
                          const openRes = await nd.openFromPage("terms_timeline", { lang: "en" });
                          const st1 = nd.getState();
                          const gen1 = st1.speechGenerationId;
                          nd.nextBeat();
                          const st2 = nd.getState();
                          const located = nd.findAndLocateQuote("automatically renew");
                          const lcState = lc.getState();
                          return { ok: true, openRes, st1, st2, gen1, located, lcState };
                        },
                      });
                      return result;
                    }"""
                )
                assert res["ok"] and res["openRes"]["ok"], f"Diagram failed to open: {res}"
                assert res["lcState"]["mounted"] is True
                assert res["lcState"]["closedShadow"] is True
                assert res["lcState"]["dom_untouched"] is True
                assert res["st2"]["beatIndex"] == 1
                assert res["st2"]["speechGenerationId"] > res["gen1"], "Next beat must advance speechGenerationId"
                assert res["located"] is True, "Locate on Page should find quote"

                # Esc removes every Webx element
                page.keyboard.press("Escape")
                page.wait_for_timeout(200)
                after_esc = sw.evaluate(
                    """async () => {
                      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
                      const [{ result }] = await chrome.scripting.executeScript({
                        target: { tabId: tabs[0].id },
                        func: () => window.__webxLensCanvas ? window.__webxLensCanvas._debugCount() : -1,
                      });
                      return result;
                    }"""
                )
                assert after_esc == 0, f"Expected 0 Webx elements after Esc, got {after_esc}"
                page.close()
            finally:
                context.close()

    print("verify_narrated_diagram.py PASSED")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
