# Local-first setup for Webx on Windows PowerShell (RTX 3050 4GB/6GB target).
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path))

Write-Host "=== Webx Local Setup ==="
$vram = 0
if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
    $vram = [int]((nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits | Select-Object -First 1).Trim())
    $gpu = (nvidia-smi --query-gpu=name --format=csv,noheader | Select-Object -First 1).Trim()
    Write-Host "Detected GPU: $gpu ($vram MiB VRAM)"
}

if ($vram -ge 5500) {
    $model = "qwen2.5:3b"
    Write-Host "Recommended model tier: 6GB VRAM (~3-4B) -> $model"
} else {
    $model = "qwen2.5:1.5b"
    Write-Host "Recommended model tier: <=4GB VRAM (~2B) -> $model"
}

if (Get-Command ollama -ErrorAction SilentlyContinue) {
    ollama pull $model
} else {
    Write-Host "Ollama not installed. Install from https://ollama.com"
}

New-Item -ItemType Directory -Force -Path "assets/models" | Out-Null
if (-not (Test-Path "assets/models/kokoro-v1.0.onnx")) {
    try { Invoke-WebRequest -Uri "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx" -OutFile "assets/models/kokoro-v1.0.onnx" } catch {}
}
if (-not (Test-Path "assets/models/voices-v1.0.bin")) {
    try { Invoke-WebRequest -Uri "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin" -OutFile "assets/models/voices-v1.0.bin" } catch {}
}

python -c "from webx.providers.llm_adapters import OllamaLLMProvider; from webx.providers.tts_adapters import KokoroLocalTTSProvider; from webx.providers.stt_adapters import WhisperLocalSTTProvider; [print(p.name, p.health()) for p in [OllamaLLMProvider(), KokoroLocalTTSProvider(), WhisperLocalSTTProvider()]]"
