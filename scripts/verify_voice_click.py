#!/usr/bin/env python3
"""Playwright E2E verification for Universal Hands-Free Voice Click & Set-of-Mark Badges."""

from __future__ import annotations

import json
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from webx.browser import find_browser
from webx.config import load_settings


def main() -> int:
    policy_js = (ROOT / "webx-extension" / "policy.js").read_text(encoding="utf-8")
    lens_js = (ROOT / "webx-extension" / "lens_canvas.js").read_text(encoding="utf-8")
    vc_js = (ROOT / "webx-extension" / "voice_clicker.js").read_text(encoding="utf-8")

    html = """<!doctype html><html><body style="padding:24px;font-family:sans-serif;">
      <a href="#home">Home</a>
      <button id="btn2" onclick="window.__clicked2 = (window.__clicked2 || 0) + 1">Add to Cart</button>
      <button id="btn3" onclick="window.__clicked3 = (window.__clicked3 || 0) + 1">Add to Cart</button>
      <input id="q" type="search" placeholder="Search catalog" />
      <input id="note" type="text" placeholder="Order note" />
      <button id="pay" onclick="window.__paid = true">Pay</button>
    </body></html>"""

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=find_browser(load_settings()), headless=True)
        try:
            page = browser.new_page(viewport={"width": 1000, "height": 700})
            page.set_content(html)
            page.add_script_tag(content=policy_js)
            page.add_script_tag(content=lens_js)
            page.add_script_tag(content=vc_js)

            out = page.evaluate("""async () => {
              const vc = window.__webxVoiceClicker;
              const lc = window.__webxLensCanvas;
              const shown = vc.showClickNumbers();
              const state1 = lc.getState();

              // Ambiguous click -> clarify with candidateIds, then bare "2" executes & auto-hides
              const ambigClick = await vc.resolveAndClick("click Add to Cart");
              const visDuringClickClarify = vc.isNumbersVisible();
              const chosenClick = vc.executeClarificationChoice(2, { mode: "click" });
              const visAfterClickClarify = vc.isNumbersVisible();

              // Ambiguous/unknown type -> clarify preserving text, then bare "5" types & auto-hides
              const ambigType = vc.typeIntoTarget("hello world", "secret box", false);
              const visDuringTypeClarify = vc.isNumbersVisible();
              const chosenType = vc.executeClarificationChoice(5, { mode: "type", text: ambigType.text, submit: false });
              const visAfterTypeClarify = vc.isNumbersVisible();

              const typed = vc.typeIntoTarget("wireless mouse", "Search catalog", false);
              const payRes = await vc.resolveAndClick("click Pay");
              return {
                shown,
                dom_untouched: state1.dom_untouched,
                closedShadow: state1.closedShadow,
                ambigClick,
                visDuringClickClarify,
                chosenClick,
                visAfterClickClarify,
                clicked2Count: window.__clicked2 || 0,
                ambigType,
                visDuringTypeClarify,
                chosenType,
                visAfterTypeClarify,
                noteVal: document.getElementById("note").value,
                typed,
                inputVal: document.getElementById("q").value,
                payRes,
                paid: Boolean(window.__paid),
              };
            }""")
            assert out["shown"]["ok"] is True and out["shown"]["count"] >= 5
            assert out["dom_untouched"] is True and out["closedShadow"] is True
            assert out["ambigClick"]["clarify"] is True and out["visDuringClickClarify"] is True
            assert out["chosenClick"]["ok"] is True and out["clicked2Count"] == 1
            assert out["visAfterClickClarify"] is False
            assert out["ambigType"]["clarify"] is True and out["ambigType"]["pending_mode"] == "type"
            assert out["visDuringTypeClarify"] is True
            assert out["chosenType"]["ok"] is True and out["noteVal"] == "hello world"
            assert out["visAfterTypeClarify"] is False
            assert out["typed"]["ok"] is True and out["inputVal"] == "wireless mouse"
            assert out["payRes"]["ok"] is False and out["payRes"]["blockedByPolicy"] is True
            assert out["paid"] is False
            print(json.dumps({"ok": True, "marks": out["shown"]["count"], "clarify_click": True, "clarify_type": True, "dom_untouched": True, "closed_shadow": True, "policy_blocked": True}))
            return 0
        finally:
            browser.close()


if __name__ == "__main__":
    raise SystemExit(main())
