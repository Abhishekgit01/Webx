"""Brave E2E verification for Smart Cross-Website Compare Tabs Modal (Closed Shadow DOM, dom_untouched, Esc close)."""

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

    sample_compare = {
        "ok": True,
        "detected_category": "Washing Machines",
        "follow_up_question": "Prioritize 5-star electricity savings or lowest upfront price?",
        "suggested_chips": [
            {"id": "best_overall", "label": "Best Overall"},
            {"id": "energy_efficiency", "label": "5-Star Energy"},
            {"id": "lowest_cost", "label": "Lowest Cost"},
        ],
        "tabCandidates": [
            {"tabId": 1, "site": "Flipkart", "title": "LG 7kg 5 Star", "selected": True},
            {"tabId": 2, "site": "Amazon.in", "title": "Bosch 7kg 5 Star", "selected": True},
        ],
        "rankings": [
            {
                "rank": 1,
                "tabId": 1,
                "site": "Flipkart",
                "title": "LG 7 kg 5 Star Inverter Front Load",
                "price": "₹24,990",
                "rating": 4.4,
                "review_count": 4200,
                "score": 91,
                "badge": "🏆 Best Overall",
                "why_it_wins": ["Rated 4.4/5 across 4,200 reviews", "5-Star energy rating"],
                "tradeoffs": "Check seller return window before checkout",
                "best_for": "Best for families wanting low electricity bills",
            },
            {
                "rank": 2,
                "tabId": 2,
                "site": "Amazon.in",
                "title": "Bosch 7 kg 5 Star Front Load",
                "price": "₹28,990",
                "rating": 4.5,
                "review_count": 1800,
                "score": 85,
                "badge": "🥈 Best Runner-Up",
                "why_it_wins": ["Rated 4.5/5 across 1,800 reviews", "10-year motor warranty"],
                "tradeoffs": "Costs ₹4,000 more upfront",
                "best_for": "Best if you want maximum build durability",
            },
        ],
        "spec_matrix": [
            {"label": "Price", "values": [{"tabId": 1, "value": "₹24,990", "is_winner": True}, {"tabId": 2, "value": "₹28,990", "is_winner": False}]},
        ],
        "verdict_spoken": "Flipkart wins at 91 out of 100 for ₹24,990.",
    }

    try:
        with tempfile.TemporaryDirectory(prefix="webx-compare-") as profile_dir:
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

                rendered = _overlay_call(page, "renderCompareData", sample_compare)
                assert rendered is True, f"Failed to render compare modal: {rendered}"
                page.wait_for_timeout(200)

                status = _overlay_call(page, "getCompareStatus")
                assert status and status.get("open") is True, f"Compare modal not open: {status}"
                assert status.get("hostCount") == 1, f"Expected 1 compare host: {status}"
                assert status.get("shadowOpen") is False, f"Expected closed ShadowRoot: {status}"

                # Esc closes the modal cleanly
                page.keyboard.press("Escape")
                page.wait_for_timeout(200)
                after_esc = _overlay_call(page, "getCompareStatus")
                assert after_esc and after_esc.get("open") is False, f"Esc did not close modal: {after_esc}"

                print(json.dumps({
                    "ok": True,
                    "closed_shadow_dom": True,
                    "opened": status["open"],
                    "closed_on_esc": not after_esc["open"],
                }))
                ctx.close()
        return 0
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    raise SystemExit(main())
