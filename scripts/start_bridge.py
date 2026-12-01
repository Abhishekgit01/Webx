"""Start the unified Webx local bridge server on http://127.0.0.1:8766."""

from __future__ import annotations

import argparse
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from webx.bridge_server import (
    DEFAULT_BRIDGE_HOST,
    DEFAULT_BRIDGE_PORT,
    DEFAULT_OLLAMA_MODEL,
    create_bridge_server,
    load_dotenv_file,
)
from webx.voice_router import unload_other_ollama_models


def main() -> int:
    load_dotenv_file()
    parser = argparse.ArgumentParser(description="Start the Webx local bridge server (LLM + Underdog Woof + Whisper).")
    parser.add_argument("--host", default=DEFAULT_BRIDGE_HOST)
    parser.add_argument("--port", type=int, default=DEFAULT_BRIDGE_PORT)
    args = parser.parse_args()

    unload_other_ollama_models(DEFAULT_OLLAMA_MODEL)
    server = create_bridge_server(host=args.host, port=args.port)
    services = getattr(server, "bridge_services", {})
    llm_h = services["llm"].health() if "llm" in services else {}
    tts_h = services["tts"].health() if "tts" in services else {}
    stt_h = services["stt"].health() if "stt" in services else {}

    print("============================================================")
    print(f"Webx Local Bridge running at http://{args.host}:{args.port}")
    print(f"  LLM (Ollama)   : {'LIVE' if llm_h.get('ok') else 'OFFLINE'} — {llm_h.get('detail', '')}")
    print(f"  TTS (Woof)     : {'LIVE' if tts_h.get('ok') else 'OFFLINE'} — {tts_h.get('detail', '')}")
    print(f"  STT (Whisper)  : {'LIVE' if stt_h.get('ok') else 'OFFLINE'} — {stt_h.get('detail', '')}")
    print("============================================================")

    tts_svc = services.get("tts")
    if tts_svc is not None and hasattr(tts_svc, "warmup"):
        def _warm_all() -> None:
            tts_svc.warmup(voice="Juno")
            tts_svc.warmup(voice="Mira")
        threading.Thread(target=_warm_all, daemon=True).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down Webx Local Bridge.")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
