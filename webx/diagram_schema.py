#!/usr/bin/env python3
"""Shared Narrated Diagram Schema & Deterministic Validator.

Mirrored in webx-extension/diagram_schema.js against webx/data/diagram_schema.json.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

SCHEMA_PATH = Path(__file__).resolve().parent / "data" / "diagram_schema.json"

VALID_TYPES = ("workflow", "sequence", "lifecycle", "dataflow")
VALID_LANGS = ("en", "kn", "hi", "ta", "te", "ml", "mr", "bn")
VALID_KINDS = ("start", "step", "decision", "gate", "danger", "end", "actor", "store")
VALID_EDGE_STYLES = ("normal", "async", "blocked")
VALID_VOICES = ("juno", "mira")

MAX_NODES = 9
MAX_EDGES = 14
MAX_NARRATION = 8
MAX_NODE_LABEL = 28
MAX_EDGE_LABEL = 20

_MARKUP_RE = re.compile(r"[<>]")


def load_schema() -> dict[str, Any]:
    return json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))


def _has_markup(val: str) -> bool:
    return bool(_MARKUP_RE.search(val))


def _clean_str(val: Any) -> str:
    return " ".join(str(val or "").split()).strip()


def validate_diagram(payload: Any) -> dict[str, Any]:
    """Validate and sanitize a diagram JSON payload.

    Returns { "ok": bool, "errors": list[str], "cleaned": dict | None }.
    """
    errors: list[str] = []
    if not isinstance(payload, dict):
        return {"ok": False, "errors": ["Diagram payload must be a JSON object."], "cleaned": None}

    d_type = _clean_str(payload.get("type")).lower()
    if d_type not in VALID_TYPES:
        errors.append(f"Invalid diagram type '{d_type}'; expected one of {VALID_TYPES}.")

    title = _clean_str(payload.get("title"))
    if not title:
        errors.append("Diagram title is required.")
    elif _has_markup(title):
        errors.append("Diagram title contains forbidden HTML/markup characters.")
    if len(title) > 80:
        title = title[:80].rstrip()

    lang = _clean_str(payload.get("lang") or "en").lower()
    if lang not in VALID_LANGS:
        lang = "en"

    raw_nodes = payload.get("nodes")
    if not isinstance(raw_nodes, list) or len(raw_nodes) == 0:
        errors.append("Diagram must contain at least 1 node.")
        raw_nodes = []
    elif len(raw_nodes) > MAX_NODES:
        errors.append(f"Too many nodes ({len(raw_nodes)} > {MAX_NODES}).")

    cleaned_nodes: list[dict[str, Any]] = []
    node_ids: set[str] = set()
    for idx, n in enumerate(raw_nodes):
        if not isinstance(n, dict):
            errors.append(f"Node at index {idx} must be an object.")
            continue
        nid = _clean_str(n.get("id"))
        label = _clean_str(n.get("label"))
        kind = _clean_str(n.get("kind") or "step").lower()
        lane = _clean_str(n.get("lane"))
        quote = _clean_str(n.get("quote"))

        if not nid:
            errors.append(f"Node at index {idx} is missing 'id'.")
            continue
        if _has_markup(nid) or _has_markup(label) or _has_markup(lane) or _has_markup(quote):
            errors.append(f"Node '{nid}' contains forbidden HTML/markup characters.")
        if nid in node_ids:
            errors.append(f"Duplicate node id '{nid}'.")
        node_ids.add(nid)

        if not label:
            errors.append(f"Node '{nid}' is missing 'label'.")
        elif len(label) > MAX_NODE_LABEL:
            errors.append(f"Node '{nid}' label exceeds {MAX_NODE_LABEL} chars ({len(label)}).")

        if kind not in VALID_KINDS:
            errors.append(f"Node '{nid}' has invalid kind '{kind}'.")

        node_obj: dict[str, Any] = {"id": nid, "label": label, "kind": kind}
        if lane:
            node_obj["lane"] = lane[:28]
        if quote:
            node_obj["quote"] = quote[:220]
        cleaned_nodes.append(node_obj)

    raw_edges = payload.get("edges")
    if raw_edges is None:
        raw_edges = []
    if not isinstance(raw_edges, list):
        errors.append("'edges' must be a list.")
        raw_edges = []
    elif len(raw_edges) > MAX_EDGES:
        errors.append(f"Too many edges ({len(raw_edges)} > {MAX_EDGES}).")

    cleaned_edges: list[dict[str, Any]] = []
    edge_keys: set[str] = set()
    for idx, e in enumerate(raw_edges):
        if not isinstance(e, dict):
            errors.append(f"Edge at index {idx} must be an object.")
            continue
        src = _clean_str(e.get("from"))
        dst = _clean_str(e.get("to"))
        elabel = _clean_str(e.get("label"))
        style = _clean_str(e.get("style") or "normal").lower()

        if _has_markup(src) or _has_markup(dst) or _has_markup(elabel):
            errors.append(f"Edge {idx} contains forbidden HTML/markup characters.")
        if src not in node_ids:
            errors.append(f"Edge {idx} 'from' node '{src}' does not exist.")
        if dst not in node_ids:
            errors.append(f"Edge {idx} 'to' node '{dst}' does not exist.")
        if len(elabel) > MAX_EDGE_LABEL:
            errors.append(f"Edge {idx} label exceeds {MAX_EDGE_LABEL} chars ({len(elabel)}).")
        if style not in VALID_EDGE_STYLES:
            errors.append(f"Edge {idx} has invalid style '{style}'.")

        edge_keys.add(f"{src}->{dst}")
        edge_obj: dict[str, Any] = {"from": src, "to": dst, "style": style}
        if elabel:
            edge_obj["label"] = elabel
        cleaned_edges.append(edge_obj)

    # Lifecycle must be a connected path when >= 2 nodes
    if d_type == "lifecycle" and len(cleaned_nodes) >= 2:
        adj: dict[str, set[str]] = {n["id"]: set() for n in cleaned_nodes}
        for e in cleaned_edges:
            if e["from"] in adj and e["to"] in adj:
                adj[e["from"]].add(e["to"])
                adj[e["to"]].add(e["from"])
        visited: set[str] = set()
        stack = [cleaned_nodes[0]["id"]]
        while stack:
            cur = stack.pop()
            if cur in visited:
                continue
            visited.add(cur)
            stack.extend(adj.get(cur, ()))
        if len(visited) != len(cleaned_nodes):
            errors.append("Lifecycle diagram must be a connected path across all nodes.")

    raw_narration = payload.get("narration")
    if not isinstance(raw_narration, list) or len(raw_narration) == 0:
        errors.append("Diagram must include at least 1 narration line.")
        raw_narration = []
    elif len(raw_narration) > MAX_NARRATION:
        errors.append(f"Too many narration lines ({len(raw_narration)} > {MAX_NARRATION}).")

    cleaned_narration: list[dict[str, Any]] = []
    for idx, item in enumerate(raw_narration):
        if not isinstance(item, dict):
            errors.append(f"Narration line {idx} must be an object.")
            continue
        voice = _clean_str(item.get("voice") or ("juno" if idx % 2 == 0 else "mira")).lower()
        text = _clean_str(item.get("text"))
        f_nodes = item.get("focus_nodes") or []
        f_edges = item.get("focus_edges") or []

        if voice not in VALID_VOICES:
            errors.append(f"Narration line {idx} has invalid voice '{voice}'.")
        if not text:
            errors.append(f"Narration line {idx} has empty text.")
        elif _has_markup(text):
            errors.append(f"Narration line {idx} contains forbidden HTML/markup characters.")
        if not isinstance(f_nodes, list):
            errors.append(f"Narration line {idx} 'focus_nodes' must be a list.")
            f_nodes = []
        clean_fnodes: list[str] = []
        for fn in f_nodes:
            fns = _clean_str(fn)
            if fns not in node_ids:
                errors.append(f"Narration line {idx} references unknown focus_node '{fns}'.")
            else:
                clean_fnodes.append(fns)

        if not isinstance(f_edges, list):
            errors.append(f"Narration line {idx} 'focus_edges' must be a list.")
            f_edges = []
        clean_fedges: list[Any] = []
        for fe in f_edges:
            if isinstance(fe, int):
                if 0 <= fe < len(cleaned_edges):
                    clean_fedges.append(fe)
                else:
                    errors.append(f"Narration line {idx} references out-of-range focus_edge {fe}.")
            else:
                fes = _clean_str(fe)
                if fes in edge_keys:
                    clean_fedges.append(fes)
                else:
                    errors.append(f"Narration line {idx} references unknown focus_edge '{fes}'.")

        cleaned_narration.append(
            {
                "voice": voice,
                "text": text[:320],
                "focus_nodes": clean_fnodes,
                "focus_edges": clean_fedges,
            }
        )

    if errors:
        return {"ok": False, "errors": errors, "cleaned": None}

    return {
        "ok": True,
        "errors": [],
        "cleaned": {
            "type": d_type,
            "title": title,
            "lang": lang,
            "nodes": cleaned_nodes,
            "edges": cleaned_edges,
            "narration": cleaned_narration,
        },
    }
