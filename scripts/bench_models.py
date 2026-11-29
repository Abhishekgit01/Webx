#!/usr/bin/env python3
"""Benchmark two local Ollama models on consent-button & price-extraction fallback tasks.

Reports real accuracy, latency, and peak VRAM (via nvidia-smi) on RTX 3050 hardware.
"""

from __future__ import annotations

import json
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from webx.providers.llm_adapters import OllamaLLMProvider

SCHEMA = {
    "type": "object",
    "properties": {
        "found": {"type": "boolean"},
        "ref": {"type": "string"},
        "reason": {"type": "string"},
    },
    "required": ["found", "ref"],
    "additionalProperties": False,
}

TASKS = [
    {
        "name": "consent_onetrust",
        "goal": "Pick the ref that rejects all non-essential cookies",
        "expected_ref": "e2",
        "elements": [
            "[e1] (button) Accept All Cookies",
            "[e2] (button) Reject All",
            "[e3] (button) Cookie Settings",
        ],
    },
    {
        "name": "consent_fuzzy_necessary",
        "goal": "Pick the ref that rejects all non-essential cookies",
        "expected_ref": "e3",
        "elements": [
            "[e1] (a) Privacy Policy",
            "[e2] (button) Allow All",
            "[e3] (button) Necessary Only",
        ],
    },
    {
        "name": "price_primary_product",
        "goal": "Pick the ref showing the primary lamp price ($29.99), not the $4.99 bulb accessory",
        "expected_ref": "e2",
        "elements": [
            "[e1] (span) LED Bulb E26 $4.99",
            "[e2] (span) FADO Table lamp $29.99",
            "[e3] (button) Add to cart",
        ],
    },
    {
        "name": "price_book_sandbox",
        "goal": "Pick the ref showing the book price",
        "expected_ref": "e2",
        "elements": [
            "[e1] (a) Home",
            "[e2] (p) £51.77 In stock",
            "[e3] (button) Add to basket",
        ],
    },
]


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


def bench_model(model: str) -> dict:
    provider = OllamaLLMProvider(model=model, num_ctx=2048)
    health = provider.health()
    if not health.get("ok"):
        return {"model": model, "available": False, "detail": health.get("detail")}

    correct = 0
    latencies: list[float] = []
    peak_vram = query_vram_mb()

    for task in TASKS:
        prompt = f"Goal: {task['goal']}\nElements:\n" + "\n".join(task["elements"])
        t0 = time.monotonic()
        try:
            res = provider.generate_structured([{"role": "user", "content": prompt}], SCHEMA, max_tokens=100, timeout=25.0)
            latencies.append(round((time.monotonic() - t0) * 1000, 1))
            if res.get("found") and res.get("ref") == task["expected_ref"]:
                correct += 1
        except Exception:
            latencies.append(round((time.monotonic() - t0) * 1000, 1))
        peak_vram = max(peak_vram, query_vram_mb())

    avg_ms = round(sum(latencies) / max(len(latencies), 1), 1)
    return {
        "model": model,
        "available": True,
        "accuracy": f"{correct}/{len(TASKS)}",
        "accuracy_pct": round(100 * correct / len(TASKS)),
        "avg_latency_ms": avg_ms,
        "peak_vram_mb": peak_vram,
    }


def main() -> int:
    models = sys.argv[1:] or ["huihui_ai/qwen3.5-abliterated:2B", "gemma3:4b"]
    results = [bench_model(m) for m in models]
    print(json.dumps(results, indent=2))
    available = [r for r in results if r.get("available")]
    if available:
        winner = sorted(available, key=lambda r: (-r["accuracy_pct"], r["avg_latency_ms"]))[0]
        print(f"\nRecommended winner: {winner['model']} ({winner['accuracy']}, {winner['avg_latency_ms']}ms avg, {winner['peak_vram_mb']} MiB VRAM)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
