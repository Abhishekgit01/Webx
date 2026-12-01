"""STT provider adapters: local faster-whisper / whisper.cpp and cloud stub."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
import urllib.request
import uuid
from pathlib import Path

from .base import ProviderError, STTProvider

# Candidate directories where whisper.cpp stores GGML model files.
_WHISPER_MODEL_DIRS = [
    Path.home() / ".local" / "share" / "whisper",
    Path.home() / ".local" / "share" / "whisper-cli",
    Path("/usr/share/whisper"),
    Path("/usr/share/whisper-cli"),
    Path("/usr/share/whisper.cpp"),
    Path("/opt/whisper"),
]


def _find_whisper_model(model_size: str) -> Path | None:
    """Return full path to a matching ggml model file, or None if not found."""
    stem = f"ggml-{model_size}.bin"
    for d in _WHISPER_MODEL_DIRS:
        candidate = d / stem
        if candidate.is_file():
            return candidate
    # Also honour WHISPER_MODEL_PATH env override.
    env_path = os.environ.get("WHISPER_MODEL_PATH")
    if env_path:
        p = Path(env_path)
        if p.is_file():
            return p
    return None


_SILENCE_HALLUCINATIONS = frozenset({
    "you",
    "you.",
    "you!",
    "thank you",
    "thank you.",
    "thanks for watching",
    "thanks for watching.",
    "bye",
    "bye.",
    "[blank_audio]",
    "(blank audio)",
    "...",
    ".",
})


def _filter_stt_text(text: str) -> str:
    clean = str(text or "").strip()
    if clean.lower() in _SILENCE_HALLUCINATIONS:
        return ""
    return clean


class WhisperLocalSTTProvider(STTProvider):
    """Local STT via faster-whisper (CPU or GPU per config) or whisper.cpp CLI."""

    def __init__(self, *, model_size: str = "base.en", device: str = "cpu") -> None:
        self.name = "whisper_local"
        self.scope = "local"
        self.model = model_size
        self.device = device
        self._whisper_model: object | None = None

    def health(self) -> dict[str, object]:
        try:
            import faster_whisper  # noqa: F401
            return {"ok": True, "provider": self.name, "detail": f"faster-whisper ({self.device})"}
        except ImportError:
            pass
        if shutil.which("whisper-cli") or shutil.which("whisper-cpp"):
            model_path = _find_whisper_model(self.model)
            detail = "whisper.cpp CLI ready" if model_path else "whisper.cpp CLI ready (model not found — set WHISPER_MODEL_PATH)"
            return {"ok": True, "provider": self.name, "detail": detail}
        return {"ok": False, "provider": self.name, "detail": "faster-whisper / whisper-cli not installed"}

    def _to_wav(self, path: Path) -> tuple[Path, bool]:
        """Convert *path* to 16 kHz mono WAV if it isn't already one.

        Returns (wav_path, is_tmp).  is_tmp=True means the caller must delete
        wav_path when done.  Uses ffmpeg when available; falls back to the
        original file (whisper-cli may still handle flac/mp3/ogg natively).
        """
        if path.suffix.lower() in (".wav",):
            return path, False
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            # whisper-cli supports flac/mp3/ogg natively; pass through.
            return path, False
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
            wav_path = Path(tf.name)
        try:
            subprocess.run(
                [ffmpeg, "-y", "-i", str(path), "-ar", "16000", "-ac", "1",
                 "-sample_fmt", "s16", str(wav_path)],
                capture_output=True, timeout=30, check=True,
            )
        except subprocess.CalledProcessError:
            wav_path.unlink(missing_ok=True)
            return path, False  # fall back to original
        return wav_path, True

    def transcribe(self, audio: bytes | str, lang: str = "en") -> str:
        path = Path(audio) if isinstance(audio, str) else None
        tmp_path: Path | None = None
        wav_tmp: Path | None = None
        try:
            if path is None:
                # Detect format from magic bytes; default to .webm (browser default).
                suffix = ".webm"
                if isinstance(audio, bytes):
                    if audio[:4] == b"RIFF":
                        suffix = ".wav"
                    elif audio[:4] == b"fLaC":
                        suffix = ".flac"
                    elif audio[:3] == b"ID3" or (len(audio) > 1 and audio[0] == 0xFF and audio[1] & 0xE0 == 0xE0):
                        suffix = ".mp3"
                with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tf:
                    tf.write(audio)
                    tmp_path = Path(tf.name)
                path = tmp_path

            try:
                from faster_whisper import WhisperModel

                # faster-whisper handles webm natively via libav.
                if self._whisper_model is None:
                    compute = "int8" if self.device == "cpu" else "float16"
                    self._whisper_model = WhisperModel(self.model, device=self.device, compute_type=compute)
                model = self._whisper_model
                eff_lang = str(lang or "en").strip().lower().split("-", 1)[0] or "en"
                try:
                    kw: dict[str, object] = {
                        "beam_size": 1,
                        "vad_filter": True,
                        "vad_parameters": {"min_silence_duration_ms": 400},
                        "condition_on_previous_text": False,
                        "no_speech_threshold": 0.6,
                        "log_prob_threshold": -1.0,
                    }
                    if eff_lang != "en":
                        kw["language"] = eff_lang
                    segments, _ = model.transcribe(str(path), **kw)
                except TypeError:
                    segments, _ = model.transcribe(str(path), beam_size=1)
                kept = []
                for seg in segments:
                    no_speech = getattr(seg, "no_speech_prob", 0.0)
                    avg_lp = getattr(seg, "avg_logprob", 0.0)
                    if isinstance(no_speech, (int, float)) and no_speech > 0.6:
                        continue
                    if isinstance(avg_lp, (int, float)) and avg_lp < -1.2:
                        continue
                    t = seg.text.strip()
                    if t:
                        kept.append(t)
                return _filter_stt_text(" ".join(kept))
            except ImportError:
                cli = shutil.which("whisper-cli") or shutil.which("whisper-cpp")
                if not cli:
                    raise ProviderError("No local Whisper runtime installed.")

                # whisper-cli only supports wav/flac/mp3/ogg — convert if needed.
                wav_path, is_wav_tmp = self._to_wav(path)
                if is_wav_tmp:
                    wav_tmp = wav_path

                model_path = _find_whisper_model(self.model)
                cmd = [cli, "-f", str(wav_path), "-nt"]
                eff_cli_lang = str(lang or "en").strip().lower().split("-", 1)[0]
                if eff_cli_lang and eff_cli_lang != "en":
                    cmd += ["-l", eff_cli_lang]
                elif not str(self.model or "").endswith(".en"):
                    cmd += ["-l", "auto"]
                if model_path:
                    cmd += ["-m", str(model_path)]
                proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60, check=True)
                return _filter_stt_text(proc.stdout)
        finally:
            if tmp_path and tmp_path.exists():
                tmp_path.unlink(missing_ok=True)
            if wav_tmp and wav_tmp.exists():
                wav_tmp.unlink(missing_ok=True)


class CloudSTTStubProvider(STTProvider):
    """Cloud STT adapter stub (off by default; implement endpoint when opting into cloud STT)."""

    def __init__(self, *, model: str = "whisper-1") -> None:
        self.name = "cloud_stt_stub"
        self.scope = "cloud"
        self.model = model

    def health(self) -> dict[str, object]:
        return {"ok": False, "provider": self.name, "detail": "Cloud STT stub (not enabled)"}

    def transcribe(self, audio: bytes | str, lang: str = "en") -> str:
        raise ProviderError("Cloud STT stub is not configured.")


def elevenlabs_transcribe_indic(audio_bytes: bytes, suffix: str = ".webm", lang: str = "kn") -> str | None:
    """Transcribe Indic speech via ElevenLabs scribe_v3 when ELEVENLABS_API_KEY is configured."""
    key = str(os.environ.get("ELEVENLABS_API_KEY") or "").strip()
    if not key or not audio_bytes:
        return None
    eff_lang = str(lang or "kn").strip().lower().split("-", 1)[0] or "kn"
    boundary = f"----WebxBoundary{uuid.uuid4().hex}"
    ext = suffix.lstrip(".") or "webm"
    mime = "audio/wav" if ext == "wav" else "audio/webm"
    parts = [
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"model_id\"\r\n\r\nscribe_v3\r\n".encode("utf-8"),
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"language_code\"\r\n\r\n{eff_lang}\r\n".encode("utf-8"),
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"speech.{ext}\"\r\nContent-Type: {mime}\r\n\r\n".encode("utf-8"),
        audio_bytes,
        f"\r\n--{boundary}--\r\n".encode("utf-8"),
    ]
    body = b"".join(parts)
    req = urllib.request.Request(
        "https://api.elevenlabs.io/v1/speech-to-text",
        data=body,
        headers={
            "xi-api-key": key,
            "Content-Type": f"multipart/form-data; boundary={boundary}",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=8.0) as resp:
            if getattr(resp, "status", 200) >= 400:
                return None
            data = json.loads(resp.read().decode("utf-8"))
            txt = str((data or {}).get("text") or "").strip()
            return txt or None
    except Exception:
        return None


elevenlabs_transcribe_kannada = elevenlabs_transcribe_indic
