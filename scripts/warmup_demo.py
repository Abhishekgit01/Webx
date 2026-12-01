"""1-Command Stage Warmup Script for Webx Live Demo.

Checks:
1. Local bridge health (http://127.0.0.1:8766/health)
2. Unload any non-active Ollama models from VRAM, then warm active model (bonsai-2:4b, keep_alive: "15m") + latency
3. Underdog Woof TTS synthesis for Juno and Mira + latency
4. Wikipedia REST summary fetch reachability (graceful offline fallback notice)
"""

from __future__ import annotations

import os
import sys
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from webx.providers.elevenlabs_tts import HybridTTSProvider
from webx.visual_explainer import WIKI_USER_AGENT
from webx.voice_router import resolve_default_ollama_model, unload_other_ollama_models

BRIDGE_URL = "http://127.0.0.1:8766"
OLLAMA_URL = os.getenv("WEBX_OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")


def _row(name: str, ok: bool, detail: str) -> None:
    badge = "\033[92m[PASS]\033[0m" if ok else "\033[91m[FAIL]\033[0m"
    print(f"  {badge} {name:<24} {detail}")


def main() -> int:
    print("============================================================")
    print("Webx Stage Warmup & Preflight Check")
    print("============================================================")
    all_core_ok = True

    # 1. Bridge /health
    t0 = time.perf_counter()
    try:
        r = httpx.get(f"{BRIDGE_URL}/health", timeout=5.0)
        r.raise_for_status()
        h = r.json()
        ms = int((time.perf_counter() - t0) * 1000)
        _row("Bridge /health", bool(h.get("ok")), f"{ms} ms · tts={h.get('tts_ok')} stt={h.get('stt', {}).get('ok')}")
        if not h.get("ok"):
            all_core_ok = False
    except Exception as exc:
        _row("Bridge /health", False, f"Unreachable ({exc}) — run: python3 scripts/start_bridge.py")
        all_core_ok = False

    # 2. Unload any non-active Ollama models from VRAM, then warm active model (keep_alive: "15m")
    active_model = resolve_default_ollama_model(OLLAMA_URL)
    unloaded = unload_other_ollama_models(active_model, OLLAMA_URL)
    if unloaded:
        _row("VRAM Unload", True, f"Unloaded: {', '.join(unloaded)}")

    t0 = time.perf_counter()
    try:
        r = httpx.post(
            f"{OLLAMA_URL}/api/chat",
            json={
                "model": active_model,
                "stream": False,
                "think": False,
                "keep_alive": "15m",
                "messages": [{"role": "user", "content": "Reply with OK."}],
                "options": {"num_ctx": 4096, "num_predict": 8, "temperature": 0},
            },
            timeout=30.0,
        )
        r.raise_for_status()
        ms = int((time.perf_counter() - t0) * 1000)
        _row(f"Ollama {active_model}", True, f"{ms} ms (keep_alive=15m, num_ctx=4096)")
    except Exception as exc:
        _row(f"Ollama {active_model}", False, f"Offline/error ({exc})")
        all_core_ok = False

    # 3. Underdog Woof Juno & Mira
    for voice in ("Juno", "Mira"):
        t0 = time.perf_counter()
        try:
            r = httpx.post(
                f"{BRIDGE_URL}/tts",
                json={"text": f"{voice} is warmed up and ready for stage.", "voice": voice},
                timeout=45.0,
            )
            ms = int((time.perf_counter() - t0) * 1000)
            ok = r.status_code == 200 and len(r.content) > 100
            _row(f"Woof TTS ({voice})", ok, f"{ms} ms · {len(r.content)} bytes" if ok else f"HTTP {r.status_code}")
            if not ok:
                all_core_ok = False
        except Exception as exc:
            _row(f"Woof TTS ({voice})", False, f"{exc}")
            all_core_ok = False

    # 3b. Pre-warm 4 instant micro-acknowledgements into .webx_cache/tts/ (< 15 ms hit)
    try:
        hybrid = HybridTTSProvider()
        for phrase in ("Welcome back, sir.", "On it.", "Done.", "Got it."):
            hybrid.warmup_phrase(phrase, voice="Juno")
        _row("TTS Micro-Ack Cache", True, "4 phrases warmed in .webx_cache/tts/")
    except Exception as exc:
        _row("TTS Micro-Ack Cache", False, f"{exc}")

    # 4. Wikipedia REST summary reachability (graceful offline check)
    t0 = time.perf_counter()
    try:
        r = httpx.get(
            "https://en.wikipedia.org/api/rest_v1/page/summary/Black_hole",
            headers={"User-Agent": WIKI_USER_AGENT, "Accept": "application/json"},
            timeout=5.0,
            follow_redirects=True,
        )
        ms = int((time.perf_counter() - t0) * 1000)
        ok = r.status_code == 200
        _row("Wikipedia REST API", ok, f"{ms} ms (live photos enabled)" if ok else f"HTTP {r.status_code} — offline presets ready")
    except Exception:
        _row("Wikipedia REST API", True, "Offline — deterministic black_hole/tree_graph presets ready")

    # 5. Pre-warm /visual_explain ("black hole" & "binary tree") + verify <500ms cache hit
    for topic in ("black hole", "binary tree"):
        t0 = time.perf_counter()
        try:
            r = httpx.post(
                f"{BRIDGE_URL}/visual_explain",
                json={"topic": topic, "eager_tts": True},
                timeout=120.0,
            )
            ms = int((time.perf_counter() - t0) * 1000)
            ok = r.status_code == 200 and bool(r.json().get("ok"))
            _row(f"Warm Visual ({topic})", ok, f"{ms} ms")
            if not ok:
                all_core_ok = False
        except Exception as exc:
            _row(f"Warm Visual ({topic})", False, f"{exc}")
            all_core_ok = False

    t0 = time.perf_counter()
    try:
        r = httpx.post(
            f"{BRIDGE_URL}/visual_explain",
            json={"topic": "black hole"},
            timeout=5.0,
        )
        warm_ms = int((time.perf_counter() - t0) * 1000)
        ok = r.status_code == 200 and warm_ms < 500
        _row("Cached Visual Hit", ok, f"{warm_ms} ms (< 500 ms target)")
        if not ok:
            all_core_ok = False
    except Exception as exc:
        _row("Cached Visual Hit", False, f"{exc}")
        all_core_ok = False

    print("============================================================")
    print("STATUS:", "\033[92mSTAGE READY\033[0m" if all_core_ok else "\033[93mCHECK WARNINGS ABOVE\033[0m")
    return 0 if all_core_ok else 1


if __name__ == "__main__":
    sys.exit(main())
