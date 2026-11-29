"""Teach-It-Once Self-Healing Skills Recorder & E3 Fingerprint Relocation (Step 6)."""

from __future__ import annotations

import re
from typing import Any


IRREVERSIBLE_SKILL_RE = re.compile(
    r"\b(submit|place\s+order|pay|purchase|delete|remove\s+account|send)\b",
    re.IGNORECASE,
)

VAULT_PLACEHOLDER_RE = re.compile(r"^\{\{vault\.([a-z0-9_]+)\}\}$")


def parameterize_value(
    value: str,
    persona_fields: dict[str, str] | None = None,
    *,
    is_sensitive: bool = False,
) -> tuple[str | None, bool]:
    """Parameterize a typed value to {{vault.<field>}} or omit if sensitive."""
    if is_sensitive:
        return None, True
    raw = str(value or "")
    if not raw or not persona_fields:
        return raw, False

    raw_norm = raw.strip().lower()
    raw_digits = re.sub(r"\D", "", raw)

    # Check exact / normalized match against persona fields (prefer specific fields first)
    priority = [
        "email",
        "phone",
        "github",
        "linkedin",
        "website",
        "full_name",
        "first_name",
        "last_name",
        "organization",
        "role",
        "postal_code",
        "city",
        "country",
    ]
    ordered_keys = [*priority, *[k for k in persona_fields if k not in priority]]
    for key in ordered_keys:
        pval = str(persona_fields.get(key) or "").strip()
        if not pval:
            continue
        if raw_norm == pval.lower():
            return f"{{{{vault.{key}}}}}", False
        if key == "phone" and len(raw_digits) >= 7 and raw_digits == re.sub(r"\D", "", pval):
            return "{{vault.phone}}", False

    return raw, False


def build_recorded_step(
    *,
    action: str,
    fingerprint: dict[str, Any],
    value: str = "",
    persona_fields: dict[str, str] | None = None,
    is_sensitive: bool = False,
) -> dict[str, Any]:
    """Build a normalized recorded skill step with auto-parameterization & privacy guard."""
    param_val, skipped = parameterize_value(
        value,
        persona_fields,
        is_sensitive=is_sensitive,
    )
    label = (
        fingerprint.get("name")
        or fingerprint.get("text")
        or fingerprint.get("attrs", {}).get("id")
        or fingerprint.get("tag")
        or "element"
    )
    return {
        "action": action,
        "fingerprint": dict(fingerprint),
        "value": param_val,
        "skipped_sensitive": skipped,
        "label": str(label)[:80],
    }


def resolve_step_value(
    step: dict[str, Any],
    persona_fields: dict[str, str],
    allowed_fields: set[str] | None = None,
) -> tuple[str | None, str | None]:
    """Resolve {{vault.<field>}} against active persona & Field Firewall.

    Returns (resolved_value, vault_field_name_or_None).
    """
    if step.get("skipped_sensitive"):
        return None, None
    raw = step.get("value")
    if raw is None:
        return None, None
    s = str(raw)
    m = VAULT_PLACEHOLDER_RE.match(s)
    if not m:
        return s, None
    field_name = m.group(1)
    if allowed_fields is not None and field_name not in allowed_fields:
        return None, field_name
    return str(persona_fields.get(field_name) or ""), field_name


def is_irreversible_step(step: dict[str, Any]) -> bool:
    """Return True if replaying this step requires Policy Gate human approval."""
    if step.get("action") != "click":
        return False
    fp = step.get("fingerprint") or {}
    haystack = " ".join(
        str(x or "")
        for x in (
            step.get("label"),
            fp.get("text"),
            fp.get("name"),
            (fp.get("attrs") or {}).get("type"),
        )
    )
    return bool(IRREVERSIBLE_SKILL_RE.search(haystack))


def relocate_by_fingerprint(
    fp: dict[str, Any],
    candidates: list[dict[str, Any]],
    min_score: float = 0.45,
) -> tuple[dict[str, Any] | None, float]:
    """Find best semantic match for a recorded E3 fingerprint among candidate elements."""
    if not fp or not candidates:
        return None, 0.0

    fp_role = str(fp.get("role") or "").lower()
    fp_tag = str(fp.get("tag") or "").lower()
    fp_name = str(fp.get("name") or "").lower()
    fp_text = str(fp.get("text") or "").lower()
    fp_attrs = fp.get("attrs") or {}
    fp_neighbors = [str(n).lower() for n in (fp.get("neighbors") or []) if n]

    best: dict[str, Any] | None = None
    best_score = 0.0

    for cand in candidates:
        score = 0.0
        c_role = str(cand.get("role") or cand.get("tag") or "").lower()
        c_tag = str(cand.get("tag") or "").lower()
        c_name = str(cand.get("name") or "").lower()
        c_text = str(cand.get("text") or "").lower()
        c_attrs = cand.get("attrs") or {}
        c_neighbors = [str(n).lower() for n in (cand.get("neighbors") or []) if n]

        if fp_role and c_role == fp_role:
            score += 0.2
        if fp_tag and c_tag == fp_tag:
            score += 0.1
        if fp_name and c_name:
            if c_name == fp_name or fp_name in c_name or c_name in fp_name:
                score += 0.3
        if fp_text and c_text:
            if c_text == fp_text or fp_text in c_text or c_text in fp_text:
                score += 0.25
        for k, v in fp_attrs.items():
            if v and c_attrs.get(k) == v:
                score += 0.15
                break
        if fp_neighbors and any(n in fp_neighbors for n in c_neighbors):
            score += 0.1

        if score > best_score:
            best_score = score
            best = cand

    if best is not None and best_score >= min_score:
        return best, round(best_score, 3)
    return None, round(best_score, 3)
