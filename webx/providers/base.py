"""Provider abstraction interfaces and structured validation helpers."""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any

import jsonschema


class ProviderError(RuntimeError):
    """Raised when a provider call fails or returns invalid output."""


class SchemaValidationError(ProviderError):
    """Raised when LLM output fails JSON-schema validation."""


def validate_against_schema(payload: Any, json_schema: dict[str, Any]) -> dict[str, Any]:
    """Validate structured LLM output against a JSON schema, treating output as untrusted."""
    if not isinstance(payload, dict):
        raise SchemaValidationError("Structured output must be a JSON object.")
    try:
        jsonschema.validate(instance=payload, schema=json_schema)
    except jsonschema.ValidationError as exc:
        raise SchemaValidationError(f"Schema validation failed: {exc.message}") from exc
    return payload


class LLMProvider(ABC):
    name: str = "llm"
    scope: str = "local"  # "local" | "cloud"
    model: str = ""

    @abstractmethod
    def generate_structured(
        self,
        messages: list[dict[str, str]],
        json_schema: dict[str, Any],
        max_tokens: int = 160,
        timeout: float = 15.0,
    ) -> dict[str, Any]:
        """Generate and return schema-validated JSON."""

    @abstractmethod
    def capabilities(self) -> dict[str, Any]:
        """Return supported features, context limits, and locality."""

    @abstractmethod
    def health(self) -> dict[str, Any]:
        """Return {"ok": bool, "provider": str, "detail": str}."""


class TTSProvider(ABC):
    name: str = "tts"
    scope: str = "local"
    model: str = ""

    @abstractmethod
    def synthesize(self, text: str, voice: str = "") -> bytes:
        """Synthesize speech audio bytes."""

    @abstractmethod
    def health(self) -> dict[str, Any]:
        """Return {"ok": bool, "provider": str, "detail": str}."""


class STTProvider(ABC):
    name: str = "stt"
    scope: str = "local"
    model: str = ""

    @abstractmethod
    def transcribe(self, audio: bytes | str) -> str:
        """Transcribe audio bytes or file path into text."""

    @abstractmethod
    def health(self) -> dict[str, Any]:
        """Return {"ok": bool, "provider": str, "detail": str}."""


class StoreProvider(ABC):
    name: str = "store"
    scope: str = "local"
    model: str = ""

    @abstractmethod
    def put_run(self, run: dict[str, Any]) -> dict[str, Any]:
        """Persist a run record."""

    @abstractmethod
    def list_runs(self, limit: int = 10) -> list[dict[str, Any]]:
        """List recent run records."""

    @abstractmethod
    def get_run(self, run_id: str) -> dict[str, Any] | None:
        """Fetch one run record by id."""

    @abstractmethod
    def health(self) -> dict[str, Any]:
        """Return {"ok": bool, "provider": str, "detail": str}."""
