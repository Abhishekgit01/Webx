"""Community Trap & Skill List Schema Validator (Pure Declarative, Zero Executable Code)."""

from __future__ import annotations

import re
from typing import Any

ALLOWED_TRAP_KEYS = frozenset({"id", "category", "label", "pattern", "selector", "severity"})


def validate_community_trap_list(raw: Any) -> dict[str, Any]:
    """Validate an open-format community dark-pattern JSON ruleset strictly."""
    if not isinstance(raw, dict):
        raise ValueError("Community ruleset must be a JSON object.")
    name = str(raw.get("name") or "").strip()[:64]
    version = str(raw.get("version") or "1.0").strip()[:16]
    rules_in = raw.get("rules")
    if not name or not isinstance(rules_in, list) or not rules_in:
        raise ValueError("Community ruleset must include 'name' and a non-empty 'rules' list.")

    cleaned: list[dict[str, str]] = []
    for idx, r in enumerate(rules_in[:100]):
        if not isinstance(r, dict):
            raise ValueError(f"Rule #{idx} must be an object.")
        extra = set(r.keys()) - ALLOWED_TRAP_KEYS
        if extra:
            raise ValueError(f"Rule #{idx} has unsupported keys: {sorted(extra)}")
        rid = str(r.get("id") or f"rule_{idx + 1}").strip()[:48]
        category = str(r.get("category") or "dark_pattern").strip()[:40]
        label = str(r.get("label") or category).strip()[:80]
        pattern = str(r.get("pattern") or "").strip()[:180]
        selector = str(r.get("selector") or "").strip()[:120]
        severity = str(r.get("severity") or "warn").strip().lower()
        if severity not in ("info", "warn", "high"):
            severity = "warn"
        if not pattern and not selector:
            raise ValueError(f"Rule '{rid}' must define 'pattern' or 'selector'.")
        if pattern:
            re.compile(pattern, re.I)
        cleaned.append({
            "id": rid,
            "category": category,
            "label": label,
            "pattern": pattern,
            "selector": selector,
            "severity": severity,
        })

    return {"ok": True, "name": name, "version": version, "count": len(cleaned), "rules": cleaned}
