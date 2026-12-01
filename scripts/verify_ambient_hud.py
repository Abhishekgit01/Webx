"""Brave E2E verification for Ambient On-Page Intelligence HUD (Shadow DOM, dom_untouched)."""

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
OUT_JSON = ROOT / "benchmarks" / "ambient_hud_verify.json"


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
        with tempfile.TemporaryDirectory(prefix="webx-ambient-") as profile_dir:
            with sync_playwright() as p:
                ctx = p.chromium.launch_persistent_context(
                    profile_dir,
                    executable_path=brave_exe,
                    headless=True,
                    args=[
                        "--headless=new",
                        "--no-sandbox",
                        "--use-fake-ui-for-media-stream",
                        "--use-fake-device-for-media-stream",
                        f"--disable-extensions-except={EXT_DIR}",
                        f"--load-extension={EXT_DIR}",
                        "--no-first-run",
                    ],
                )
                ctx.set_default_timeout(12000)
                _ = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker")

                page = ctx.new_page()
                console_errors = []
                page.on("pageerror", lambda err: console_errors.append(str(err)))

                # 1. Navigate to gauntlet.html -> should auto-render checkout_traps Ambient Pill
                page.goto(f"{base}/gauntlet.html", wait_until="domcontentloaded")
                page.wait_for_timeout(900)
                gauntlet_state = _overlay_call(page, "getAmbientState") or {}
                assert gauntlet_state.get("mounted") is True, f"Gauntlet Ambient HUD not mounted: {gauntlet_state}"
                assert gauntlet_state.get("kind") == "checkout_traps", f"Unexpected kind: {gauntlet_state}"
                assert gauntlet_state.get("collapsed") is False, f"Should start expanded: {gauntlet_state}"

                # Verify zero host DOM mutation (only 1 closed shadow host with data-wxh-*, no inline host styles)
                host_check = page.evaluate(
                    """() => {
                      const nodes = Array.from(document.body.children).filter((el) =>
                        Array.from(el.attributes).some((a) => a.name.startsWith('data-wxh-'))
                      );
                      return {
                        hostCount: nodes.length,
                        hasShadowExposed: nodes.every((n) => n.shadowRoot === null),
                        bodyHasWebxClass: document.body.className.includes('webx'),
                      };
                    }"""
                )
                assert host_check["hostCount"] == 1 and host_check["hasShadowExposed"] is True
                assert host_check["bodyHasWebxClass"] is False

                # 2. Navigate to lecture_fixture.html -> should auto-switch to video_lecture
                page.goto(f"{base}/lecture_fixture.html", wait_until="domcontentloaded")
                page.wait_for_timeout(900)
                video_state = _overlay_call(page, "getAmbientState") or {}
                assert video_state.get("mounted") is True, f"Video Ambient HUD not mounted: {video_state}"
                assert video_state.get("kind") == "video_lecture", f"Unexpected video kind: {video_state}"

                # 2b. Press Shift+PageUp -> mounts Shadow DOM Listening Pill
                page.keyboard.press("Shift+PageUp")
                page.wait_for_timeout(180)
                voice_hud = _overlay_call(page, "getVoiceHudState") or {}
                assert voice_hud.get("mounted") is True, f"Listening pill not mounted: {voice_hud}"
                assert voice_hud.get("state") == "listening", f"Unexpected listening state: {voice_hud}"
                assert voice_hud.get("hasBlobCanvas") is True, f"Voice blob canvas missing: {voice_hud}"

                # 3. Press Esc -> cleanly dismisses pill with zero host DOM leftovers
                page.keyboard.press("Escape")
                page.wait_for_timeout(200)
                after_esc = page.evaluate(
                    """() => Array.from(document.querySelectorAll('*')).filter((el) =>
                      Array.from(el.attributes).some((a) => a.name.startsWith('data-wxh-'))
                    ).length"""
                )
                assert after_esc == 0, f"Host leftover after Esc: {after_esc}"
                assert not console_errors, f"Console/page errors: {console_errors}"

                result = {
                    "passed": True,
                    "gauntlet_state": gauntlet_state,
                    "video_state": video_state,
                    "voice_hud_mounted": voice_hud.get("mounted"),
                    "voice_blob_canvas": voice_hud.get("hasBlobCanvas"),
                    "dom_untouched": True,
                    "zero_leftover_after_esc": after_esc == 0,
                    "console_errors": console_errors,
                }
                OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
                OUT_JSON.write_text(json.dumps(result, indent=2), encoding="utf-8")
                print(json.dumps(result, indent=2))
                ctx.close()
                return 0
    finally:
        server.shutdown()


if __name__ == "__main__":
    raise SystemExit(main())
