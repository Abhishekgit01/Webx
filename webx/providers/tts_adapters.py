"""TTS provider adapters: Kokoro ONNX (CPU), Piper (CLI), and ElevenLabs (cloud opt-in)."""

from __future__ import annotations

import io
import os
import shutil
import subprocess
import wave
from pathlib import Path

import httpx

from ..pii import contains_sensitive_pii
from .base import ProviderError, TTSProvider


class KokoroLocalTTSProvider(TTSProvider):
    """Local CPU TTS using kokoro-onnx (fail-soft if package or model files are absent)."""

    def __init__(
        self,
        *,
        model_path: str = "assets/models/kokoro-v1.0.onnx",
        voices_path: str = "assets/models/voices-v1.0.bin",
        voice: str = "af_heart",
    ) -> None:
        self.name = "kokoro_local"
        self.scope = "local"
        self.model = "kokoro-v1.0.onnx"
        self.model_path = Path(model_path)
        self.voices_path = Path(voices_path)
        self.voice = voice

    def health(self) -> dict[str, object]:
        try:
            import kokoro_onnx  # noqa: F401
        except ImportError:
            return {"ok": False, "provider": self.name, "detail": "kokoro-onnx not installed"}
        if not (self.model_path.exists() and self.voices_path.exists()):
            return {"ok": False, "provider": self.name, "detail": "Kokoro model files not downloaded"}
        return {"ok": True, "provider": self.name, "detail": "CPU kokoro-onnx ready"}

    def synthesize(self, text: str, voice: str = "") -> bytes:
        try:
            import numpy as np
            from kokoro_onnx import Kokoro
        except ImportError as exc:
            raise ProviderError("kokoro-onnx is not installed.") from exc
        if not (self.model_path.exists() and self.voices_path.exists()):
            raise ProviderError("Kokoro model files are missing.")
        kokoro = Kokoro(str(self.model_path), str(self.voices_path))
        samples, sample_rate = kokoro.create(text, voice=voice or self.voice, speed=1.0, lang="en-us")
        pcm = (np.clip(samples, -1.0, 1.0) * 32767.0).astype("<i2")
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(int(sample_rate))
            wf.writeframes(pcm.tobytes())
        return buf.getvalue()


class PiperLocalTTSProvider(TTSProvider):
    """Optional local CPU TTS via Piper CLI (note: Piper uses espeak-ng, which is GPL-3.0)."""

    def __init__(self, *, model_path: str = "assets/models/en_US-lessac-medium.onnx") -> None:
        self.name = "piper_local"
        self.scope = "local"
        self.model = Path(model_path).name
        self.model_path = Path(model_path)

    def health(self) -> dict[str, object]:
        exe = shutil.which("piper")
        if not exe:
            return {"ok": False, "provider": self.name, "detail": "piper binary not found"}
        if not self.model_path.exists():
            return {"ok": False, "provider": self.name, "detail": f"model not found: {self.model_path}"}
        return {"ok": True, "provider": self.name, "detail": "piper CLI ready (espeak-ng GPL-3.0)"}

    def synthesize(self, text: str, voice: str = "") -> bytes:
        exe = shutil.which("piper")
        if not exe or not self.model_path.exists():
            raise ProviderError("Piper TTS is not available.")
        proc = subprocess.run(
            [exe, "--model", str(self.model_path), "--output_file", "-"],
            input=text.encode("utf-8"),
            capture_output=True,
            timeout=20,
            check=True,
        )
        return proc.stdout


class ElevenLabsTTSProvider(TTSProvider):
    """ElevenLabs cloud TTS adapter (off unless ELEVENLABS_API_KEY + cloud opt-in)."""

    def __init__(
        self,
        *,
        api_key: str = "",
        voice_id: str = "21m00Tcm4TlvDq8ikWAM",
        model_id: str = "eleven_turbo_v2_5",
    ) -> None:
        self.name = "elevenlabs"
        self.scope = "cloud"
        self.model = model_id
        self.api_key = api_key or os.getenv("ELEVENLABS_API_KEY", "").strip()
        self.voice_id = voice_id

    def health(self) -> dict[str, object]:
        return {
            "ok": bool(self.api_key),
            "provider": self.name,
            "detail": "configured" if self.api_key else "ELEVENLABS_API_KEY not set",
        }

    def synthesize(self, text: str, voice: str = "") -> bytes:
        if not self.api_key:
            raise ProviderError("ELEVENLABS_API_KEY not set.")
        if contains_sensitive_pii(text):
            raise ProviderError("Refusing cloud TTS: text contains PII or secrets.")
        vid = voice or self.voice_id
        url = f"https://api.elevenlabs.io/v1/text-to-speech/{vid}"
        r = httpx.post(
            url,
            params={"output_format": "mp3_44100_128"},
            headers={"xi-api-key": self.api_key, "accept": "audio/mpeg"},
            json={
                "text": text,
                "model_id": self.model,
                "voice_settings": {"stability": 0.48, "similarity_boost": 0.78, "style": 0.15, "use_speaker_boost": True},
            },
            timeout=25.0,
        )
        r.raise_for_status()
        return r.content
