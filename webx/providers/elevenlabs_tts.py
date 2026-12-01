"""Hybrid ElevenLabs (eleven_flash_v2_5) TTS provider with automatic local Underdog Woof failover."""

from __future__ import annotations

import base64
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import threading
from typing import Any, Callable, Iterator
import urllib.request

from ..pii import contains_sensitive_pii
from .base import ProviderError, TTSProvider
from .tts_woof import WoofLocalTTSProvider, format_for_speech

DEFAULT_JUNO_VOICE = "21m00Tcm4TlvDq8ikWAM"  # Rachel
DEFAULT_MIRA_VOICE = "pNInz6obpgDQGcFmaJgB"  # Adam
DEFAULT_MODEL_ID = "eleven_flash_v2_5"
FALLBACK_MULTILINGUAL_MODEL = "eleven_v4_turbo"
INDIC_FALLBACK_MODEL = "eleven_v3"
KANNADA_FALLBACK_MODEL = INDIC_FALLBACK_MODEL
INDIC_LANG_CODES = frozenset({"kn", "hi", "ta", "te", "ml", "mr", "bn"})
_KANNADA_RE = re.compile(r"[\u0C80-\u0CFF]")
_INDIC_SCRIPT_REGEXES = (
    ("kn", _KANNADA_RE),
    ("ta", re.compile(r"[\u0B80-\u0BFF]")),
    ("te", re.compile(r"[\u0C00-\u0C7F]")),
    ("ml", re.compile(r"[\u0D00-\u0D7F]")),
    ("bn", re.compile(r"[\u0980-\u09FF]")),
    ("hi", re.compile(r"[\u0900-\u097F]")),
)


def contains_kannada(text: str) -> bool:
    return bool(_KANNADA_RE.search(str(text or "")))


def detect_indic_script(text: str) -> str:
    s = str(text or "")
    for code, rx in _INDIC_SCRIPT_REGEXES:
        if rx.search(s):
            return code
    return ""


def resolve_tts_lang(text: str, lang: str = "en") -> str:
    raw_lang = str(lang or "en").strip().lower().split("-", 1)[0]
    if raw_lang and raw_lang != "en":
        return raw_lang
    detected = detect_indic_script(text)
    if detected:
        return detected
    return "en"
FLASH_V2_5_LANGUAGES = frozenset({
    "en", "ja", "zh", "de", "hi", "fr", "ko", "pt", "it", "es", "id", "nl", "tr",
    "fil", "pl", "sv", "bg", "ro", "ar", "cs", "el", "fi", "hr", "ms", "sk",
    "da", "ta", "uk", "ru", "hu", "no", "vi",
})

__all__ = ["DEFAULT_JUNO_VOICE", "DEFAULT_MIRA_VOICE", "DEFAULT_MODEL_ID", "ElevenLabsTTSProvider", "HybridTTSProvider", "contains_sensitive_pii"]


class ElevenLabsTTSProvider(TTSProvider):
    """Optional cloud ElevenLabs TTS (eleven_flash_v2_5) using Python stdlib urllib.request."""

    def __init__(
        self,
        *,
        api_key: str | None = None,
        model_id: str = DEFAULT_MODEL_ID,
        timeout: float = 3.5,
        request_fn: Callable[[urllib.request.Request, float], bytes] | None = None,
        stream_fn: Callable[[str, dict[str, Any], dict[str, str], float], Iterator[bytes]] | None = None,
    ) -> None:
        self._explicit_key = api_key
        self.model_id = model_id
        self.timeout = timeout
        self._request_fn = request_fn
        self._stream_fn = stream_fn
        self._conn_lock = threading.Lock()
        self._https_conn: http.client.HTTPSConnection | None = None
        self.name = "elevenlabs"
        self.scope = "cloud"
        self.model = model_id

    @property
    def api_key(self) -> str:
        if self._explicit_key is not None:
            return str(self._explicit_key).strip()
        return str(os.environ.get("ELEVENLABS_API_KEY") or "").strip()

    def voice_id_for(self, voice: str = "Juno") -> str:
        v = str(voice or "Juno").strip().lower()
        if v == "mira":
            return str(os.environ.get("ELEVENLABS_VOICE_MIRA") or DEFAULT_MIRA_VOICE).strip()
        return str(os.environ.get("ELEVENLABS_VOICE_JUNO") or DEFAULT_JUNO_VOICE).strip()

    def health(self) -> dict[str, Any]:
        configured = bool(self.api_key)
        return {
            "ok": configured,
            "provider": self.name,
            "detail": f"ElevenLabs ({self.model_id}) configured" if configured else "ELEVENLABS_API_KEY not set",
        }

    def model_for_language(self, language: str = "en") -> str:
        lang = str(language or "en").strip().lower()[:5]
        base = lang.split("-", 1)[0]
        if base in INDIC_LANG_CODES or (base and base not in FLASH_V2_5_LANGUAGES):
            return FALLBACK_MULTILINGUAL_MODEL
        return self.model_id

    @staticmethod
    def build_voice_settings(model_id: str, speed: float | None = None) -> dict[str, Any]:
        """v4/v3 models reject speed/style with HTTP 422; only pass stability & similarity_boost."""
        if str(model_id or "").startswith(("eleven_v4", "eleven_v3")):
            return {"stability": 0.5, "similarity_boost": 0.75}
        settings: dict[str, Any] = {"stability": 0.45, "similarity_boost": 0.75}
        if speed is not None:
            settings["speed"] = ElevenLabsTTSProvider.clamp_speed(speed)
        return settings

    def synthesize(self, text: str, voice: str = "Juno", language: str = "en") -> bytes:
        key = self.api_key
        if not key:
            raise ProviderError("ELEVENLABS_API_KEY not configured")
        raw = str(text or "")
        if contains_sensitive_pii(raw):
            raise ProviderError("Refusing cloud TTS: text contains PII or secrets")
        clean = format_for_speech(raw) or raw.strip()
        if not clean:
            clean = "Done."
        if contains_sensitive_pii(clean):
            raise ProviderError("Refusing cloud TTS: normalized text contains PII or secrets")
        vid = self.voice_id_for(voice)
        eff_lang = resolve_tts_lang(clean, language)
        chosen_model = self.model_for_language(eff_lang)
        url = f"https://api.elevenlabs.io/v1/text-to-speech/{vid}"
        payload_dict: dict[str, Any] = {
            "text": clean,
            "model_id": chosen_model,
            "output_format": "mp3_44100_128",
            "voice_settings": self.build_voice_settings(chosen_model),
        }
        if eff_lang and eff_lang != "en":
            payload_dict["language_code"] = eff_lang
        body = json.dumps(payload_dict).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=body,
            headers={
                "xi-api-key": key,
                "Content-Type": "application/json",
                "Accept": "audio/mpeg",
            },
            method="POST",
        )
        try:
            if self._request_fn is not None:
                audio = self._request_fn(req, self.timeout)
            else:
                with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                    if getattr(resp, "status", 200) >= 400:
                        raise ProviderError(f"ElevenLabs HTTP {resp.status}")
                    audio = resp.read()
            if not audio:
                raise ProviderError("ElevenLabs returned empty audio")
            return audio
        except ProviderError:
            raise
        except Exception as exc:
            raise ProviderError(f"ElevenLabs synthesis failed: {exc}") from exc

    @staticmethod
    def clamp_speed(speed: float) -> float:
        try:
            s = float(speed)
        except Exception:
            s = 1.14
        return max(0.7, min(1.2, s))

    def stream_synthesize(
        self,
        text: str,
        voice: str = "Juno",
        language: str = "en",
        speed: float = 1.14,
    ) -> Iterator[bytes]:
        """Stream raw mp3_22050_32 chunks over a persistent keep-alive HTTPS connection."""
        key = self.api_key
        if not key:
            raise ProviderError("ELEVENLABS_API_KEY not configured")
        raw = str(text or "")
        if contains_sensitive_pii(raw):
            raise ProviderError("Refusing cloud TTS: text contains PII or secrets")
        clean = format_for_speech(raw) or raw.strip() or "Done."
        if contains_sensitive_pii(clean):
            raise ProviderError("Refusing cloud TTS: normalized text contains PII or secrets")

        vid = self.voice_id_for(voice)
        eff_lang = resolve_tts_lang(clean, language)
        chosen_model = self.model_for_language(eff_lang)
        clamped_speed = self.clamp_speed(speed)
        path = f"/v1/text-to-speech/{vid}/stream?output_format=mp3_22050_32"
        url = f"https://api.elevenlabs.io{path}"

        def _make_payload(model_id: str) -> dict[str, Any]:
            d: dict[str, Any] = {
                "text": clean,
                "model_id": model_id,
                "voice_settings": self.build_voice_settings(model_id, speed=clamped_speed),
            }
            if eff_lang and eff_lang != "en":
                d["language_code"] = eff_lang
            return d

        payload_dict = _make_payload(chosen_model)

        headers = {
            "xi-api-key": key,
            "Content-Type": "application/json",
            "Accept": "audio/mpeg",
            "Connection": "keep-alive",
        }

        if self._stream_fn is not None:
            yield from self._stream_fn(url, payload_dict, headers, self.timeout)
            return

        candidate_models = [chosen_model]
        if eff_lang != "en" and chosen_model == FALLBACK_MULTILINGUAL_MODEL:
            candidate_models.append(INDIC_FALLBACK_MODEL)

        with self._conn_lock:
            for model_candidate in candidate_models:
                body = json.dumps(_make_payload(model_candidate)).encode("utf-8")
                rejected_model = False
                for attempt in range(2):
                    try:
                        if self._https_conn is None:
                            self._https_conn = http.client.HTTPSConnection("api.elevenlabs.io", timeout=self.timeout)
                        self._https_conn.request("POST", path, body=body, headers=headers)
                        resp = self._https_conn.getresponse()
                        if resp.status >= 400:
                            resp.read()
                            if resp.status in (400, 404, 422) and model_candidate != candidate_models[-1]:
                                rejected_model = True
                                break
                            raise ProviderError(f"ElevenLabs stream HTTP {resp.status}")
                        got_any = False
                        while True:
                            chunk = resp.read(4096)
                            if not chunk:
                                break
                            got_any = True
                            yield chunk
                        if not got_any:
                            raise ProviderError("ElevenLabs stream returned empty audio")
                        return
                    except ProviderError:
                        raise
                    except Exception as exc:
                        try:
                            if self._https_conn is not None:
                                self._https_conn.close()
                        except Exception:
                            pass
                        self._https_conn = None
                        if attempt == 1:
                            if model_candidate != candidate_models[-1]:
                                rejected_model = True
                                break
                            raise ProviderError(f"ElevenLabs stream failed: {exc}") from exc
                if not rejected_model:
                    break


class HybridTTSProvider(TTSProvider):
    """Tries ElevenLabs (auto/elevenlabs) when key+PII-safe, with automatic Underdog Woof failover."""

    def __init__(
        self,
        *,
        elevenlabs: ElevenLabsTTSProvider | None = None,
        local_woof: WoofLocalTTSProvider | None = None,
        tts_mode: str = "auto",
    ) -> None:
        self.elevenlabs = elevenlabs or ElevenLabsTTSProvider()
        self.local_woof = local_woof or WoofLocalTTSProvider(voice="Juno")
        self.tts_mode = tts_mode if tts_mode in ("auto", "local_only", "elevenlabs") else "auto"
        self.name = "hybrid"
        self.scope = "hybrid"
        self.model = "elevenlabs+woof_local"

    def health(self) -> dict[str, Any]:
        woof_h = self.local_woof.health()
        el_h = self.elevenlabs.health()
        return {
            "ok": bool(woof_h.get("ok") or el_h.get("ok")),
            "provider": "hybrid" if el_h.get("ok") else "woof_local",
            "elevenlabs_configured": bool(el_h.get("ok")),
            "tts_mode": self.tts_mode,
            "detail": f"{el_h.get('detail')} | {woof_h.get('detail')}",
        }

    def warmup(self, voice: str = "") -> bool:
        return self.local_woof.warmup(voice=voice)

    def synthesize_with_meta(
        self,
        text: str,
        *,
        voice: str = "Juno",
        tts_mode: str | None = None,
        language: str = "en",
    ) -> dict[str, Any]:
        mode = (tts_mode or self.tts_mode or "auto").strip().lower()
        if mode not in ("auto", "local_only", "elevenlabs"):
            mode = "auto"

        clean = format_for_speech(text) or str(text or "").strip() or "Done."
        fallback_used = False

        if mode != "local_only" and self.elevenlabs.api_key and not contains_sensitive_pii(text):
            try:
                chosen_model = self.elevenlabs.model_for_language(language)
                mp3 = self.elevenlabs.synthesize(clean, voice=voice, language=language)
                return {
                    "audio_bytes": mp3,
                    "audio_b64": base64.b64encode(mp3).decode("ascii"),
                    "mime_type": "audio/mpeg",
                    "provider": "elevenlabs",
                    "model": f"elevenlabs/{chosen_model}",
                    "fallback_used": False,
                }
            except Exception:
                fallback_used = True
        elif mode == "elevenlabs":
            fallback_used = True

        wav = self.local_woof.synthesize(clean, voice=voice)
        v_norm = (voice or "Juno").strip().capitalize()
        return {
            "audio_bytes": wav,
            "audio_b64": base64.b64encode(wav).decode("ascii"),
            "mime_type": "audio/wav",
            "provider": "woof_local",
            "model": f"Underdog-Woof-{v_norm}",
            "fallback_used": fallback_used,
        }

    def synthesize(self, text: str, voice: str = "Juno") -> bytes:
        return self.synthesize_with_meta(text, voice=voice)["audio_bytes"]

    @staticmethod
    def cache_dir() -> Path:
        d = Path(__file__).resolve().parent.parent.parent / ".webx_cache" / "tts"
        d.mkdir(parents=True, exist_ok=True)
        return d

    def _cache_path(self, clean_text: str, voice: str, ext: str) -> Path:
        digest = hashlib.sha256(f"{voice.strip().lower()}:{clean_text}".encode("utf-8")).hexdigest()[:24]
        return self.cache_dir() / f"{digest}.{ext}"

    def warmup_phrase(self, text: str, voice: str = "Juno") -> Path:
        clean = format_for_speech(text) or str(text or "").strip() or "Done."
        wav_path = self._cache_path(clean, voice, "wav")
        if not wav_path.exists():
            wav = self.local_woof.synthesize(clean, voice=voice)
            wav_path.write_bytes(wav)
        return wav_path

    def stream_synthesize_chunks(
        self,
        text: str,
        *,
        voice: str = "Juno",
        speed: float = 1.14,
        tts_mode: str | None = None,
        language: str = "en",
    ) -> tuple[str, Iterator[bytes]]:
        """Return (mime_type, chunk_iterator) using cache -> ElevenLabs keep-alive stream -> local Woof."""
        mode = (tts_mode or self.tts_mode or "auto").strip().lower()
        clean = format_for_speech(text) or str(text or "").strip() or "Done."
        eff_lang = resolve_tts_lang(clean, language)

        # Instant <15ms disk cache hit for warmed micro-acknowledgements (English only)
        if eff_lang == "en":
            cached_wav = self._cache_path(clean, voice, "wav")
            if cached_wav.exists():
                data = cached_wav.read_bytes()
                return "audio/wav", iter([data])

        if mode != "local_only" and self.elevenlabs.api_key and not contains_sensitive_pii(text):
            try:
                it = self.elevenlabs.stream_synthesize(clean, voice=voice, language=eff_lang, speed=speed)
                first_chunk = next(it)

                def _gen() -> Iterator[bytes]:
                    yield first_chunk
                    yield from it

                return "audio/mpeg", _gen()
            except Exception:
                pass

        wav = self.local_woof.synthesize(clean, voice=voice)
        return "audio/wav", iter([wav])
