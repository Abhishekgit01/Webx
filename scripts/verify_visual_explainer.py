"""Brave E2E verification for Webx Live Visual Explainer: SVG diagram, hotspots, slider, 360px & receipt."""

from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from webx.browser import find_browser
from webx.config import load_settings

EXT_DIR = ROOT / "webx-extension"
OUT_JSON = ROOT / "benchmarks" / "visual_explainer_verify.json"


def main() -> int:
    stage_src = (EXT_DIR / "explainer_stage.js").read_text(encoding="utf-8")
    assert "innerHTML" not in stage_src, "Forbidden innerHTML in explainer_stage.js"
    assert "eval(" not in stage_src, "Forbidden eval in explainer_stage.js"
    assert "new Function" not in stage_src, "Forbidden Function constructor in explainer_stage.js"

    settings = load_settings()
    brave_exe = "/usr/bin/brave" if Path("/usr/bin/brave").exists() else str(find_browser(settings))

    with tempfile.TemporaryDirectory(prefix="webx-explainer-") as profile_dir:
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

            # Force deterministic instant fallback in E2E so venue Wi-Fi / LLM cold-start never flakes
            ctx.route("http://127.0.0.1:8766/visual_explain", lambda route: route.abort())

            sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker")
            ext_id = sw.url.split("/")[2]

            sp = ctx.new_page()
            sp.set_viewport_size({"width": 360, "height": 760})
            sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
            sp.wait_for_timeout(450)

            sp.fill("#command-input", "What is a black hole?")
            sp.press("#command-input", "Enter")
            sp.wait_for_selector("#explainer-stage-card .wx-explainer-svg", timeout=8000)

            pin_count = sp.locator("#explainer-stage-card .wx-explainer-pin").count()
            assert pin_count == 3, f"Expected 3 hotspot pins, got {pin_count}"

            radius_before = sp.locator("#explainer-stage-card [data-eh-radius]").get_attribute("data-eh-radius")
            readout_before = sp.locator('[data-testid="explainer-slider-readout"]').inner_text()

            sp.eval_on_selector(
                "#explainer-stage-card input.wx-explainer-slider",
                "el => { el.value = '40'; el.dispatchEvent(new Event('input', { bubbles: true })); }",
            )
            sp.wait_for_timeout(150)
            radius_after = sp.locator("#explainer-stage-card [data-eh-radius]").get_attribute("data-eh-radius")
            readout_after = sp.locator('[data-testid="explainer-slider-readout"]').inner_text()
            assert radius_before != radius_after, f"Expected SVG radius update, got {radius_before} -> {radius_after}"

            # Click hotspot pin #3 (Relativistic Jet)
            sp.click('#explainer-stage-card .wx-explainer-pin[data-hotspot-id="3"]')
            sp.wait_for_timeout(150)
            callout_title = sp.locator("#explainer-stage-card .wx-explainer-callout-title").inner_text()
            assert "Relativistic Jet" in callout_title, f"Expected Relativistic Jet callout, got {callout_title}"

            # Submit follow-up and verify "You asked:" pill + response renders
            sp.fill("#explainer-stage-card .wx-explainer-followup-input", "Why does mass expand the radius?")
            sp.click("#explainer-stage-card .wx-explainer-followup-btn")
            sp.wait_for_selector('#explainer-stage-card [data-testid="explainer-asked-pill"]', timeout=8000)
            asked_text = sp.locator('#explainer-stage-card [data-testid="explainer-asked-pill"]').inner_text()
            assert "Why does mass expand the radius?" in asked_text, f"Expected asked pill, got {asked_text}"

            # Layout + >=44px target check at 360px
            layout = sp.evaluate(
                """() => {
                    const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
                    const btns = [...document.querySelectorAll('#explainer-stage-card button, #explainer-stage-card input')];
                    const small = btns.filter(b => {
                        const r = b.getBoundingClientRect();
                        return r.width > 0 && r.height > 0 && (r.width < 44 || r.height < 44);
                    }).map(b => b.textContent || b.className);
                    return { overflow, small };
                }"""
            )
            assert not layout["overflow"], "Horizontal overflow at 360px"
            assert not layout["small"], f"Controls smaller than 44px: {layout['small']}"

            # Receipt verification
            sig_status = sp.locator("#receipt-sig-status").inner_text()
            assert "valid" in sig_status.lower(), f"Expected valid Ed25519 signature, got {sig_status}"

            state_res = sp.evaluate(
                """() => new Promise(resolve => {
                    chrome.runtime.sendMessage({ __webx: true, type: 'loop:exportReceipt', payload: {} }, resolve);
                })"""
            )
            events = ((state_res or {}).get("receipt") or {}).get("events") or []
            actions = [e.get("action") for e in events]
            assert "visual_explainer" in actions, f"Expected visual_explainer in receipt actions, got {actions}"

            report = {
                "passed": True,
                "pin_count": pin_count,
                "radius_before": radius_before,
                "radius_after": radius_after,
                "readout_before": readout_before,
                "readout_after": readout_after,
                "callout_title": callout_title,
                "overflow_at_360": layout["overflow"],
                "small_controls": layout["small"],
                "zero_innerHTML_and_eval": True,
                "receipt_actions": actions,
            }
            OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
            OUT_JSON.write_text(json.dumps(report, indent=2), encoding="utf-8")
            print(json.dumps(report, indent=2))
            ctx.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
