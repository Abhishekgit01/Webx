#!/usr/bin/env python3
"""Generate highlighted review screenshots for benchmarks/compare_truth.yaml (Verification B).

Never writes truth values—captures highlighted screenshots so the user can
confirm each true price by eye.
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from webx.browser import BrowserSession
from webx.config import load_settings
from webx.skills import dismiss_consent

TRUTH_YAML = ROOT / "benchmarks" / "compare_truth.yaml"
SHOTS_DIR = ROOT / "benchmarks" / "review_shots"
REVIEW_MD = ROOT / "benchmarks" / "compare_review.md"


def main() -> int:
    data = yaml.safe_load(TRUTH_YAML.read_text(encoding="utf-8"))
    pages = data.get("pages", [])
    SHOTS_DIR.mkdir(parents=True, exist_ok=True)
    settings = load_settings(headless=True, pace=0, slow_mo=0, audio=False)

    lines = [
        "# Ground-Truth Review Sheet (Step 1 · Verification B)",
        "",
        "Inspect each screenshot below and fill `truth_price` / `truth_currency` in `benchmarks/compare_truth.yaml`.",
        "",
        "| # | Site | Title | URL | Screenshot |",
        "| ---: | --- | --- | --- | --- |",
    ]

    with BrowserSession(settings) as session:
        for entry in pages:
            idx = entry["id"]
            site = entry["site"]
            title = entry["title"]
            url = entry["url"]
            shot_path = SHOTS_DIR / f"{idx:02d}-{site.lower().replace(' ', '-').replace('.', '')}.png"
            page = session.context.new_page()
            try:
                page.goto(url, wait_until="domcontentloaded", timeout=15000)
                page.wait_for_timeout(1500)
                dismiss_consent(page, settings)
                # Highlight the first visible price-looking element for human eye verification
                page.evaluate("""() => {
                  const sels = ["[class*='current-price' i]", ".price_color", ".price-container", ".product-information span span", ".price", "[itemprop='price']"];
                  for (const s of sels) {
                    const el = document.querySelector(s);
                    if (el && el.offsetParent !== null) {
                      el.scrollIntoView({block: 'center', behavior: 'instant'});
                      el.style.outline = '4px solid #f59e0b';
                      el.style.outlineOffset = '4px';
                      break;
                    }
                  }
                }""")
                page.wait_for_timeout(200)
                page.screenshot(path=str(shot_path), full_page=False)
                print(f"[{idx}/{len(pages)}] Saved {shot_path.name}")
            except Exception as exc:
                print(f"[{idx}/{len(pages)}] ERROR on {url}: {str(exc)[:100]}")
            finally:
                page.close()
            rel = f"review_shots/{shot_path.name}"
            lines.append(f"| {idx} | {site} | {title} | {url} | [{shot_path.name}]({rel}) |")
            time.sleep(1.0)

    REVIEW_MD.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"\nWrote {REVIEW_MD}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
