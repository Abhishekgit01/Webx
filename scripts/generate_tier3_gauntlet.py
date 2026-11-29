#!/usr/bin/env python3
"""Generate Tier 3 gauntlet screenshots and blank truth sheet (benchmarks/tier3_gauntlet_truth.csv)."""

from __future__ import annotations

import csv
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from webx.browser import BrowserSession
from webx.config import load_settings
from webx.skills import dismiss_consent

GAUNTLET_YAML = ROOT / "benchmarks" / "tier3_gauntlet.yaml"
SHOTS_DIR = ROOT / "benchmarks" / "tier3_shots"
OUT_CSV = ROOT / "benchmarks" / "tier3_gauntlet_truth.csv"


def main() -> int:
    pages = yaml.safe_load(GAUNTLET_YAML.read_text(encoding="utf-8")).get("pages", [])
    SHOTS_DIR.mkdir(parents=True, exist_ok=True)
    settings = load_settings(headless=True, pace=0, slow_mo=0, audio=False)

    with OUT_CSV.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh)
        writer.writerow(["id", "site", "name", "url", "screenshot_path", "truth_price", "truth_currency"])
        with BrowserSession(settings) as session:
            for item in pages:
                shot = SHOTS_DIR / f"{item['id']:02d}-{item['site'].lower().replace(' ', '-')}.png"
                page = session.context.new_page()
                try:
                    page.goto(item["url"], wait_until="domcontentloaded", timeout=15000)
                    page.wait_for_timeout(1400)
                    dismiss_consent(page, settings)
                    page.screenshot(path=str(shot), full_page=False)
                finally:
                    page.close()
                writer.writerow([item["id"], item["site"], item["name"], item["url"], f"benchmarks/tier3_shots/{shot.name}", "", ""])
                print(f"[{item['id']}/{len(pages)}] Saved {shot.name}")
    print(f"Wrote {OUT_CSV}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
