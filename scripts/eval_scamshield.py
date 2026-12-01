#!/usr/bin/env python3
"""Real-world evaluation of Scam Shield on DEV/TEST phishing + India legit sites.

- Splits phishing URLs into 50/50 DEV and TEST with fixed seed (42).
- Loads pages ONLY in a throwaway Playwright context (no persisted profile,
  downloads blocked, permissions denied, no form submission/typing, hard timeout).
- Hard gate: ZERO false positives on the legit set.
"""

from __future__ import annotations

import json
import random
import statistics
import sys
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from playwright.sync_api import sync_playwright

from webx.browser import find_browser
from webx.config import Settings
from webx.scamshield import BLOCKLIST_PATH, load_rules, score_page

META_PATH = ROOT / "webx" / "data" / "phish_blocklist.meta.json"

LEGIT_URLS = [
    ("SBI", "https://www.onlinesbi.sbi/"),
    ("HDFC Bank", "https://www.hdfcbank.com/"),
    ("ICICI Bank", "https://www.icicibank.com/"),
    ("Axis Bank", "https://www.axisbank.com/"),
    ("Kotak", "https://www.kotak.com/"),
    ("PNB", "https://www.pnbindia.in/"),
    ("Paytm", "https://paytm.com/"),
    ("PhonePe", "https://www.phonepe.com/"),
    ("Income Tax", "https://www.incometax.gov.in/iec/foportal/"),
    ("UIDAI", "https://uidai.gov.in/"),
    ("EPFO", "https://www.epfindia.gov.in/"),
    ("DigiLocker", "https://www.digilocker.gov.in/"),
    ("IRCTC", "https://www.irctc.co.in/"),
    ("Amazon.in", "https://www.amazon.in/"),
    ("Flipkart", "https://www.flipkart.com/"),
    ("Airtel", "https://www.airtel.in/"),
    ("Jio", "https://www.jio.com/"),
]


def _extract_dom_for_scorer(page: Any) -> dict[str, Any]:
    return page.evaluate(
        """() => {
          const text = (document.body && document.body.innerText || "").slice(0, 12000);
          const inputs = Array.from(document.querySelectorAll("input, textarea, select")).map(el => ({
            tag: el.tagName.toLowerCase(),
            type: (el.getAttribute("type") || "text").toLowerCase(),
            name: el.getAttribute("name") || "",
            id: el.getAttribute("id") || "",
            placeholder: el.getAttribute("placeholder") || "",
            aria_label: el.getAttribute("aria-label") || "",
            autocomplete: el.getAttribute("autocomplete") || "",
            paste_blocked: /return\\s+false|preventDefault/i.test(el.getAttribute("onpaste") || ""),
            context_blocked: /return\\s+false|preventDefault/i.test(el.getAttribute("oncontextmenu") || ""),
          }));
          const forms = Array.from(document.querySelectorAll("form")).map(f => ({
            action: f.getAttribute("action") || "",
            method: f.getAttribute("method") || "get",
            hidden_count: f.querySelectorAll('input[type="hidden"]').length,
            has_paste_block: /return\\s+false|preventDefault/i.test(f.getAttribute("onpaste") || ""),
            has_context_block: /return\\s+false|preventDefault/i.test(f.getAttribute("oncontextmenu") || ""),
          }));
          const iframes = Array.from(document.querySelectorAll("iframe")).map(ifr => {
            const st = getComputedStyle(ifr);
            return {
              src: ifr.getAttribute("src") || "",
              hidden_or_transparent: ifr.hasAttribute("hidden") || st.opacity === "0" || st.visibility === "hidden",
              inside_form: Boolean(ifr.closest("form")),
            };
          });
          return { url: location.href, text, inputs, forms, iframes };
        }"""
    )


def main() -> int:
    rules = load_rules()
    feed_ts = "not-fetched"
    if META_PATH.is_file():
        feed_ts = json.loads(META_PATH.read_text(encoding="utf-8")).get("fetched_at", "unknown")

    phish_urls: list[str] = []
    if BLOCKLIST_PATH.is_file():
        phish_urls = [
            ln.strip()
            for ln in BLOCKLIST_PATH.read_text(encoding="utf-8", errors="replace").splitlines()
            if ln.strip().startswith(("http://", "https://"))
        ]

    rng = random.Random(42)
    rng.shuffle(phish_urls)
    sample_phish = phish_urls[:30]
    mid = len(sample_phish) // 2
    dev_urls = sample_phish[:mid]
    test_urls = sample_phish[mid:]

    scan_times_ms: list[float] = []
    legit_fps: list[tuple[str, str, dict[str, Any]]] = []
    legit_evaluated = 0
    test_tp = 0
    test_fn: list[tuple[str, dict[str, Any]]] = []
    test_evaluated = 0

    browser_exe = "/usr/bin/brave" if Path("/usr/bin/brave").exists() else str(find_browser(Settings()))
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=browser_exe, headless=True)
        context = browser.new_context(accept_downloads=False, permissions=[])
        try:
            # Evaluate LEGIT set (without blocklist so rules are tested cleanly)
            for name, url in LEGIT_URLS:
                page = context.new_page()
                try:
                    page.goto(url, wait_until="domcontentloaded", timeout=8000)
                    data = _extract_dom_for_scorer(page)
                    t0 = time.perf_counter()
                    res = score_page(**data, rules=rules, blocklist=set())
                    scan_times_ms.append((time.perf_counter() - t0) * 1000.0)
                    legit_evaluated += 1
                    if res["verdict"] != "safe":
                        legit_fps.append((name, url, res))
                except Exception as exc:
                    print(f"[legit skip] {name} ({url}): {exc}")
                finally:
                    page.close()

            # Evaluate TEST phishing set (structural/heuristic without blocklist bypass)
            for url in test_urls:
                page = context.new_page()
                try:
                    page.goto(url, wait_until="domcontentloaded", timeout=5000)
                    data = _extract_dom_for_scorer(page)
                    t0 = time.perf_counter()
                    res = score_page(**data, rules=rules, blocklist=set())
                    scan_times_ms.append((time.perf_counter() - t0) * 1000.0)
                    test_evaluated += 1
                    if res["verdict"] in ("scam", "suspicious"):
                        test_tp += 1
                    else:
                        test_fn.append((url, res))
                except Exception:
                    pass
                finally:
                    page.close()
        finally:
            context.close()
            browser.close()

    fp_count = len(legit_fps)
    precision = (test_tp / (test_tp + fp_count)) if (test_tp + fp_count) > 0 else 1.0
    recall = (test_tp / test_evaluated) if test_evaluated > 0 else 0.0
    p50 = statistics.median(scan_times_ms) if scan_times_ms else 0.0
    p95 = sorted(scan_times_ms)[int(0.95 * (len(scan_times_ms) - 1))] if scan_times_ms else 0.0

    print("\n=== SCAM SHIELD EVALUATION REPORT ===")
    print(f"Feed timestamp     : {feed_ts}")
    print(f"DEV/TEST split     : {len(dev_urls)} DEV / {len(test_urls)} TEST (evaluated TEST={test_evaluated})")
    print(f"Legit evaluated    : {legit_evaluated} / {len(LEGIT_URLS)}")
    print(f"Legit False Pos    : {fp_count}")
    print(f"TEST Recall        : {recall:.3f} ({test_tp}/{test_evaluated})")
    print(f"TEST Precision     : {precision:.3f}")
    print(f"Scan time p50/p95  : {p50:.2f} ms / {p95:.2f} ms")

    for name, url, res in legit_fps:
        print(f"  [FALSE POSITIVE] {name} ({url}) -> {res['verdict']} score={res['score']} reasons={res['reasons']}")
    for url, res in test_fn:
        print(f"  [MISS] {url} -> {res['verdict']} score={res['score']}")

    if fp_count > 0:
        print("HARD GATE FAILED: False positives > 0 on legit set.")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
