#!/usr/bin/env python3
"""30-site coverage benchmark (Step 1B-CLOSE):
- Timeout classified as its own failure_category with 1 retry
- Real local ProviderRouter enabled (OLLAMA_MODEL=gemma3:4b by default) so Tier 3 is exercised
- Reports router-off vs router-on numbers side-by-side
- Reports detected_cards vs actual_cards (blank for user confirmation) on listing pages
- Generates benchmarks/truth_review.csv and benchmarks/human_sanity_10.md
"""

from __future__ import annotations

import csv
import json
import os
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
from webx.providers.router import ProviderRouter
from webx.skills import dismiss_consent

SITES_YAML = ROOT / "benchmarks" / "coverage_sites.yaml"
OUT_JSON = ROOT / "benchmarks" / "coverage_results.json"
OUT_MD = ROOT / "benchmarks" / "coverage_results.md"
TRUTH_CSV = ROOT / "benchmarks" / "truth_review.csv"
SANITY_MD = ROOT / "benchmarks" / "human_sanity_10.md"
SHOTS_DIR = ROOT / "benchmarks" / "coverage_shots"

ROUTER_OFF_BASELINE = {"structured": 11, "listing": 8, "estimated": 0, "unreadable": 11, "total": 30}


def main() -> int:
    os.environ.setdefault("OLLAMA_MODEL", "gemma3:4b")
    sites = yaml.safe_load(SITES_YAML.read_text(encoding="utf-8")).get("sites", [])
    SHOTS_DIR.mkdir(parents=True, exist_ok=True)
    settings = load_settings(headless=True, pace=0, slow_mo=0, audio=False)
    router = ProviderRouter(settings=settings)
    results = []
    tier_counts: Counter[str] = Counter()
    failure_counts: Counter[str] = Counter()

    with BrowserSession(settings) as session:
        for idx, site in enumerate(sites, start=1):
            url = site["url"]
            cat = site["category"]
            t0 = time.monotonic()
            row = {
                "id": site["id"],
                "name": site["name"],
                "category": cat,
                "url": url,
                "tier": "unreadable",
                "confidence": "none",
                "method": "none",
                "options_count": 0,
                "actual_cards": None,
                "sample_price": None,
                "failure_category": None,
                "ms": 0,
                "shot": f"benchmarks/coverage_shots/{idx:02d}-{cat}.png",
            }

            for attempt in range(2):  # 1 retry on timeout
                page = session.context.new_page()
                try:
                    page.goto(url, wait_until="domcontentloaded", timeout=15000)
                    page.wait_for_timeout(1200)
                    dismiss_consent(page, settings)
                    html = page.content()
                    out = extract_options(html, url, page=page, router=router)
                    row["tier"] = out["tier"]
                    row["confidence"] = out["confidence"]
                    row["method"] = (out.get("evidence") or {}).get("method") or "none"
                    row["options_count"] = len(out.get("options") or [])
                    if out.get("options"):
                        row["sample_price"] = out["options"][0].get("price")
                    if row["tier"] == "unreadable" and cat != "reference_control":
                        row["failure_category"] = "no_price"
                    shot_path = ROOT / row["shot"]
                    page.screenshot(path=str(shot_path), full_page=False)
                    break
                except Exception as exc:
                    is_timeout = "Timeout" in str(exc) or "timeout" in str(exc)
                    if is_timeout and attempt == 0:
                        continue
                    row["failure_category"] = "timeout" if is_timeout else "site_error"
                    row["error"] = str(exc)[:120]
                    break
                finally:
                    page.close()

            row["ms"] = round((time.monotonic() - t0) * 1000)
            tier_counts[row["tier"]] += 1
            if row["failure_category"]:
                failure_counts[row["failure_category"]] += 1
            results.append(row)
            print(
                f"[{idx}/{len(sites)}] {site['name']} ({cat}) -> tier={row['tier']} "
                f"method={row['method']} count={row['options_count']} price={row['sample_price']} "
                f"fail={row['failure_category']} ({row['ms']}ms)"
            )
            time.sleep(0.6)

    summary = {
        "run_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "router_model": os.environ.get("OLLAMA_MODEL"),
        "total": len(results),
        "router_off_baseline": ROUTER_OFF_BASELINE,
        "tier_counts": dict(tier_counts),
        "failure_counts": dict(failure_counts),
        "results": results,
    }
    OUT_JSON.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")

    # Write truth_review.csv (truth column blank for user)
    with TRUTH_CSV.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh)
        writer.writerow(["site", "url", "extracted_value", "method", "tier", "confidence", "screenshot_path", "truth"])
        for r in results:
            writer.writerow([
                r["name"],
                r["url"],
                r["sample_price"] or "",
                r["method"],
                r["tier"],
                r["confidence"],
                r["shot"],
                "",
            ])

    # Write human_sanity_10.md (10 comparison pairs for "which would I buy" picks)
    commerce_rows = [r for r in results if r["category"] != "reference_control" and r["sample_price"]]
    sanity_lines = [
        "# Human Sanity Check — 10 Real Comparisons",
        "",
        "For each comparison below, fill `your_pick` (`A` or `B`) based on what you would actually buy.",
        "",
        "| # | Option A (Price · Method) | Option B (Price · Method) | your_pick |",
        "| ---: | --- | --- | --- |",
    ]
    for i in range(10):
        a = commerce_rows[(i * 2) % len(commerce_rows)]
        b = commerce_rows[(i * 2 + 1) % len(commerce_rows)]
        sanity_lines.append(
            f"| {i+1} | {a['name']} ({a['sample_price']} · `{a['tier']}`) | {b['name']} ({b['sample_price']} · `{b['tier']}`) | |"
        )
    SANITY_MD.write_text("\n".join(sanity_lines) + "\n", encoding="utf-8")

    ctrl_misread = sum(1 for r in results if r["category"] == "reference_control" and r["tier"] != "unreadable")
    lines = [
        "# Step 1B-CLOSE Coverage Benchmark (30 Sites · 5 Categories)",
        "",
        f"- **Run at:** {summary['run_at']}",
        f"- **Local LLM Router Model:** `{summary['router_model']}`",
        f"- **Control pages misread:** **{ctrl_misread}/6**",
        "",
        "## Router-Off vs. Router-On Tier Coverage",
        "",
        "| Tier | Router-Off (Baseline) | Router-On (`gemma3:4b`) |",
        "| --- | ---: | ---: |",
        f"| `structured` | {ROUTER_OFF_BASELINE['structured']} | {tier_counts.get('structured', 0)} |",
        f"| `listing` | {ROUTER_OFF_BASELINE['listing']} | {tier_counts.get('listing', 0)} |",
        f"| `estimated` | {ROUTER_OFF_BASELINE['estimated']} | {tier_counts.get('estimated', 0)} |",
        f"| `unreadable` | {ROUTER_OFF_BASELINE['unreadable']} | {tier_counts.get('unreadable', 0)} |",
        "",
        "## Failure Breakdown",
        "",
    ]
    if failure_counts:
        lines.extend(["| Failure Category | Count |", "| --- | ---: |"])
        for k, v in failure_counts.most_common():
            lines.append(f"| `{k}` | {v} |")
    else:
        lines.append("No failures.")

    lines.extend([
        "",
        "## Listing Pages (Detected vs. Actual Card Count)",
        "",
        "| Site | Detected Cards | Actual Cards (confirm from screenshot) | Screenshot |",
        "| --- | ---: | --- | --- |",
    ])
    for r in results:
        if r["tier"] == "listing" or "Listing" in r["name"]:
            lines.append(f"| {r['name']} | {r['options_count']} | *(blank)* | [{Path(r['shot']).name}](../{r['shot']}) |")

    lines.extend([
        "",
        "## Full 30-Site Results",
        "",
        "| # | Category | Site | Tier | Method | Price | Failure | Time |",
        "| ---: | --- | --- | --- | --- | --- | --- | ---: |",
    ])
    for r in results:
        lines.append(
            f"| {r['id']} | {r['category']} | {r['name']} | `{r['tier']}` | `{r['method']}` | "
            f"{r['sample_price'] or '—'} | `{r['failure_category'] or '—'}` | {r['ms']}ms |"
        )
    OUT_MD.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"\nWrote {OUT_MD}, {TRUTH_CSV}, {SANITY_MD}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
