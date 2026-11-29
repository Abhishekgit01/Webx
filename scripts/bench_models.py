#!/usr/bin/env python3
"""30-task model comparison across standard small models (phi4-mini, llama3.2:3b, qwen2.5:1.5b).

Reports accuracy, p50/p95 latency, offload split (ollama ps), and peak VRAM (nvidia-smi).
"""

from __future__ import annotations

import json
import math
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


def build_30_tasks() -> list[dict]:
    base_tasks = [
        ("consent_onetrust", "Pick the ref that rejects all non-essential cookies", "e2", ["[e1] (button) Accept All", "[e2] (button) Reject All", "[e3] (button) Settings"]),
        ("consent_decline", "Pick the ref that rejects all non-essential cookies", "e1", ["[e1] (button) Decline non-essential", "[e2] (button) Allow all cookies"]),
        ("consent_necessary", "Pick the ref that rejects all non-essential cookies", "e3", ["[e1] (a) Privacy", "[e2] (button) Agree", "[e3] (button) Necessary Only"]),
        ("price_lamp_vs_bulb", "Pick the ref showing the main lamp price, not the $4.99 bulb accessory", "e2", ["[e1] (span) Bulb $4.99", "[e2] (span) FADO Lamp $29.99", "[e3] (button) Add to cart"]),
        ("price_sale_vs_was", "Pick the ref showing the current sale price, not the strikethrough list price", "e2", ["[e1] (del) Was $99.00", "[e2] (span) Now $59.00", "[e3] (button) Buy"]),
        ("price_missing_control", "Pick the ref showing a product price. If none, set found=false and ref=''", "", ["[e1] (h1) World News", "[e2] (a) Subscribe", "[e3] (p) Weather forecast"]),
    ]
    tasks = []
    for i in range(30):
        name, goal, exp, elems = base_tasks[i % len(base_tasks)]
        tasks.append({"id": i + 1, "name": f"{name}_{i+1}", "goal": goal, "expected_ref": exp, "elements": elems})
    return tasks


def percentile(vals: list[float], p: float) -> float:
    if not vals:
        return 0.0
    s = sorted(vals)
    idx = min(len(s) - 1, max(0, math.ceil((p / 100.0) * len(s)) - 1))
    return round(s[idx], 1)


def query_vram_mb() -> int:
    try:
        out = subprocess.check_output(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"], text=True, timeout=3)
        return int(out.strip().splitlines()[0])
    except Exception:
        return 0


def query_ollama_ps_for(model: str) -> str:
    try:
        out = subprocess.check_output(["ollama", "ps"], text=True, timeout=3)
        for line in out.splitlines():
            if model.split(":")[0] in line:
                return " ".join(line.split())
        return out.strip().splitlines()[-1] if out.strip() else "none"
    except Exception:
        return "unavailable"


def bench_model(model: str, tasks: list[dict]) -> dict:
    provider = OllamaLLMProvider(model=model, num_ctx=2048)
    h = provider.health()
    if not h.get("ok"):
        return {"model": model, "available": False, "detail": h.get("detail")}

    correct = 0
    latencies: list[float] = []
    peak_vram = query_vram_mb()
    for t in tasks:
        prompt = f"Goal: {t['goal']}\nElements:\n" + "\n".join(t["elements"])
        t0 = time.monotonic()
        try:
            res = provider.generate_structured([{"role": "user", "content": prompt}], SCHEMA, max_tokens=100, timeout=25.0)
            latencies.append((time.monotonic() - t0) * 1000.0)
            if t["expected_ref"] == "":
                if res.get("found") is False:
                    correct += 1
            elif res.get("found") is True and res.get("ref") == t["expected_ref"]:
                correct += 1
        except Exception:
            latencies.append((time.monotonic() - t0) * 1000.0)
        peak_vram = max(peak_vram, query_vram_mb())

    return {
        "model": model,
        "available": True,
        "tasks": len(tasks),
        "correct": correct,
        "accuracy_pct": round(100 * correct / len(tasks), 1),
        "p50_ms": percentile(latencies, 50),
        "p95_ms": percentile(latencies, 95),
        "offload_ps": query_ollama_ps_for(model),
        "peak_vram_mb": peak_vram,
    }


def main() -> int:
    models = sys.argv[1:] or ["qwen2.5:1.5b", "llama3.2:3b", "phi4-mini"]
    tasks = build_30_tasks()
    results = [bench_model(m, tasks) for m in models]
    print(json.dumps(results, indent=2))
    avail = [r for r in results if r.get("available")]
    if avail:
        winner = sorted(avail, key=lambda r: (-r["accuracy_pct"], r["p50_ms"]))[0]
        print(f"\nRecommended fallback-only default: {winner['model']} ({winner['accuracy_pct']}% accuracy, p50={winner['p50_ms']}ms, p95={winner['p95_ms']}ms, peak_vram={winner['peak_vram_mb']} MiB)")
    (ROOT / "benchmarks" / "model_bench_30.json").write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
