"""Local Web Memory: Private SQLite + FTS5 Personal Knowledge Graph (.webx_cache/webx_memory.db)."""

from __future__ import annotations

import json
from pathlib import Path
import re
import sqlite3
import time
from typing import Any

from .pii import redact_pii

DEFAULT_DB_PATH = Path(__file__).resolve().parent.parent / ".webx_cache" / "webx_memory.db"
_SECRET_KEY_RE = re.compile(r"(password|passwd|cvv|csc|pin|secret|token|ssn|card_?number)", re.I)


def _sanitize_fields(fields: Any) -> list[str]:
    if not isinstance(fields, list):
        return []
    out: list[str] = []
    for item in fields:
        s = str(item or "").strip()
        if s and not _SECRET_KEY_RE.search(s):
            out.append(redact_pii(s)[:60])
    return out[:20]


def _sanitize_summary(text: str) -> str:
    s = re.sub(r"\s+", " ", str(text or "")).strip()
    return redact_pii(s)[:800]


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
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS known_concepts (
                    term TEXT PRIMARY KEY,
                    source_url TEXT NOT NULL,
                    marked_at REAL NOT NULL
                )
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
        safe_title = redact_pii(str(title or url or "Page").strip())[:140]
        safe_url = redact_pii(str(url or "").strip())[:400]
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

    def mark_concept_known(self, term: str, source_url: str = "") -> dict[str, Any]:
        clean_term = str(term or "").strip()
        if not clean_term:
            return {"ok": False, "error": "Missing term."}
        key = clean_term.lower()[:120]
        safe_url = redact_pii(str(source_url or "").strip())[:400]
        now = time.time()
        with self._connect() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO known_concepts (term, source_url, marked_at) VALUES (?, ?, ?)",
                (key, safe_url, now),
            )
            conn.commit()
        return {"ok": True, "term": key, "source_url": safe_url, "marked_at": now}

    def get_known_concept(self, term: str) -> dict[str, Any] | None:
        key = str(term or "").strip().lower()[:120]
        if not key:
            return None
        with self._connect() as conn:
            row = conn.execute(
                "SELECT term, source_url, marked_at FROM known_concepts WHERE term = ?",
                (key,),
            ).fetchone()
        if not row:
            return None
        return {"term": row["term"], "source_url": row["source_url"], "marked_at": row["marked_at"]}

    def check_concept_status(self, term: str) -> dict[str, Any]:
        clean_term = str(term or "").strip()
        if not clean_term:
            return {"status": "learn_first", "seen_in": ""}
        if self.get_known_concept(clean_term) is not None:
            return {"status": "known", "seen_in": "Marked known"}
        tokens = [t.lower() for t in re.findall(r"[a-zA-Z0-9]+", clean_term) if len(t) >= 3]
        if not tokens:
            return {"status": "learn_first", "seen_in": ""}
        try:
            matches = self.search(clean_term, limit=6)
        except Exception:
            matches = []
        low_term = clean_term.lower()
        for row in matches:
            haystack = f"{row.get('title', '')} {row.get('summary', '')}".lower()
            if low_term in haystack or all(tok in haystack for tok in tokens):
                seen_in = str(row.get("title") or row.get("domain") or "Previously read page")[:90]
                return {"status": "known", "seen_in": seen_in}
        return {"status": "learn_first", "seen_in": ""}

    def clear(self) -> dict[str, Any]:
        with self._connect() as conn:
            conn.execute("DELETE FROM memory_entries")
            conn.execute("DELETE FROM memory_fts")
            conn.execute("DELETE FROM known_concepts")
            conn.commit()
        return {"ok": True, "cleared": True}
