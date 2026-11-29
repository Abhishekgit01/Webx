"""Run-store provider adapters: local JSON files (default) and AWS SAM stack."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from ..cloud import CloudMemory
from ..config import Settings, load_settings
from .base import ProviderError, StoreProvider


class LocalFileStoreProvider(StoreProvider):
    """Default local JSON run store under artifacts/runs/."""

    def __init__(self, *, base_dir: str | Path = "artifacts/runs") -> None:
        self.name = "local_file"
        self.scope = "local"
        self.model = "json-files"
        self.base_dir = Path(base_dir)

    def health(self) -> dict[str, Any]:
        return {"ok": True, "provider": self.name, "detail": str(self.base_dir)}

    def put_run(self, run: dict[str, Any]) -> dict[str, Any]:
        self.base_dir.mkdir(parents=True, exist_ok=True)
        run_id = str(run.get("runId") or run.get("run_id") or datetime.now(timezone.utc).strftime("run-%Y%m%d-%H%M%S"))
        record = {**run, "runId": run_id}
        target = self.base_dir / f"{run_id}.json"
        target.write_text(json.dumps(record, indent=2, default=str) + "\n", encoding="utf-8")
        return {"ok": True, "runId": run_id, "path": str(target)}

    def list_runs(self, limit: int = 10) -> list[dict[str, Any]]:
        if not self.base_dir.exists():
            return []
        files = sorted(self.base_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)[:limit]
        out: list[dict[str, Any]] = []
        for f in files:
            try:
                out.append(json.loads(f.read_text(encoding="utf-8")))
            except Exception:
                continue
        return out

    def get_run(self, run_id: str) -> dict[str, Any] | None:
        target = self.base_dir / f"{run_id}.json"
        if not target.exists():
            return None
        return json.loads(target.read_text(encoding="utf-8"))


class AWSStoreProvider(StoreProvider):
    """AWS SAM (API Gateway -> Lambda -> DynamoDB) run-store adapter."""

    def __init__(self, *, settings: Settings | None = None) -> None:
        self.name = "aws_sam"
        self.scope = "cloud"
        self.model = "apigw-lambda-dynamodb"
        self.settings = settings or load_settings()
        self._client = CloudMemory(self.settings)

    def health(self) -> dict[str, Any]:
        return {
            "ok": self._client.enabled,
            "provider": self.name,
            "detail": "WEBX_CLOUD_URL configured" if self._client.enabled else "WEBX_CLOUD_URL not set",
        }

    def put_run(self, run: dict[str, Any]) -> dict[str, Any]:
        if not self._client.enabled:
            raise ProviderError("WEBX_CLOUD_URL is not configured.")
        res = self._client.sync(str(run.get("task") or "Webx mission"), run)
        if not res.get("ok"):
            raise ProviderError(str(res.get("error") or "AWS sync failed"))
        return res

    def list_runs(self, limit: int = 10) -> list[dict[str, Any]]:
        res = self._client.list_runs(limit=limit)
        if not res.get("ok"):
            raise ProviderError(str(res.get("reason") or "AWS list_runs failed"))
        return res.get("runs", [])

    def get_run(self, run_id: str) -> dict[str, Any] | None:
        for item in self.list_runs(limit=50):
            if item.get("runId") == run_id:
                return item
        return None
