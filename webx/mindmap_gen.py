"""1-Click Web-to-Mindmap generator (deterministic clustering + optional Ollama gemma3:4b)."""

from __future__ import annotations

import json
import re
from typing import Any, Callable

import httpx

DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434"
DEFAULT_OLLAMA_MODEL = "gemma3:4b"


def _clean(s: Any, limit: int = 80) -> str:
    return re.sub(r"\s+", " ", str(s or "")).strip()[:limit]


def build_deterministic_mindmap(
    goal: str = "",
    tabs: list[dict[str, Any]] | None = None,
    doc_title: str = "",
    doc_text: str = "",
) -> dict[str, Any]:
    """Build a hierarchical mindmap tree deterministically from open tabs or ingested document."""
    safe_tabs = [t for t in (tabs or [])[:6] if isinstance(t, dict)]
    root_label = _clean(goal or doc_title or (safe_tabs[0].get("title") if safe_tabs else "Webx Mindmap"), 60)

    children: list[dict[str, Any]] = []
    if doc_text.strip():
        lines = [ln.strip(" #-*•\t") for ln in doc_text.splitlines() if ln.strip()]
        for idx, ln in enumerate(lines[:6]):
            sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+", ln) if s.strip()]
            sub_children = [{"label": _clean(s, 48), "detail": _clean(s, 140), "tabId": None, "children": []} for s in sents[1:3]]
            children.append({
                "label": _clean(sents[0] if sents else ln, 48) or f"Section {idx + 1}",
                "detail": _clean(ln, 140),
                "tabId": None,
                "children": sub_children,
            })

    for t in safe_tabs:
        title = _clean(t.get("title") or t.get("url") or "Tab", 48)
        text = _clean(t.get("text") or "", 400)
        tab_id = t.get("tabId")
        phrases = [p.strip() for p in re.split(r"(?<=[.!?])\s+|\s+[·|•]\s+", text) if len(p.strip()) >= 12]
        sub = [
            {"label": _clean(p, 44), "detail": _clean(p, 140), "tabId": tab_id, "children": []}
            for p in phrases[:3]
        ]
        children.append({
            "label": title,
            "detail": _clean(text, 140) or title,
            "tabId": tab_id,
            "children": sub,
        })

    if not children:
        children = [
            {"label": "Core Concepts", "detail": "Key ideas extracted locally.", "tabId": None, "children": []},
            {"label": "Next Actions", "detail": "Review or export as SVG.", "tabId": None, "children": []},
        ]

    return {"root": root_label, "children": children}


def validate_mindmap_tree(raw: Any, fallback_root: str = "Webx Mindmap") -> dict[str, Any] | None:
    if not isinstance(raw, dict) or not isinstance(raw.get("children"), list):
        return None
    root = _clean(raw.get("root") or fallback_root, 60)

    def _norm_nodes(nodes: list[Any], depth: int = 0) -> list[dict[str, Any]]:
        if depth > 3:
            return []
        out: list[dict[str, Any]] = []
        for n in nodes[:8]:
            if not isinstance(n, dict):
                continue
            lbl = _clean(n.get("label") or "", 52)
            if not lbl:
                continue
            sub = _norm_nodes(n.get("children") or [], depth + 1) if isinstance(n.get("children"), list) else []
            out.append({
                "label": lbl,
                "detail": _clean(n.get("detail") or lbl, 160),
                "tabId": n.get("tabId") if isinstance(n.get("tabId"), int) else None,
                "children": sub,
            })
        return out

    children = _norm_nodes(raw["children"])
    if not children:
        return None
    return {"root": root, "children": children}


class MindmapGenerator:
    """Generate hierarchical Mindmap JSON from open tabs or documents."""

    def __init__(
        self,
        *,
        model: str = DEFAULT_OLLAMA_MODEL,
        base_url: str = DEFAULT_OLLAMA_BASE_URL,
        chat_fn: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
    ) -> None:
        self.model = model
        self.base_url = base_url.rstrip("/")
        self._chat_fn = chat_fn

    def generate(
        self,
        *,
        goal: str = "",
        tabs: list[dict[str, Any]] | None = None,
        doc_title: str = "",
        doc_text: str = "",
        timeout: float = 8.0,
    ) -> dict[str, Any]:
        safe_tabs = [t for t in (tabs or [])[:6] if isinstance(t, dict)]
        tab_ctx = "\n".join(
            f"- tabId={t.get('tabId')} | title=\"{_clean(t.get('title'), 60)}\" | text=\"{_clean(t.get('text'), 300)}\""
            for t in safe_tabs
        )
        prompt = (
            f"Build a clean hierarchical Mindmap JSON for goal: \"{_clean(goal or doc_title or 'Open Tabs', 80)}\".\n"
            + (f"Document:\n{_clean(doc_text, 900)}\n" if doc_text else "")
            + (f"Tabs:\n{tab_ctx}\n" if tab_ctx else "")
            + 'Return ONLY JSON: {"root": string, "children": [{"label": string, "detail": string, "tabId": number|null, "children": [...]}]}.'
        )
        req_payload = {
            "model": self.model,
            "stream": False,
            "keep_alive": "10m",
            "format": "json",
            "messages": [{"role": "user", "content": prompt}],
            "options": {"num_predict": 360, "temperature": 0.2},
        }
        tree: dict[str, Any] | None = None
        source = "deterministic"
        try:
            if self._chat_fn is not None:
                data = self._chat_fn(req_payload)
            else:
                r = httpx.post(f"{self.base_url}/api/chat", json=req_payload, timeout=timeout)
                r.raise_for_status()
                data = r.json()
            raw_content = ""
            if isinstance(data, dict):
                if isinstance(data.get("message"), dict):
                    raw_content = str(data["message"].get("content") or "")
                elif "children" in data:
                    tree = validate_mindmap_tree(data)
            if tree is None and raw_content:
                cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_content.strip(), flags=re.I)
                tree = validate_mindmap_tree(json.loads(cleaned))
            if tree is not None:
                source = "ollama"
        except Exception:
            tree = None

        if tree is None:
            tree = build_deterministic_mindmap(goal=goal, tabs=safe_tabs, doc_title=doc_title, doc_text=doc_text)
            source = "deterministic"

        return {"ok": True, "source": source, "tree": tree, "local": True}
