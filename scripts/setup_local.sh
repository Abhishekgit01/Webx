#!/usr/bin/env bash
# Local-first setup for Webx on Linux/macOS (RTX 3050 4GB/6GB target).
set -euo pipefail

cd "$(dirname "$0")/.."

echo "=== Webx Local Setup ==="
VRAM_MB=0
if command -v nvidia-smi >/dev/null 2>&1; then
  VRAM_MB=$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits | head -n1 | tr -d '[:space:]')
  GPU_NAME=$(nvidia-smi --query-gpu=name --format=csv,noheader | head -n1)
  echo "Detected GPU: ${GPU_NAME} (${VRAM_MB} MiB VRAM)"
else
  echo "No NVIDIA GPU detected via nvidia-smi; using CPU/small tier."
fi

if [[ "${VRAM_MB:-0}" -ge 5500 ]]; then
  MODEL="qwen2.5:3b"
  TIER="6GB VRAM (~3-4B)"
else
  MODEL="qwen2.5:1.5b"
  TIER="<=4GB VRAM (~2B)"
fi
echo "Recommended model tier: ${TIER} -> ${MODEL}"

if command -v ollama >/dev/null 2>&1; then
  echo "Pulling ${MODEL} via Ollama..."
  ollama pull "${MODEL}" || echo "Ollama pull skipped (daemon not running or offline)."
else
  echo "Ollama not installed. Install from https://ollama.com to run local LLMs."
fi

mkdir -p assets/models
KOKORO_MODEL="assets/models/kokoro-v1.0.onnx"
KOKORO_VOICES="assets/models/voices-v1.0.bin"
if [[ ! -f "$KOKORO_MODEL" ]]; then
  echo "Downloading Kokoro ONNX model..."
  curl -fsSL -L "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx" -o "$KOKORO_MODEL" || echo "Kokoro model download skipped."
fi
if [[ ! -f "$KOKORO_VOICES" ]]; then
  curl -fsSL -L "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin" -o "$KOKORO_VOICES" || echo "Kokoro voices download skipped."
fi

echo "Running provider smoke checks (LLM, TTS, STT, Store)..."
python3 - <<'PY'
from webx.providers.llm_adapters import OllamaLLMProvider
from webx.providers.tts_adapters import KokoroLocalTTSProvider
from webx.providers.stt_adapters import WhisperLocalSTTProvider
from webx.providers.store_adapters import LocalFileStoreProvider

for p in [OllamaLLMProvider(), KokoroLocalTTSProvider(), WhisperLocalSTTProvider(), LocalFileStoreProvider()]:
    print(f"  {p.name:14s} -> {p.health()}")
PY
