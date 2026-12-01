"""LLM provider adapters: Ollama, generic OpenAI-compatible, Anthropic, and AWS Bedrock."""

from __future__ import annotations

import json
import os
import re
from typing import Any

import httpx

from .base import LLMProvider, ProviderError, validate_against_schema


def _extract_json_object(text: str) -> dict[str, Any]:
    raw = (text or "").strip()
    if raw.startswith("```"):
        raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw, flags=re.S).strip()
    match = re.search(r"\{.*\}", raw, re.S)
    if not match:
        raise ProviderError("No JSON object found in model output.")
    try:
        parsed = json.loads(match.group(0))
    except json.JSONDecodeError as exc:
        raise ProviderError(f"Invalid JSON from model: {exc}") from exc
    if not isinstance(parsed, dict):
        raise ProviderError("Model output JSON is not an object.")
    return parsed


class OpenAICompatibleLLMProvider(LLMProvider):
    """Generic OpenAI-compatible chat completions adapter (works for vLLM, LM Studio, OpenAI, Ollama /v1)."""

    def __init__(
        self,
        *,
        name: str = "openai",
        base_url: str = "https://api.openai.com/v1",
        model: str = "gpt-4o-mini",
        api_key: str = "",
        scope: str = "cloud",
        num_ctx: int = 2048,
    ) -> None:
        self.name = name
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.api_key = api_key
        self.scope = scope
        self.num_ctx = int(num_ctx)

    def capabilities(self) -> dict[str, Any]:
        return {
            "provider": self.name,
            "model": self.model,
            "scope": self.scope,
            "structured_json": True,
            "num_ctx": self.num_ctx,
        }

    def health(self) -> dict[str, Any]:
        if self.scope == "cloud" and not self.api_key:
            return {"ok": False, "provider": self.name, "detail": "API key not configured"}
        try:
            headers = {"Authorization": f"Bearer {self.api_key}"} if self.api_key else {}
            r = httpx.get(f"{self.base_url}/models", headers=headers, timeout=3.0)
            return {"ok": r.status_code < 400, "provider": self.name, "detail": f"HTTP {r.status_code}"}
        except Exception as exc:
            return {"ok": False, "provider": self.name, "detail": str(exc)[:120]}

    def generate_structured(
        self,
        messages: list[dict[str, str]],
        json_schema: dict[str, Any],
        max_tokens: int = 160,
        timeout: float = 15.0,
    ) -> dict[str, Any]:
        if self.scope == "cloud" and not self.api_key:
            raise ProviderError(f"{self.name} API key is not configured.")
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"

        schema_hint = json.dumps(json_schema, separators=(",", ":"))
        sys_msg = {
            "role": "system",
            "content": f"Respond ONLY with a valid JSON object matching this schema: {schema_hint}",
        }
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": [sys_msg, *messages],
            "temperature": 0,
            "max_tokens": min(int(max_tokens), 512),
            "response_format": {"type": "json_object"},
        }
        r = httpx.post(f"{self.base_url}/chat/completions", headers=headers, json=payload, timeout=timeout)
        r.raise_for_status()
        content = r.json()["choices"][0]["message"]["content"]
        return validate_against_schema(_extract_json_object(content), json_schema)


class OllamaLLMProvider(OpenAICompatibleLLMProvider):
    """Local Ollama adapter with deliberate num_ctx and JSON-schema constrained output."""

    def __init__(
        self,
        *,
        name: str = "ollama",
        base_url: str = "http://localhost:11434/v1",
        model: str = "bonsai-2:4b",
        num_ctx: int = 4096,
    ) -> None:
        super().__init__(
            name=name,
            base_url=base_url,
            model=model,
            api_key="ollama",
            scope="local",
            num_ctx=num_ctx,
        )
        self._native_base = self.base_url[:-3] if self.base_url.endswith("/v1") else self.base_url

    def health(self) -> dict[str, Any]:
        try:
            r = httpx.get(f"{self._native_base}/api/tags", timeout=2.5)
            if r.status_code >= 400:
                return {"ok": False, "provider": self.name, "detail": f"HTTP {r.status_code}"}
            models = [m.get("name", "") for m in (r.json().get("models") or [])]
            has_model = any(m == self.model or m.startswith(self.model + ":") for m in models)
            return {
                "ok": has_model,
                "provider": self.name,
                "detail": f"model {self.model} ready" if has_model else f"model {self.model} not pulled",
            }
        except Exception as exc:
            return {"ok": False, "provider": self.name, "detail": str(exc)[:120]}

    def generate_structured(
        self,
        messages: list[dict[str, str]],
        json_schema: dict[str, Any],
        max_tokens: int = 160,
        timeout: float = 15.0,
    ) -> dict[str, Any]:
        # Native /api/chat supports format=json_schema AND options.num_ctx cleanly on 4GB GPUs.
        payload = {
            "model": self.model,
            "messages": messages,
            "stream": False,
            "think": False,
            "keep_alive": "15m",
            "format": json_schema,
            "options": {
                "num_ctx": self.num_ctx,
                "num_predict": min(int(max_tokens), 512),
                "temperature": 0,
            },
        }
        r = httpx.post(f"{self._native_base}/api/chat", json=payload, timeout=timeout)
        r.raise_for_status()
        content = (r.json().get("message") or {}).get("content") or ""
        content = re.sub(r"<think>.*?</think>", "", content, flags=re.DOTALL | re.I).strip()
        return validate_against_schema(_extract_json_object(content), json_schema)


class AnthropicLLMProvider(LLMProvider):
    """Optional Anthropic Messages API adapter (requires ANTHROPIC_API_KEY)."""

    def __init__(self, *, model: str = "claude-3-5-haiku-latest", api_key: str = "") -> None:
        self.name = "anthropic"
        self.scope = "cloud"
        self.model = model
        self.api_key = api_key or os.getenv("ANTHROPIC_API_KEY", "").strip()

    def capabilities(self) -> dict[str, Any]:
        return {"provider": self.name, "model": self.model, "scope": self.scope, "structured_json": True}

    def health(self) -> dict[str, Any]:
        return {
            "ok": bool(self.api_key),
            "provider": self.name,
            "detail": "configured" if self.api_key else "ANTHROPIC_API_KEY not set",
        }

    def generate_structured(
        self,
        messages: list[dict[str, str]],
        json_schema: dict[str, Any],
        max_tokens: int = 160,
        timeout: float = 15.0,
    ) -> dict[str, Any]:
        if not self.api_key:
            raise ProviderError("ANTHROPIC_API_KEY not set.")
        schema_hint = json.dumps(json_schema, separators=(",", ":"))
        r = httpx.post(
            "https://api.anthropic.com/v1/messages",
            headers={
                "x-api-key": self.api_key,
                "anthropic-version": "2023-06-01",
                "content-type": "application/json",
            },
            json={
                "model": self.model,
                "max_tokens": min(int(max_tokens), 512),
                "temperature": 0,
                "system": f"Return ONLY valid JSON matching schema: {schema_hint}",
                "messages": messages,
            },
            timeout=timeout,
        )
        r.raise_for_status()
        text = r.json()["content"][0]["text"]
        return validate_against_schema(_extract_json_object(text), json_schema)


class BedrockLLMProvider(LLMProvider):
    """AWS Bedrock Converse API adapter (IAM/profile auth, off by default, no keys in repo)."""

    def __init__(
        self,
        *,
        model: str = "anthropic.claude-3-5-haiku-20241022-v1:0",
        region: str = "us-east-1",
        profile_name: str | None = None,
    ) -> None:
        self.name = "bedrock"
        self.scope = "cloud"
        self.model = model
        self.region = region
        self.profile_name = profile_name or os.getenv("AWS_PROFILE") or None

    def capabilities(self) -> dict[str, Any]:
        return {"provider": self.name, "model": self.model, "scope": self.scope, "region": self.region, "structured_json": True}

    def health(self) -> dict[str, Any]:
        try:
            import boto3  # noqa: F401
        except ImportError:
            return {"ok": False, "provider": self.name, "detail": "boto3 not installed"}
        return {"ok": True, "provider": self.name, "detail": f"IAM/profile ready ({self.region})"}

    def generate_structured(
        self,
        messages: list[dict[str, str]],
        json_schema: dict[str, Any],
        max_tokens: int = 160,
        timeout: float = 15.0,
    ) -> dict[str, Any]:
        try:
            import boto3
            from botocore.config import Config
        except ImportError as exc:
            raise ProviderError("boto3 is required for AWS Bedrock adapter.") from exc

        session = boto3.Session(profile_name=self.profile_name, region_name=self.region)
        client = session.client("bedrock-runtime", config=Config(read_timeout=int(timeout), connect_timeout=5))
        schema_hint = json.dumps(json_schema, separators=(",", ":"))
        bedrock_msgs = [
            {"role": "user" if m.get("role") != "assistant" else "assistant", "content": [{"text": str(m.get("content") or "")}]}
            for m in messages
        ]
        resp = client.converse(
            modelId=self.model,
            system=[{"text": f"Return ONLY valid JSON matching schema: {schema_hint}"}],
            messages=bedrock_msgs,
            inferenceConfig={"maxTokens": min(int(max_tokens), 512), "temperature": 0.0},
        )
        text = resp["output"]["message"]["content"][0]["text"]
        return validate_against_schema(_extract_json_object(text), json_schema)
