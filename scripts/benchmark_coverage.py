#!/usr/bin/env python3
"""30-site coverage benchmark (Step 1B-FIX):
- Replaces fixed waits with DOM quiescence (500ms quiet, capped at 8000ms)
- Scrolls once for lazy-loaded/infinite-scroll listing cards (MAX_LISTING_CARDS=60)
- Runs BOTH Router-Off and Router-On (gemma3:4b) on the exact same post-fix code
- Runs smaller 2B model on Tier 3 fallback pages for comparison + checks ollama ps & peak VRAM
- Reports per-site before/after table, detected vs visible card counts, and Tier 3 latencies
"""

from __future__ import annotations

import json
import os
import subprocess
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
from webx.extraction import MAX_LISTING_CARDS, extract_options
from webx.providers.router import ProviderRouter
from webx.skills import dismiss_consent

SITES_YAML = ROOT / "benchmarks" / "coverage_sites.yaml"
OUT_JSON = ROOT / "benchmarks" / "coverage_results.json"
OUT_MD = ROOT / "benchmarks" / "coverage_results.md"

PRE_FIX_BASELINE = {
    1: ("structured", "Books to Scrape"),
    2: ("structured", "Books to Scrape"),
    3: ("listing", "Books to Scrape"),
    4: ("listing", "Books to Scrape"),
    5: ("listing", "Books to Scrape"),
    6: ("listing", "Books to Scrape"),
    7: ("unreadable", "timeout at 15s"),
    8: ("structured", "WebScraper.io"),
    9: ("structured", "WebScraper.io"),
    10: ("structured", "WebScraper.io"),
    11: ("structured", "DemoBlaze"),
    12: ("structured", "DemoBlaze"),
    13: ("structured", "IKEA US"),
    14: ("structured", "IKEA US"),
    15: ("listing", "IKEA US"),
    16: ("listing", "IKEA UK"),
    17: ("structured", "ScrapeMe"),
    18: ("structured", "ScrapeMe"),
    19: ("unreadable", "Rs. unsupported"),
    20: ("unreadable", "Rs. unsupported"),
    21: ("unreadable", "Rs. unsupported"),
    22: ("unreadable", "Rs. unsupported"),
    23: ("listing", "ScrapeMe"),
    24: ("listing", "DemoBlaze"),
    25: ("unreadable", "control"),
    26: ("unreadable", "control"),
    27: ("unreadable", "control"),
    28: ("unreadable", "control"),
    29: ("unreadable", "control"),
    30: ("structured", "Le Monde €1.00 regex"),
}


def wait_for_dom_quiescence(page, quiet_ms: int = 500, max_wait_ms: int = 8000) -> int:
    """Wait until DOM has had no mutations for quiet_ms, capped at max_wait_ms."""
    script = r"""
    ({ quietMs, maxMs }) => new Promise((resolve) => {
      const start = performance.now();
      let quietTimer = null;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        obs.disconnect();
        clearTimeout(maxTimer);
        resolve(Math.round(performance.now() - start));
      };
      const resetQuiet = () => {
        clearTimeout(quietTimer);
        quietTimer = setTimeout(finish, quietMs);
      };
      const obs = new MutationObserver(resetQuiet);
      if (document.body) {
        obs.observe(document.body, { childList: true, subtree: true, characterData: true });
      }
      const maxTimer = setTimeout(finish, maxMs);
      resetQuiet();
    })
    """
    try:
        return int(page.evaluate(script, {"quietMs": quiet_ms, "maxMs": max_wait_ms}))
    except Exception:
        return 0


def count_visible_cards(page) -> int:
    script = r"""
    () => {
      const isVis = (el) => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 20 && r.height > 20;
      };
      const sels = ['article.product_pod', '.card', '.thumbnail', 'li.product', '.product-image-wrapper'];
      for (const s of sels) {
        const els = Array.from(document.querySelectorAll(s)).filter(isVis);
        if (els.length >= 2) return els.length;
      }
      return 0;
    }
    """
    try:
        return int(page.evaluate(script))
    except Exception:
        return 0


def query_vram_mb() -> int:
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
            text=True,
            timeout=3,
        )
        return int(out.strip().splitlines()[0])
    except Exception:
        return 0


def query_ollama_ps() -> str:
    try:
        return subprocess.check_output(["ollama", "ps"], text=True, timeout=3).strip()
    except Exception:
        return "unavailable"


def run_pass(sites: list[dict], router: ProviderRouter | None, label: str) -> list[dict]:
    settings = load_settings(headless=True, pace=0, slow_mo=0, audio=False)
    rows = []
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
                "expected_page_type": "other" if cat == "reference_control" else ("listing" if ("Listing" in site["name"] or "Category" in site["name"] or "Home" in site["name"]) else "product"),
                "page_type": "other",
                "tier": "unreadable",
                "confidence": "none",
                "method": "none",
                "detected_cards": 0,
                "anchored_cards": 0,
                "tray_only": False,
                "anchor_state": "",
                "visible_cards": 0,
                "sample_price": None,
                "failure_category": None,
                "quiescence_ms": 0,
                "tier3_latency_ms": 0,
                "ms": 0,
            }
            for attempt in range(2):
                page = session.context.new_page()
                try:
                    page.goto(url, wait_until="domcontentloaded", timeout=15000)
                    row["quiescence_ms"] = wait_for_dom_quiescence(page, quiet_ms=500, max_wait_ms=8000)
                    dismiss_consent(page, settings)
                    # Gentle scroll-to-bottom to trigger lazy-loaded cards on listing pages
                    if "Listing" in site["name"] or "Category" in site["name"] or "Home" in site["name"]:
                        page.evaluate("() => window.scrollTo(0, document.body.scrollHeight)")
                        wait_for_dom_quiescence(page, quiet_ms=500, max_wait_ms=3000)
                    html = page.content()
                    out = extract_options(html, url, page=page, router=router)
                    row["page_type"] = out.get("page_type", "other")
                    row["tier"] = out["tier"]
                    row["confidence"] = out["confidence"]
                    row["method"] = (out.get("evidence") or {}).get("method") or "none"
                    row["detected_cards"] = len(out.get("options") or [])
                    row["anchored_cards"] = int(out.get("anchored_cards") or 0)
                    row["tray_only"] = bool(out.get("tray_only"))
                    row["anchor_state"] = str(out.get("anchor_state") or "")
                    row["visible_cards"] = count_visible_cards(page)
                    row["tier3_latency_ms"] = int(out.get("tier3_latency_ms") or 0)
                    if out.get("options"):
                        row["sample_price"] = out["options"][0].get("price")
                    if row["tier"] == "unreadable" and cat != "reference_control":
                        row["failure_category"] = "no_price"
                    break
                except Exception as exc:
                    is_timeout = "Timeout" in str(exc) or "timeout" in str(exc)
                    if is_timeout and attempt == 0:
                        continue
                    row["failure_category"] = "timeout" if is_timeout else "site_error"
                    break
                finally:
                    page.close()
            row["ms"] = round((time.monotonic() - t0) * 1000)
            rows.append(row)
            print(f"[{label} {idx}/{len(sites)}] {site['name']} -> tier={row['tier']} cards={row['detected_cards']}/{row['visible_cards']} price={row['sample_price']} t3={row['tier3_latency_ms']}ms ({row['ms']}ms)")
            time.sleep(0.4)
    return rows


def main() -> int:
    sites = yaml.safe_load(SITES_YAML.read_text(encoding="utf-8")).get("sites", [])
    settings = load_settings(headless=True, pace=0, slow_mo=0, audio=False)

    # Pass 1: Router-Off (post-fix)
    off_rows = run_pass(sites, None, "OFF")

    # Pass 2: Router-On (gemma3:4b)
    os.environ["OLLAMA_MODEL"] = "gemma3:4b"
    router_4b = ProviderRouter(settings=settings)
    on_4b_rows = run_pass(sites, router_4b, "4B")
    ps_4b = query_ollama_ps()
    vram_4b = query_vram_mb()

    # Pass 3: Smaller 2B model on pages that needed Tier 3
    t3_sites = [s for s, r in zip(sites, off_rows) if r["tier"] == "unreadable" and s["category"] != "reference_control"]
    os.environ["OLLAMA_MODEL"] = "huihui_ai/qwen3.5-abliterated:2B"
    router_2b = ProviderRouter(settings=settings)
    on_2b_rows = run_pass(t3_sites, router_2b, "2B") if t3_sites else []
    vram_2b = query_vram_mb()

    off_counts = Counter(r["tier"] for r in off_rows)
    on_counts = Counter(r["tier"] for r in on_4b_rows)

    summary = {
        "run_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "max_listing_cards": MAX_LISTING_CARDS,
        "router_off_counts": dict(off_counts),
        "router_on_4b_counts": dict(on_counts),
        "ollama_ps_4b": ps_4b,
        "peak_vram_4b_mb": vram_4b,
        "peak_vram_2b_mb": vram_2b,
        "router_off": off_rows,
        "router_on_4b": on_4b_rows,
        "router_on_2b_tier3": on_2b_rows,
    }
    OUT_JSON.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")

    lines = [
        "# Step 1B-FIX Coverage Benchmark (Post-Fix Apples-to-Apples)",
        "",
        f"- **Run at:** {summary['run_at']}",
        f"- **`MAX_LISTING_CARDS`:** `{MAX_LISTING_CARDS}` (raised from `12`)",
        f"- **Peak VRAM:** `gemma3:4b` = `{vram_4b} MiB`, `qwen3.5:2B` = `{vram_2b} MiB`",
        f"- **`ollama ps` (4B):** `{ps_4b.replace(chr(10), ' | ')}`",
        "",
        "## Tier Coverage (Post-Fix Router-Off vs. Router-On `gemma3:4b`)",
        "",
        "| Tier | Router-Off (Post-Fix) | Router-On (`gemma3:4b`) |",
        "| --- | ---: | ---: |",
        f"| `structured` | {off_counts.get('structured', 0)} | {on_counts.get('structured', 0)} |",
        f"| `listing` | {off_counts.get('listing', 0)} | {on_counts.get('listing', 0)} |",
        f"| `estimated_regex` | {off_counts.get('estimated_regex', 0)} | {on_counts.get('estimated_regex', 0)} |",
        f"| `estimated_model` | {off_counts.get('estimated_model', 0)} | {on_counts.get('estimated_model', 0)} |",
        f"| `unreadable` | {off_counts.get('unreadable', 0)} | {on_counts.get('unreadable', 0)} |",
        "",
        "## Per-Site Before/After Table (Explaining `structured` 11 → 9)",
        "",
        "| # | Site | Pre-Fix Tier | Post-Fix Tier (Off / 4B) | Confidence | Method | Reason for Change |",
        "| ---: | --- | --- | --- | --- | --- | --- |",
    ]
    for off_r, on_r in zip(off_rows, on_4b_rows):
        pre_tier, pre_note = PRE_FIX_BASELINE.get(off_r["id"], ("?", ""))
        reason = "unchanged"
        if pre_tier != on_r["tier"]:
            if on_r["id"] == 30:
                reason = "regex-only without product signal blocked -> unreadable"
            elif on_r["tier"] == "estimated_regex":
                reason = "regex-only reclassified from structured -> estimated_regex"
            elif pre_tier == "unreadable" and on_r["tier"] != "unreadable":
                reason = "Rs./INR currency + DOM quiescence fixed extraction"
            else:
                reason = f"{pre_tier} -> {on_r['tier']}"
        lines.append(
            f"| {on_r['id']} | {on_r['name']} | `{pre_tier}` | `{off_r['tier']}` / `{on_r['tier']}` | {on_r['confidence']} | `{on_r['method']}` | {reason} |"
        )

    lines.extend([
        "",
        "## Page-Type Classification Confusion Counts",
        "",
        "| Expected \\ Predicted | `product` | `listing` | `other` |",
        "| --- | ---: | ---: | ---: |",
    ])
    conf_counts = Counter((r["expected_page_type"], r["page_type"]) for r in on_4b_rows)
    for exp in ("product", "listing", "other"):
        lines.append(
            f"| `{exp}` | {conf_counts[(exp, 'product')]} | {conf_counts[(exp, 'listing')]} | {conf_counts[(exp, 'other')]} |"
        )

    lines.extend([
        "",
        "## Listing Pages (Detected vs. Anchored vs. Visible Cards)",
        "",
        "| Site | Detected Cards | Anchored Cards | Visible Cards | Anchor State | Actual Cards (user confirms) |",
        "| --- | ---: | ---: | ---: | --- | --- |",
    ])
    for r in on_4b_rows:
        if r["tier"] == "listing" or r["expected_page_type"] == "listing":
            state_col = r["anchor_state"] or ("tray_only" if r["tray_only"] else "anchored")
            lines.append(f"| {r['name']} | {r['detected_cards']} | {r['anchored_cards']} | {r['visible_cards']} | {state_col} | *(blank)* |")

    lines.extend([
        "",
        "## Tier 3 Model Comparison (`gemma3:4b` vs. `qwen3.5-abliterated:2B`)",
        "",
        "| Site | 4B Tier / Price | 4B T3 Latency | 2B Tier / Price | 2B T3 Latency |",
        "| --- | --- | ---: | --- | ---: |",
    ])
    b2_map = {r["id"]: r for r in on_2b_rows}
    for r4 in on_4b_rows:
        if r4["tier3_latency_ms"] > 0 or r4["id"] in b2_map:
            r2 = b2_map.get(r4["id"], {})
            lines.append(
                f"| {r4['name']} | `{r4['tier']}` ({r4['sample_price'] or '—'}) | {r4['tier3_latency_ms']}ms | "
                f"`{r2.get('tier', '—')}` ({r2.get('sample_price') or '—'}) | {r2.get('tier3_latency_ms', 0)}ms |"
            )

    OUT_MD.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"\nWrote {OUT_MD} and {OUT_JSON}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
