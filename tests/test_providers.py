"""Contract and router policy tests using FakeProviders (no GPU or network required)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from webx.providers.base import (
    LLMProvider,
    ProviderError,
    SchemaValidationError,
    STTProvider,
    StoreProvider,
    TTSProvider,
)
from webx.providers.llm_adapters import (
    AnthropicLLMProvider,
    BedrockLLMProvider,
    OllamaLLMProvider,
    OpenAICompatibleLLMProvider,
)
from webx.providers.router import ProviderRouter
from webx.providers.store_adapters import AWSStoreProvider, LocalFileStoreProvider
from webx.providers.stt_adapters import CloudSTTStubProvider, WhisperLocalSTTProvider
from webx.providers.tts_adapters import ElevenLabsTTSProvider, KokoroLocalTTSProvider, PiperLocalTTSProvider


class FakeLLMProvider(LLMProvider):
    def __init__(self, *, name="fake_llm", scope="local", model="fake-2b", fail_first_schema=False, healthy=True):
        self.name = name
        self.scope = scope
        self.model = model
        self.calls = 0
        self.fail_first_schema = fail_first_schema
        self.healthy = healthy

    def capabilities(self) -> dict[str, Any]:
        return {"provider": self.name, "model": self.model, "scope": self.scope, "structured_json": True}

    def health(self) -> dict[str, Any]:
        return {"ok": self.healthy, "provider": self.name, "detail": "fake"}

    def generate_structured(self, messages, json_schema, max_tokens=160, timeout=15.0) -> dict[str, Any]:
        self.calls += 1
        if self.fail_first_schema and self.calls == 1:
            raise SchemaValidationError("bad schema on first try")
        return {"found": True, "ref": "e2", "reason": "matched"}


class FakeTTSProvider(TTSProvider):
    def __init__(self, *, name="fake_tts", scope="local"):
        self.name = name
        self.scope = scope
        self.model = "fake-tts"

    def health(self) -> dict[str, Any]:
        return {"ok": True, "provider": self.name, "detail": "fake"}

    def synthesize(self, text: str, voice: str = "") -> bytes:
        return b"RIFFfakewav"


class FakeSTTProvider(STTProvider):
    def __init__(self, *, name="fake_stt", scope="local"):
        self.name = name
        self.scope = scope
        self.model = "fake-stt"

    def health(self) -> dict[str, Any]:
        return {"ok": True, "provider": self.name, "detail": "fake"}

    def transcribe(self, audio: bytes | str) -> str:
        return "capture the price"


class FakeStoreProvider(StoreProvider):
    def __init__(self, *, name="fake_store", scope="local"):
        self.name = name
        self.scope = scope
        self.model = "fake-store"
        self.items: dict[str, dict[str, Any]] = {}

    def health(self) -> dict[str, Any]:
        return {"ok": True, "provider": self.name, "detail": "fake"}

    def put_run(self, run: dict[str, Any]) -> dict[str, Any]:
        rid = run.get("runId", "r1")
        self.items[rid] = run
        return {"ok": True, "runId": rid}

    def list_runs(self, limit: int = 10) -> list[dict[str, Any]]:
        return list(self.items.values())[:limit]

    def get_run(self, run_id: str) -> dict[str, Any] | None:
        return self.items.get(run_id)


@pytest.mark.parametrize(
    "adapter",
    [
        OllamaLLMProvider(),
        OpenAICompatibleLLMProvider(),
        AnthropicLLMProvider(),
        BedrockLLMProvider(),
        FakeLLMProvider(),
    ],
)
def test_llm_adapter_contract(adapter: LLMProvider) -> None:
    caps = adapter.capabilities()
    h = adapter.health()
    assert isinstance(caps, dict) and "provider" in caps
    assert isinstance(h, dict) and isinstance(h.get("ok"), bool)


@pytest.mark.parametrize(
    "adapter",
    [
        KokoroLocalTTSProvider(),
        PiperLocalTTSProvider(),
        ElevenLabsTTSProvider(),
        FakeTTSProvider(),
    ],
)
def test_tts_adapter_contract(adapter: TTSProvider) -> None:
    h = adapter.health()
    assert isinstance(h, dict) and isinstance(h.get("ok"), bool)


@pytest.mark.parametrize(
    "adapter",
    [
        WhisperLocalSTTProvider(),
        CloudSTTStubProvider(),
        FakeSTTProvider(),
    ],
)
def test_stt_adapter_contract(adapter: STTProvider) -> None:
    h = adapter.health()
    assert isinstance(h, dict) and isinstance(h.get("ok"), bool)


def test_elevenlabs_adapter_refuses_pii(monkeypatch) -> None:
    def _should_not_run(*_args, **_kwargs):
        raise AssertionError("cloud call must not happen for PII")

    monkeypatch.setattr("webx.providers.tts_adapters.httpx.post", _should_not_run)
    adapter = ElevenLabsTTSProvider(api_key="xi-test-key")
    with pytest.raises(ProviderError):
        adapter.synthesize("Email aarav@example.com to confirm.")


def test_local_store_roundtrip(tmp_path: Path) -> None:
    store = LocalFileStoreProvider(base_dir=tmp_path)
    assert store.health()["ok"] is True
    res = store.put_run({"runId": "run-123", "price": "$29.99"})
    assert res["ok"] is True
    assert store.get_run("run-123")["price"] == "$29.99"
    assert len(store.list_runs()) == 1
    assert isinstance(AWSStoreProvider().health()["ok"], bool)


def test_router_retries_schema_and_blocks_cloud_for_sensitive_data() -> None:
    local_retry = FakeLLMProvider(name="local_retry", scope="local", fail_first_schema=True)
    cloud_llm = FakeLLMProvider(name="cloud_llm", scope="cloud")

    router = ProviderRouter(
        config={"policy": {"local_only": False, "allow_cloud": True, "sensitive_requires_approval": True}},
        chains={"llm": [local_retry], "tts": [FakeTTSProvider()], "stt": [FakeSTTProvider()], "store": [FakeStoreProvider()]},
    )
    out = router.generate_structured([{"role": "user", "content": "pick"}], {"type": "object"})
    assert out == {"found": True, "ref": "e2", "reason": "matched"}
    assert local_retry.calls == 2  # Retried once after SchemaValidationError

    # Sensitive data must NOT go to cloud unless user_approved_cloud=True
    cloud_only = ProviderRouter(
        config={"policy": {"local_only": False, "allow_cloud": True, "sensitive_requires_approval": True}},
        chains={"llm": [cloud_llm]},
    )
    assert cloud_only.generate_structured([{"role": "user", "content": "secret"}], {"type": "object"}, sensitive=True) is None
    assert cloud_llm.calls == 0

    assert cloud_only.generate_structured(
        [{"role": "user", "content": "secret"}],
        {"type": "object"},
        sensitive=True,
        user_approved_cloud=True,
    ) is not None
    assert cloud_llm.calls == 1
