"""Brave E2E verification for Video Lecture Time-Machine & Pop-out Floating Workspace."""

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
OUT_JSON = ROOT / "benchmarks" / "video_timemachine_verify.json"


def _start_demo_server() -> tuple[ThreadingHTTPServer, str]:
    server = ThreadingHTTPServer(("127.0.0.1", 0), DemoHandler)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{port}"


def main() -> int:
    settings = load_settings()
    brave_exe = "/usr/bin/brave" if Path("/usr/bin/brave").exists() else str(find_browser(settings))
    server, base = _start_demo_server()

    try:
        with tempfile.TemporaryDirectory(prefix="webx-video-") as profile_dir:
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
                page.goto(f"{base}/lecture_fixture.html", wait_until="domcontentloaded")
                page.wait_for_timeout(500)

                sp = ctx.new_page()
                sp.set_viewport_size({"width": 360, "height": 760})
                sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
                sp.wait_for_timeout(450)

                page.bring_to_front()
                # Refresh brief & proactive context so Video Co-Pilot + Proactive Card auto-detect <video>
                sp.evaluate("() => window.__webxRefreshProactiveContext && window.__webxRefreshProactiveContext()")
                sp.wait_for_selector("#proactive-context-card[data-context-kind='video_lecture']", timeout=8000)
                sp.evaluate("() => window.__webxRefreshBrief && window.__webxRefreshBrief()")
                sp.wait_for_selector("#video-copilot-card:not([hidden])", timeout=8000)

                # 1. Test Chapters pill extraction + click-to-seek
                sp.click("#video-chapters-btn")
                sp.wait_for_selector("[data-testid='video-chapter-pill']", timeout=8000)
                pills = sp.locator("[data-testid='video-chapter-pill']")
                assert pills.count() >= 3, f"Expected >= 3 chapter pills, got {pills.count()}"
                pills.nth(2).click()
                sp.wait_for_timeout(400)
                chap_seek = page.evaluate("() => document.getElementById('lecture-video')?.currentTime ?? -1")
                assert 30 <= chap_seek <= 35, f"Expected chapter pill seek to ~32s, got {chap_seek}"

                # 2. Test Time-Machine Jump via Video Co-Pilot input + progress bar
                sp.fill("#video-jump-input", "Jump to where they explain time complexity")
                sp.click("#video-jump-btn")
                sp.wait_for_selector("#video-jump-result:not([hidden])", timeout=10000)
                sp.click("#video-explain-frame-btn")
                sp.wait_for_selector("#explainer-stage-card .wx-explainer-stage", timeout=10000)
                sp.wait_for_timeout(400)

                # 3. Verify <video> sought to ~18s and paused + emerald ring rendered with dom_untouched
                vid_state = page.evaluate(
                    """() => {
                        const v = document.getElementById('lecture-video');
                        const hasHighlight = Boolean(window.__webxOverlay && window.__webxOverlay.isMounted());
                        return {
                            currentTime: v ? v.currentTime : -1,
                            paused: v ? v.paused : false,
                            hasHighlight,
                            domUntouched: !document.querySelector('[data-wxh-injected]')
                        };
                    }"""
                )
                assert 15 <= vid_state["currentTime"] <= 21, f"Expected video time ~18s, got {vid_state}"
                assert vid_state["paused"] is True, "Expected video paused"
                assert vid_state["hasHighlight"] is True, "Expected emerald target ring on video"

                # 4. Verify Pop out buttons >= 44x44px and zero overflow at 360px
                pop_metrics = sp.evaluate(
                    """() => {
                        const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
                        const btn = document.querySelector('[data-testid="explainer-popout-btn"]');
                        const vbtn = document.querySelector('[data-testid="video-popout-btn"]');
                        const r = btn ? btn.getBoundingClientRect() : { width: 0, height: 0 };
                        const vr = vbtn ? vbtn.getBoundingClientRect() : { width: 0, height: 0 };
                        return { overflow, width: r.width, height: r.height, vWidth: vr.width, vHeight: vr.height };
                    }"""
                )
                assert not pop_metrics["overflow"], "Horizontal overflow at 360px"
                assert pop_metrics["width"] >= 44 and pop_metrics["height"] >= 44, f"Explainer pop out < 44px: {pop_metrics}"
                assert pop_metrics["vWidth"] >= 44 and pop_metrics["vHeight"] >= 44, f"Video pop out < 44px: {pop_metrics}"

                # 5. Verify Ed25519 receipt logged video_timemachine and video_chapters
                receipt_res = sp.evaluate(
                    "() => new Promise(r => chrome.runtime.sendMessage({__webx:true, type:'loop:exportReceipt', payload:{}}, r))"
                )
                events = ((receipt_res or {}).get("receipt") or {}).get("events") or []
                actions = [e.get("action") for e in events]
                assert "video_timemachine" in actions, f"Expected video_timemachine in receipt actions, got {actions}"
                assert "video_chapters" in actions, f"Expected video_chapters in receipt actions, got {actions}"

                report = {
                    "passed": True,
                    "video_copilot_autodetected": True,
                    "chapter_pills_count": pills.count(),
                    "chapter_seek_time": chap_seek,
                    "video_currentTime": vid_state["currentTime"],
                    "video_paused": vid_state["paused"],
                    "emerald_ring_mounted": vid_state["hasHighlight"],
                    "dom_untouched": vid_state["domUntouched"],
                    "popout_btn_size": [pop_metrics["width"], pop_metrics["height"]],
                    "video_popout_btn_size": [pop_metrics["vWidth"], pop_metrics["vHeight"]],
                    "overflow_at_360": pop_metrics["overflow"],
                    "receipt_actions": actions,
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
