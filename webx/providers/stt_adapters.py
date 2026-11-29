"""STT provider adapters: local faster-whisper / whisper.cpp and cloud stub."""

from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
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


class WhisperLocalSTTProvider(STTProvider):
    """Local STT via faster-whisper (CPU or GPU per config) or whisper.cpp CLI."""

    def __init__(self, *, model_size: str = "base.en", device: str = "cpu") -> None:
        self.name = "whisper_local"
        self.scope = "local"
        self.model = model_size
        self.device = device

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

    def transcribe(self, audio: bytes | str) -> str:
        path = Path(audio) if isinstance(audio, str) else None
        tmp_path: Path | None = None
        try:
            if path is None:
                with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
                    tf.write(audio)
                    tmp_path = Path(tf.name)
                path = tmp_path

            try:
                from faster_whisper import WhisperModel

                compute = "int8" if self.device == "cpu" else "float16"
                model = WhisperModel(self.model, device=self.device, compute_type=compute)
                segments, _ = model.transcribe(str(path), beam_size=1)
                return " ".join(seg.text.strip() for seg in segments).strip()
            except ImportError:
                cli = shutil.which("whisper-cli") or shutil.which("whisper-cpp")
                if not cli:
                    raise ProviderError("No local Whisper runtime installed.")
                # Resolve model file path; pass -m explicitly so CWD doesn't matter.
                model_path = _find_whisper_model(self.model)
                cmd = [cli, "-f", str(path), "-nt"]
                if model_path:
                    cmd += ["-m", str(model_path)]
                proc = subprocess.run(cmd, capture_output=True, text=True, timeout=20, check=True)
                return proc.stdout.strip()
        finally:
            if tmp_path and tmp_path.exists():
                tmp_path.unlink(missing_ok=True)


class CloudSTTStubProvider(STTProvider):
    """Cloud STT adapter stub (off by default; implement endpoint when opting into cloud STT)."""

    def __init__(self, *, model: str = "whisper-1") -> None:
        self.name = "cloud_stt_stub"
        self.scope = "cloud"
        self.model = model

    def health(self) -> dict[str, object]:
        return {"ok": False, "provider": self.name, "detail": "Cloud STT stub (not enabled)"}

    def transcribe(self, audio: bytes | str) -> str:
        raise ProviderError("Cloud STT stub is not configured.")
