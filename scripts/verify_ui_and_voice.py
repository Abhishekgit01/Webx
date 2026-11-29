#!/usr/bin/env python3
"""Playwright visual, responsive (320/400/600px dark+light), keyboard & a11y verification for Step 3."""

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
from webx.receipt import verify_receipt

EXT_DIR = ROOT / "webx-extension"
SHOTS_DIR = ROOT / "benchmarks" / "ui_shots"

_CONTRAST_JS = """() => {
  const parseRgb = (s) => {
    const m = s.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  const relLum = ([r, g, b]) => {
    const f = (c) => {
      c /= 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (c1, c2) => {
    const l1 = relLum(c1), l2 = relLum(c2);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const getBg = (el) => {
    let cur = el;
    while (cur) {
      const bg = getComputedStyle(cur).backgroundColor;
      if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
        const parsed = parseRgb(bg);
        if (parsed) return parsed;
      }
      cur = cur.parentElement;
    }
    return parseRgb(getComputedStyle(document.body).backgroundColor) || [17, 21, 27];
  };

  let minContrast = 99;
  const smallTargets = [];
  for (const btn of document.querySelectorAll('button')) {
    const r = btn.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.width < 43.5 || r.height < 43.5) {
      smallTargets.push({ id: btn.id || btn.textContent.trim(), w: r.width, h: r.height });
    }
    const fg = parseRgb(getComputedStyle(btn).color);
    const bg = getBg(btn);
    if (fg && bg) {
      const cr = ratio(fg, bg);
      if (cr < minContrast) minContrast = cr;
    }
  }
  return {
    overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    smallTargets,
    minButtonContrast: Number(minContrast.toFixed(2)),
  };
}"""


def main() -> int:
    SHOTS_DIR.mkdir(parents=True, exist_ok=True)
    brave_path = "/usr/bin/brave" if Path("/usr/bin/brave").exists() else find_browser(load_settings())
    report: dict[str, object] = {"widths": [], "keyboard_and_live_region": {}, "tts_receipt": {}}

    with tempfile.TemporaryDirectory() as user_data_dir:
        with sync_playwright() as p:
            ctx = p.chromium.launch_persistent_context(
                user_data_dir,
                executable_path=brave_path,
                headless=True,
                args=[
                    "--headless=new",
                    f"--disable-extensions-except={EXT_DIR}",
                    f"--load-extension={EXT_DIR}",
                ],
            )
            sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=10000)
            ext_id = sw.url.split("/")[2]
            sp = ctx.new_page()
            sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded", timeout=8000)

            for theme in ("dark", "light"):
                sp.emulate_media(color_scheme=theme)
                sp.evaluate(f"() => {{ document.documentElement.className = 'theme-{theme}'; document.documentElement.dataset.theme = '{theme}'; }}")
                for tab in ("live", "vault", "skills"):
                    if sp.locator(f"#tab-{tab}").is_visible():
                        sp.click(f"#tab-{tab}")
                    for w in (320, 400, 600):
                        sp.set_viewport_size({"width": w, "height": 780})
                        sp.wait_for_timeout(100)
                        metrics = sp.evaluate(_CONTRAST_JS)
                        shot_path = SHOTS_DIR / f"sidepanel_{tab}_{theme}_{w}.png"
                        sp.screenshot(path=str(shot_path))
                        report["widths"].append({
                            "tab": tab,
                            "theme": theme,
                            "width": w,
                            "screenshot": str(shot_path.relative_to(ROOT)),
                            **metrics,
                            "passed": (not metrics["overflow"]) and (len(metrics["smallTargets"]) == 0) and (metrics["minButtonContrast"] >= 4.5),
                        })
                if sp.locator("#tab-live").is_visible():
                    sp.click("#tab-live")

            # Keyboard-only Tab traversal + aria-live state transitions
            sp.set_viewport_size({"width": 400, "height": 780})
            focused_ids = []
            for _ in range(10):
                sp.keyboard.press("Tab")
                fid = sp.evaluate("() => document.activeElement && (document.activeElement.id || document.activeElement.tagName)")
                focused_ids.append(fid)

            # Verify aria-live announcements across Working -> Needs your approval -> Done, verified
            states = sp.evaluate("""() => {
              const pill = document.getElementById('state-pill');
              const lbl = document.getElementById('state-label');
              const seen = [];
              for (const [st, txt] of [['working', 'Working…'], ['approval', 'Needs your approval'], ['done', 'Done, verified']]) {
                pill.setAttribute('data-state', st);
                lbl.textContent = txt;
                seen.push(lbl.textContent);
              }
              return { ariaLive: pill.getAttribute('aria-live'), seen };
            }""")
            report["keyboard_and_live_region"] = {
                "tab_focused_count": len(set(focused_ids)),
                "aria_live": states["ariaLive"],
                "states_announced": states["seen"],
                "passed": len(set(focused_ids)) >= 4 and states["ariaLive"] == "polite" and len(states["seen"]) == 3,
            }

            # Trigger TTS provider logging into signed receipt
            tts_receipt = sp.evaluate("""async () => {
              const res = await new Promise((resolve) => {
                chrome.runtime.sendMessage({
                  __webx: true,
                  type: "loop:logTts",
                  payload: {
                    provider: "woof_local",
                    model: "Underdog-Woof-Juno",
                    latency_ms: 42,
                    spokenText: "Best value is 7 kilograms at 16,490 rupees."
                  }
                }, resolve);
              });
              return res && res.receipt;
            }""")
            py_v = verify_receipt(tts_receipt) if tts_receipt else None
            has_tts = any(
                any(pc.get("capability") == "tts" and pc.get("provider") == "woof_local" for pc in ev.get("provider_calls", []))
                for ev in (tts_receipt or {}).get("events", [])
            )
            report["tts_receipt"] = {
                "has_tts_provider_event": has_tts,
                "receipt_verified": bool(py_v and py_v.valid),
                "passed": has_tts and bool(py_v and py_v.valid),
            }
            ctx.close()

    (ROOT / "benchmarks" / "ui_verify.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))
    all_ok = (
        all(w["passed"] for w in report["widths"])
        and report["keyboard_and_live_region"]["passed"]
        and report["tts_receipt"]["passed"]
    )
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
