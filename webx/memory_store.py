"""Local Web Memory: Private SQLite + FTS5 Personal Knowledge Graph (.webx_cache/webx_memory.db)."""

from __future__ import annotations

import json
from pathlib import Path
import re
import sqlite3
import time
from typing import Any

DEFAULT_DB_PATH = Path(__file__).resolve().parent.parent / ".webx_cache" / "webx_memory.db"
_SECRET_KEY_RE = re.compile(r"(password|passwd|cvv|csc|pin|secret|token|ssn|card_?number)", re.I)


def _sanitize_fields(fields: Any) -> list[str]:
    if not isinstance(fields, list):
        return []
    out: list[str] = []
    for item in fields:
        s = str(item or "").strip()
        if s and not _SECRET_KEY_RE.search(s):
            out.append(s[:60])
    return out[:20]


def _sanitize_summary(text: str) -> str:
    s = re.sub(r"\s+", " ", str(text or "")).strip()
    s = re.sub(r"(?:password|passwd|cvv|pin|secret)\s*[:=]\s*\S+", "[REDACTED]", s, flags=re.I)
    return s[:800]


class LocalMemoryStore:
    """Thread-safe SQLite + FTS5 local browsing knowledge store."""

    def __init__(self, db_path: str | Path | None = None) -> None:
        self.db_path = Path(db_path or DEFAULT_DB_PATH)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=5.0)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_db(self) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS memory_entries (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    title TEXT NOT NULL,
                    url TEXT NOT NULL,
                    domain TEXT NOT NULL,
                    kind TEXT NOT NULL,
                    summary TEXT NOT NULL,
                    prices_json TEXT NOT NULL,
                    shared_fields_json TEXT NOT NULL,
                    ts REAL NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts
                USING fts5(title, domain, kind, summary, shared_fields_json, content='memory_entries', content_rowid='id')
                """
            )
            conn.commit()

    def record(
        self,
        *,
        title: str,
        url: str,
        domain: str = "",
        kind: str = "page_brief",
        summary: str = "",
        prices: list[Any] | None = None,
        shared_fields: list[Any] | None = None,
    ) -> dict[str, Any]:
        safe_title = str(title or url or "Page").strip()[:140]
        safe_url = str(url or "").strip()[:400]
        safe_domain = str(domain or "").strip()[:120]
        safe_kind = str(kind or "page_brief").strip()[:40]
        safe_summary = _sanitize_summary(summary)
        safe_prices = json.dumps([str(p)[:40] for p in (prices or [])[:10]])
        safe_fields = json.dumps(_sanitize_fields(shared_fields or []))
        ts = time.time()

        with self._connect() as conn:
            cur = conn.execute(
                "INSERT INTO memory_entries (title, url, domain, kind, summary, prices_json, shared_fields_json, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (safe_title, safe_url, safe_domain, safe_kind, safe_summary, safe_prices, safe_fields, ts),
            )
            row_id = cur.lastrowid
            conn.execute(
                "INSERT INTO memory_fts (rowid, title, domain, kind, summary, shared_fields_json) VALUES (?, ?, ?, ?, ?, ?)",
                (row_id, safe_title, safe_domain, safe_kind, safe_summary, safe_fields),
            )
            conn.commit()
        return {"ok": True, "id": row_id}

    def search(self, query: str, limit: int = 12) -> list[dict[str, Any]]:
        tokens = [t for t in re.findall(r"[a-zA-Z0-9]+", str(query or "")) if len(t) >= 2]
        with self._connect() as conn:
            if not tokens:
                rows = conn.execute(
                    "SELECT * FROM memory_entries ORDER BY ts DESC LIMIT ?",
                    (limit,),
                ).fetchall()
            else:
                fts_q = " OR ".join(f"{t}*" for t in tokens[:8])
                rows = conn.execute(
                    """
                    SELECT m.* FROM memory_entries m
                    JOIN memory_fts f ON m.id = f.rowid
                    WHERE memory_fts MATCH ?
                    ORDER BY m.ts DESC LIMIT ?
                    """,
                    (fts_q, limit),
                ).fetchall()
        out: list[dict[str, Any]] = []
        for r in rows:
            out.append({
                "id": r["id"],
                "title": r["title"],
                "url": r["url"],
                "domain": r["domain"],
                "kind": r["kind"],
                "summary": r["summary"],
                "prices": json.loads(r["prices_json"] or "[]"),
                "shared_fields": json.loads(r["shared_fields_json"] or "[]"),
                "ts": r["ts"],
            })
        return out

    def clear(self) -> dict[str, Any]:
        with self._connect() as conn:
            conn.execute("DELETE FROM memory_entries")
            conn.execute("DELETE FROM memory_fts")
            conn.commit()
        return {"ok": True, "cleared": True}
