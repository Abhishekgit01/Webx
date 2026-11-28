#!/usr/bin/env python3
"""Live-site benchmark harness for Webx (Tier 2a).

Runs Webx's real Playwright browser session, consent sentinel, tracker blocker,
and price extractor against 20 real public sites defined in benchmarks/sites.yaml.
Outputs benchmarks/results.json and benchmarks/results.md with honest pass rates
and failure categories.
"""

from __future__ import annotations

import json
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse
from urllib.robotparser import RobotFileParser

import httpx
import yaml

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from webx.browser import BrowserSession
from webx.config import load_settings
from webx.skills import dismiss_consent, extract_first_product

SITES_YAML = ROOT / "benchmarks" / "sites.yaml"
RESULTS_JSON = ROOT / "benchmarks" / "results.json"
RESULTS_MD = ROOT / "benchmarks" / "results.md"
USER_AGENT = "WebxBenchmark/0.1 (+https://github.com/Abhishekgit01/Webx; polite-eval)"
POLITE_DELAY_S = 1.2


def check_robots(url: str) -> str:
    parsed = urlparse(url)
    robots_url = f"{parsed.scheme}://{parsed.netloc}/robots.txt"
    try:
        resp = httpx.get(robots_url, headers={"User-Agent": USER_AGENT}, timeout=5.0, follow_redirects=True)
        if resp.status_code >= 400:
            return "no-robots"
        rp = RobotFileParser()
        rp.parse(resp.text.splitlines())
        return "allowed" if rp.can_fetch(USER_AGENT, url) else "disallowed"
    except Exception:
        return "unreachable"


def run_benchmark() -> int:
    config = yaml.safe_load(SITES_YAML.read_text(encoding="utf-8"))
    sites = config.get("sites", [])
    settings = load_settings(headless=True, pace=0, slow_mo=0, audio=False)

    results: list[dict] = []
    for idx, site in enumerate(sites):
        name = site["name"]
        url = site["url"]
        group = site["group"]
        expect_price = bool(site.get("expect_price"))
        expect_banner = bool(site.get("expect_banner"))

        robots_status = check_robots(url)
        started = time.monotonic()
        record = {
            "name": name,
            "url": url,
            "group": group,
            "robots": robots_status,
            "tos_posture": site.get("tos_posture", ""),
            "loaded_ok": False,
            "http_status": None,
            "consent": {"found": False, "rejected": False, "tier": "none", "cmp": None, "method": "none"},
            "price": None,
            "trackers_blocked": 0,
            "tracker_owners": {},
            "duration_s": 0.0,
            "failure_category": None,
            "error": None,
        }

        if robots_status == "disallowed":
            record["failure_category"] = "blocked by robots.txt"
            results.append(record)
            continue

        try:
            with BrowserSession(settings) as session:
                page = session.context.new_page()
                page.set_extra_http_headers({"User-Agent": USER_AGENT})
                resp = page.goto(url, wait_until="domcontentloaded", timeout=15000)
                page.wait_for_timeout(1200)
                status = resp.status if resp else None
                record["http_status"] = status
                if status and status >= 400:
                    record["failure_category"] = "blocked by site"
                    record["error"] = f"HTTP {status}"
                else:
                    record["loaded_ok"] = True
                    consent = dismiss_consent(page, settings)
                    record["consent"] = {
                        "found": bool(consent.get("found")),
                        "rejected": bool(consent.get("rejected")),
                        "tier": consent.get("tier") or "none",
                        "cmp": consent.get("cmp"),
                        "method": consent.get("method") or "none",
                        "verified": bool(consent.get("verified")),
                    }

                    if expect_price:
                        try:
                            prod = extract_first_product(page, settings)
                            record["price"] = {
                                "name": prod.get("name"),
                                "price": prod.get("price"),
                                "price_value": prod.get("price_value"),
                                "method": prod.get("method"),
                            }
                        except Exception as exc:
                            record["failure_category"] = "no price"
                            record["error"] = str(exc)[:180]
                    elif expect_banner and not record["consent"]["found"]:
                        record["failure_category"] = "no banner"
                    elif expect_banner and record["consent"]["found"] and not record["consent"]["rejected"]:
                        record["failure_category"] = "banner unhandled"

                tracker_summary = session.blocked_tracker_summary()
                record["trackers_blocked"] = tracker_summary["count"]
                record["tracker_owners"] = tracker_summary["owners"]
        except Exception as exc:
            msg = str(exc)
            record["error"] = msg[:180]
            record["failure_category"] = "timeout" if "Timeout" in msg else "blocked by site"

        record["duration_s"] = round(time.monotonic() - started, 2)
        results.append(record)
        print(
            f"[{idx+1}/{len(sites)}] {name}: loaded={record['loaded_ok']} "
            f"consent={record['consent']['tier']}:{record['consent']['cmp'] or record['consent']['method']} "
            f"price={(record['price'] or {}).get('price')} trackers={record['trackers_blocked']} "
            f"fail={record['failure_category']} ({record['duration_s']}s)"
        )
        if idx < len(sites) - 1:
            time.sleep(POLITE_DELAY_S)

    # Aggregate stats
    total = len(results)
    loaded = sum(1 for r in results if r["loaded_ok"])
    product_sites = [r for r in results if r["group"] == "product"]
    product_pass = sum(1 for r in product_sites if r["price"] is not None)
    consent_sites = [r for r in results if r["group"] == "consent"]
    consent_detected = sum(1 for r in consent_sites if r["consent"]["found"])
    consent_rejected = sum(1 for r in consent_sites if r["consent"]["rejected"])
    control_sites = [r for r in results if r["group"] == "control"]
    control_pass = sum(1 for r in control_sites if r["loaded_ok"] and not r["failure_category"])
    failures = Counter(r["failure_category"] for r in results if r["failure_category"])

    summary = {
        "run_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "total_sites": total,
        "loaded_ok": loaded,
        "product_pass": product_pass,
        "product_total": len(product_sites),
        "consent_detected": consent_detected,
        "consent_rejected": consent_rejected,
        "consent_total": len(consent_sites),
        "control_pass": control_pass,
        "control_total": len(control_sites),
        "failures": dict(failures),
        "results": results,
    }
    RESULTS_JSON.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")

    lines = [
        "# Webx Live-Site Benchmark Results",
        "",
        f"- **Run at:** {summary['run_at']}",
        f"- **Sites loaded:** {loaded}/{total} ({round(100 * loaded / max(total, 1))}%)",
        f"- **Product price extraction:** {product_pass}/{len(product_sites)} ({round(100 * product_pass / max(len(product_sites), 1))}%)",
        f"- **Consent banner rejection (of detected):** {consent_rejected}/{consent_detected} (detected on {consent_detected}/{len(consent_sites)} consent-group sites)",
        f"- **Control pages clean:** {control_pass}/{len(control_sites)}",
        "",
        "## Failure Breakdown",
        "",
    ]
    if failures:
        lines.extend(["| Failure Category | Count |", "| --- | ---: |"])
        for cat, cnt in failures.most_common():
            lines.append(f"| `{cat}` | {cnt} |")
    else:
        lines.append("No failures recorded.")

    lines.extend([
        "",
        "## Per-Site Results",
        "",
        "| Site | Group | Robots | Loaded | Consent Tier / CMP | Price (Method) | Trackers | Time | Failure |",
        "| --- | --- | --- | :---: | --- | --- | ---: | ---: | --- |",
    ])
    for r in results:
        c = r["consent"]
        consent_col = f"{c['tier']}:{c['cmp'] or c['method']}" if c["rejected"] else c["method"]
        p = r["price"]
        price_col = f"{p['price']} (`{p['method']}`)" if p else "—"
        fail_col = f"`{r['failure_category']}`" if r["failure_category"] else "—"
        lines.append(
            f"| {r['name']} | {r['group']} | {r['robots']} | {'yes' if r['loaded_ok'] else 'no'} | "
            f"{consent_col} | {price_col} | {r['trackers_blocked']} | {r['duration_s']}s | {fail_col} |"
        )

    RESULTS_MD.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"\nWrote {RESULTS_JSON} and {RESULTS_MD}")
    return 0


if __name__ == "__main__":
    sys.exit(run_benchmark())
