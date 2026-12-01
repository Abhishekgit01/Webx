"""ProviderRouter: ordered fallback chains, local-only policy, taint guard, and receipts."""

from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any

import yaml

from ..config import Settings, load_settings
from ..events import EventBus
from .base import LLMProvider, SchemaValidationError, STTProvider, StoreProvider, TTSProvider
from .llm_adapters import (
    AnthropicLLMProvider,
    BedrockLLMProvider,
    OllamaLLMProvider,
    OpenAICompatibleLLMProvider,
)
from .store_adapters import AWSStoreProvider, LocalFileStoreProvider
from .stt_adapters import CloudSTTStubProvider, WhisperLocalSTTProvider
from .tts_adapters import ElevenLabsTTSProvider, KokoroLocalTTSProvider, PiperLocalTTSProvider
from .tts_woof import WoofLocalTTSProvider

DEFAULT_CONFIG_PATH = Path(__file__).resolve().parent.parent.parent / "providers.yaml"


def load_provider_config(path: Path | None = None) -> dict[str, Any]:
    cfg_path = path or DEFAULT_CONFIG_PATH
    if cfg_path.exists():
        data = yaml.safe_load(cfg_path.read_text(encoding="utf-8")) or {}
    else:
        data = {}
    if os.getenv("WEBX_ALLOW_CLOUD", "").lower() in {"1", "true", "yes"}:
        data.setdefault("policy", {})["allow_cloud"] = True
        data["policy"]["local_only"] = False
    return data


def _build_llm(entry: dict[str, Any], settings: Settings, num_ctx: int) -> LLMProvider | None:
    kind = entry.get("type")
    if kind == "ollama":
        return OllamaLLMProvider(
            name=entry.get("name", "ollama"),
            base_url=os.getenv("OLLAMA_HOST", entry.get("base_url", "http://localhost:11434/v1")),
            model=os.getenv("WEBX_OLLAMA_MODEL") or os.getenv("OLLAMA_MODEL", entry.get("model", "bonsai-2:4b")),
            num_ctx=num_ctx,
        )
    if kind == "openai":
        return OpenAICompatibleLLMProvider(
            name=entry.get("name", "openai"),
            base_url=entry.get("base_url", "https://api.openai.com/v1"),
            model=entry.get("model", settings.openai_model),
            api_key=settings.openai_api_key,
            scope="cloud",
            num_ctx=num_ctx,
        )
    if kind == "anthropic":
        return AnthropicLLMProvider(model=entry.get("model", settings.anthropic_model), api_key=settings.anthropic_api_key)
    if kind == "bedrock":
        return BedrockLLMProvider(model=entry.get("model", "anthropic.claude-3-5-haiku-20241022-v1:0"), region=entry.get("region", "us-east-1"))
    return None


def _build_tts(entry: dict[str, Any], settings: Settings) -> TTSProvider | None:
    kind = entry.get("type")
    if kind == "woof_local":
        return WoofLocalTTSProvider(voice=entry.get("voice", "Juno"))
    if kind == "kokoro_local":
        return KokoroLocalTTSProvider(voice=entry.get("voice", "af_heart"))
    if kind == "piper_local":
        return PiperLocalTTSProvider()
    if kind == "elevenlabs":
        return ElevenLabsTTSProvider(
            api_key=settings.elevenlabs_api_key,
            voice_id=entry.get("voice_id", settings.elevenlabs_voice_id),
            model_id=entry.get("model_id", settings.elevenlabs_model),
        )
    return None


def _build_stt(entry: dict[str, Any]) -> STTProvider | None:
    kind = entry.get("type")
    if kind == "whisper_local":
        return WhisperLocalSTTProvider(model_size=entry.get("model_size", "base.en"), device=entry.get("device", "cpu"))
    if kind == "cloud_stt_stub":
        return CloudSTTStubProvider()
    return None


def _build_store(entry: dict[str, Any], settings: Settings) -> StoreProvider | None:
    kind = entry.get("type")
    if kind == "local_file":
        return LocalFileStoreProvider(base_dir=Path(settings.artifacts_dir) / "runs")
    if kind == "aws_sam":
        return AWSStoreProvider(settings=settings)
    return None


class ProviderRouter:
    """Routes capability calls across ordered local-first chains with taint & policy enforcement."""

    def __init__(
        self,
        *,
        config: dict[str, Any] | None = None,
        settings: Settings | None = None,
        bus: EventBus | None = None,
        chains: dict[str, list[Any]] | None = None,
    ) -> None:
        self.settings = settings or load_settings()
        self.config = config if config is not None else load_provider_config()
        self.bus = bus
        self.receipts: list[dict[str, Any]] = []
        self._chains = chains if chains is not None else self._build_chains()

    def _build_chains(self) -> dict[str, list[Any]]:
        llm_cfg = self.config.get("llm") or {}
        num_ctx = int(llm_cfg.get("num_ctx", 2048))
        chains: dict[str, list[Any]] = {"llm": [], "tts": [], "stt": [], "store": []}
        for entry in llm_cfg.get("chain") or []:
            if entry.get("enabled", True):
                p = _build_llm(entry, self.settings, num_ctx)
                if p:
                    chains["llm"].append(p)
        for entry in (self.config.get("tts") or {}).get("chain") or []:
            if entry.get("enabled", True):
                p = _build_tts(entry, self.settings)
                if p:
                    chains["tts"].append(p)
        for entry in (self.config.get("stt") or {}).get("chain") or []:
            if entry.get("enabled", True):
                p = _build_stt(entry)
                if p:
                    chains["stt"].append(p)
        for entry in (self.config.get("store") or {}).get("chain") or []:
            if entry.get("enabled", True):
                p = _build_store(entry, self.settings)
                if p:
                    chains["store"].append(p)
        return chains

    def _cloud_allowed(self, *, sensitive: bool, user_approved_cloud: bool) -> bool:
        policy = self.config.get("policy") or {}
        allow_cloud = bool(policy.get("allow_cloud", False)) and not bool(policy.get("local_only", True))
        if not allow_cloud and not user_approved_cloud:
            return False
        if sensitive and bool(policy.get("sensitive_requires_approval", True)) and not user_approved_cloud:
            return False
        return True

    def _record_event(
        self,
        *,
        capability: str,
        provider: Any,
        latency_ms: int,
        bytes_in: int,
        bytes_out: int,
        ok: bool,
        detail: str = "",
    ) -> None:
        entry = {
            "capability": capability,
            "provider": getattr(provider, "name", "unknown"),
            "model": getattr(provider, "model", ""),
            "latency_ms": latency_ms,
            "bytes_in": bytes_in,
            "bytes_out": bytes_out,
            "scope": getattr(provider, "scope", "local"),
            "ok": ok,
            "detail": detail,
        }
        self.receipts.append(entry)
        if self.bus:
            self.bus.emit(
                "provider",
                f"{capability}:{entry['provider']} ({entry['scope']})",
                status="success" if ok else "warn",
                detail=detail or f"{latency_ms}ms · in={bytes_in}B out={bytes_out}B",
                data=entry,
            )

    def generate_structured(
        self,
        messages: list[dict[str, str]],
        json_schema: dict[str, Any],
        *,
        max_tokens: int | None = None,
        timeout: float | None = None,
        sensitive: bool = False,
        user_approved_cloud: bool = False,
    ) -> dict[str, Any] | None:
        llm_cfg = self.config.get("llm") or {}
        tok = max_tokens or int(llm_cfg.get("max_tokens", 160))
        tmo = timeout or float(llm_cfg.get("timeout_s", 15.0))
        bytes_in = len(json.dumps(messages).encode("utf-8"))
        allow_cloud = self._cloud_allowed(sensitive=sensitive, user_approved_cloud=user_approved_cloud)

        for provider in self._chains.get("llm", []):
            if getattr(provider, "scope", "local") == "cloud" and not allow_cloud:
                continue
            h = provider.health()
            if not h.get("ok"):
                continue
            for attempt in range(2):  # Retry once on schema error, then fall through
                t0 = time.monotonic()
                try:
                    out = provider.generate_structured(messages, json_schema, max_tokens=tok, timeout=tmo)
                    bytes_out = len(json.dumps(out).encode("utf-8"))
                    self._record_event(
                        capability="llm",
                        provider=provider,
                        latency_ms=round((time.monotonic() - t0) * 1000),
                        bytes_in=bytes_in,
                        bytes_out=bytes_out,
                        ok=True,
                    )
                    return out
                except SchemaValidationError as exc:
                    self._record_event(
                        capability="llm",
                        provider=provider,
                        latency_ms=round((time.monotonic() - t0) * 1000),
                        bytes_in=bytes_in,
                        bytes_out=0,
                        ok=False,
                        detail=f"attempt {attempt+1}: {exc}",
                    )
                    continue
                except Exception as exc:
                    self._record_event(
                        capability="llm",
                        provider=provider,
                        latency_ms=round((time.monotonic() - t0) * 1000),
                        bytes_in=bytes_in,
                        bytes_out=0,
                        ok=False,
                        detail=str(exc)[:140],
                    )
                    break
        return None

    def synthesize(
        self,
        text: str,
        *,
        voice: str = "",
        sensitive: bool = False,
        user_approved_cloud: bool = False,
    ) -> bytes | None:
        bytes_in = len(text.encode("utf-8"))
        allow_cloud = self._cloud_allowed(sensitive=sensitive, user_approved_cloud=user_approved_cloud)
        for provider in self._chains.get("tts", []):
            if getattr(provider, "scope", "local") == "cloud" and not allow_cloud:
                continue
            if not provider.health().get("ok"):
                continue
            t0 = time.monotonic()
            try:
                audio = provider.synthesize(text, voice=voice)
                self._record_event(
                    capability="tts",
                    provider=provider,
                    latency_ms=round((time.monotonic() - t0) * 1000),
                    bytes_in=bytes_in,
                    bytes_out=len(audio),
                    ok=True,
                )
                return audio
            except Exception as exc:
                self._record_event(
                    capability="tts",
                    provider=provider,
                    latency_ms=round((time.monotonic() - t0) * 1000),
                    bytes_in=bytes_in,
                    bytes_out=0,
                    ok=False,
                    detail=str(exc)[:140],
                )
        return None

    def transcribe(
        self,
        audio: bytes | str,
        *,
        sensitive: bool = False,
        user_approved_cloud: bool = False,
    ) -> str | None:
        bytes_in = len(audio) if isinstance(audio, (bytes, bytearray)) else Path(audio).stat().st_size if Path(audio).exists() else 0
        allow_cloud = self._cloud_allowed(sensitive=sensitive, user_approved_cloud=user_approved_cloud)
        for provider in self._chains.get("stt", []):
            if getattr(provider, "scope", "local") == "cloud" and not allow_cloud:
                continue
            if not provider.health().get("ok"):
                continue
            t0 = time.monotonic()
            try:
                text = provider.transcribe(audio)
                self._record_event(
                    capability="stt",
                    provider=provider,
                    latency_ms=round((time.monotonic() - t0) * 1000),
                    bytes_in=bytes_in,
                    bytes_out=len(text.encode("utf-8")),
                    ok=True,
                )
                return text
            except Exception as exc:
                self._record_event(
                    capability="stt",
                    provider=provider,
                    latency_ms=round((time.monotonic() - t0) * 1000),
                    bytes_in=bytes_in,
                    bytes_out=0,
                    ok=False,
                    detail=str(exc)[:140],
                )
        return None

    def put_run(self, run: dict[str, Any], *, sensitive: bool = False, user_approved_cloud: bool = False) -> dict[str, Any] | None:
        bytes_in = len(json.dumps(run, default=str).encode("utf-8"))
        allow_cloud = self._cloud_allowed(sensitive=sensitive, user_approved_cloud=user_approved_cloud)
        last_res = None
        for provider in self._chains.get("store", []):
            if getattr(provider, "scope", "local") == "cloud" and not allow_cloud:
                continue
            if not provider.health().get("ok"):
                continue
            t0 = time.monotonic()
            try:
                res = provider.put_run(run)
                self._record_event(
                    capability="store",
                    provider=provider,
                    latency_ms=round((time.monotonic() - t0) * 1000),
                    bytes_in=bytes_in,
                    bytes_out=len(json.dumps(res, default=str).encode("utf-8")),
                    ok=True,
                )
                last_res = res
            except Exception as exc:
                self._record_event(
                    capability="store",
                    provider=provider,
                    latency_ms=round((time.monotonic() - t0) * 1000),
                    bytes_in=bytes_in,
                    bytes_out=0,
                    ok=False,
                    detail=str(exc)[:140],
                )
        return last_res
