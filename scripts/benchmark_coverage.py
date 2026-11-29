#!/usr/bin/env python3
"""30-site coverage benchmark across 5 categories for Step 1B Verification B.

Reports per-tier coverage (structured, listing, estimated, unreadable) and
captures highlighted screenshots for the first 12 commerce pages.
"""

from __future__ import annotations

import json
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from webx.browser import BrowserSession
from webx.config import load_settings
from webx.extraction import extract_options
from webx.skills import dismiss_consent

SITES_YAML = ROOT / "benchmarks" / "coverage_sites.yaml"
OUT_JSON = ROOT / "benchmarks" / "coverage_results.json"
OUT_MD = ROOT / "benchmarks" / "coverage_results.md"
SHOTS_DIR = ROOT / "benchmarks" / "coverage_shots"


def main() -> int:
    sites = yaml.safe_load(SITES_YAML.read_text(encoding="utf-8")).get("sites", [])
    SHOTS_DIR.mkdir(parents=True, exist_ok=True)
    settings = load_settings(headless=True, pace=0, slow_mo=0, audio=False)
    results = []
    tier_counts: Counter[str] = Counter()

    with BrowserSession(settings) as session:
        for idx, site in enumerate(sites, start=1):
            url = site["url"]
            cat = site["category"]
            t0 = time.monotonic()
            row = {"id": site["id"], "name": site["name"], "category": cat, "url": url, "tier": "unreadable", "options_count": 0, "sample_price": None, "confidence": "none", "ms": 0, "shot": None}
            page = session.context.new_page()
            try:
                page.goto(url, wait_until="domcontentloaded", timeout=15000)
                page.wait_for_timeout(1200)
                dismiss_consent(page, settings)
                html = page.content()
                out = extract_options(html, url, page=page, router=None)
                row["tier"] = out["tier"]
                row["confidence"] = out["confidence"]
                row["options_count"] = len(out.get("options") or [])
                if out.get("options"):
                    row["sample_price"] = out["options"][0].get("price")
                if idx <= 12:
                    shot = SHOTS_DIR / f"{idx:02d}-{cat}.png"
                    page.screenshot(path=str(shot), full_page=False)
                    row["shot"] = f"coverage_shots/{shot.name}"
            except Exception as exc:
                row["error"] = str(exc)[:120]
            finally:
                page.close()
            row["ms"] = round((time.monotonic() - t0) * 1000)
            tier_counts[row["tier"]] += 1
            results.append(row)
            print(f"[{idx}/{len(sites)}] {site['name']} ({cat}) -> tier={row['tier']} count={row['options_count']} price={row['sample_price']} ({row['ms']}ms)")
            time.sleep(0.8)

    summary = {
        "run_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "total": len(results),
        "tier_counts": dict(tier_counts),
        "results": results,
    }
    OUT_JSON.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")

    lines = [
        "# Step 1B Coverage Benchmark (30 Sites · 5 Categories)",
        "",
        f"- **Run at:** {summary['run_at']}",
        f"- **Tier breakdown:** `structured={tier_counts.get('structured', 0)}`, `listing={tier_counts.get('listing', 0)}`, `estimated={tier_counts.get('estimated', 0)}`, `unreadable={tier_counts.get('unreadable', 0)}`",
        "",
        "| # | Category | Site | Tier | Confidence | Options | Sample Price | Time |",
        "| ---: | --- | --- | --- | --- | ---: | --- | ---: |",
    ]
    for r in results:
        lines.append(
            f"| {r['id']} | {r['category']} | {r['name']} | `{r['tier']}` | {r['confidence']} | {r['options_count']} | {r['sample_price'] or '—'} | {r['ms']}ms |"
        )
    OUT_MD.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"\nWrote {OUT_MD}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
