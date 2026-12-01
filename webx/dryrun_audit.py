"""Pre-Flight Dry-Run PII Audit & Ed25519 Receipt Minting/Verification."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
import re
from typing import Any

from webx.pii import (
    EMAIL_RE,
    PHONE_CANDIDATE_RE,
    SECRET_WORD_RE,
    _is_phone_candidate,
    contains_sensitive_pii,
    redact_pii,
)
from webx.receipt import ReceiptBuilder, verify_receipt
from webx.skills_pack import load_or_create_signing_key

CARD_FIELD_RE = re.compile(r"\b(?:cc-number|cc-csc|cc-exp|card[-_\s]?number|cvv|cvc|iban|routing)\b", re.I)
ADDRESS_FIELD_RE = re.compile(r"\b(?:address|street[-_\s]?address|postal|zip)\b", re.I)
PHONE_FIELD_RE = re.compile(r"\b(?:phone|tel|mobile|cell)\b", re.I)
EMAIL_FIELD_RE = re.compile(r"\b(?:email|e-mail)\b", re.I)


def classify_field_pii_types(field: dict[str, Any]) -> list[str]:
    """Return PII type labels for a form field without storing or returning raw values."""
    name = str(field.get("name") or "")
    ftype = str(field.get("type") or "").lower()
    autocomplete = str(field.get("autocomplete") or "").lower()
    label = str(field.get("label") or "")
    preview = str(field.get("value_preview") or field.get("value") or "")
    meta = f"{name} {ftype} {autocomplete} {label}".strip()

    found: list[str] = []
    if ftype == "email" or EMAIL_FIELD_RE.search(meta) or EMAIL_RE.search(preview):
        found.append("email")
    if ftype == "tel" or PHONE_FIELD_RE.search(meta) or any(
        _is_phone_candidate(m.group(0)) for m in PHONE_CANDIDATE_RE.finditer(preview)
    ):
        found.append("phone")
    if ftype == "password" or SECRET_WORD_RE.search(meta) or SECRET_WORD_RE.search(preview):
        if "password" in meta.lower() or ftype == "password":
            found.append("password")
        elif "ssn" in meta.lower():
            found.append("ssn")
        else:
            found.append("secret")
    if CARD_FIELD_RE.search(meta):
        found.append("payment_card")
    if ADDRESS_FIELD_RE.search(meta):
        found.append("address")
    return found


def audit_dryrun_plan(payload: dict[str, Any]) -> dict[str, Any]:
    """Run zero-storage PII audit on a planned dry-run sequence."""
    destination_origin = redact_pii(str(payload.get("destination_origin") or payload.get("target_origin") or "local"))
    page_origin = redact_pii(str(payload.get("page_origin") or ""))
    fields = payload.get("fields") if isinstance(payload.get("fields"), list) else []
    steps = payload.get("steps") if isinstance(payload.get("steps"), list) else []

    pii_types: list[str] = []
    seen_types: set[str] = set()
    for f in fields:
        if not isinstance(f, dict):
            continue
        for ptype in classify_field_pii_types(f):
            if ptype not in seen_types:
                seen_types.add(ptype)
                pii_types.append(ptype)

    has_red = any(isinstance(s, dict) and str(s.get("tier") or "").lower() == "red" for s in steps)
    has_yellow = any(isinstance(s, dict) and str(s.get("tier") or "").lower() == "yellow" for s in steps)
    risk_level = "red" if has_red else ("yellow" if has_yellow else "green")

    # Pre-flight simulation is zero-egress; blocked or local-only plans leak 0 external bytes.
    external_bytes_leaked = 0

    raw_summary = f"Destination: {destination_origin} | Steps: {len(steps)} | PII types: {', '.join(pii_types) or 'none'}"
    redacted_summary = redact_pii(raw_summary)
    if contains_sensitive_pii(redacted_summary):
        redacted_summary = "[REDACTED_SUMMARY]"

    return {
        "ok": True,
        "destination_origin": destination_origin,
        "page_origin": page_origin,
        "pii_fields_detected": pii_types,
        "pii_count": len(pii_types),
        "external_bytes_leaked": external_bytes_leaked,
        "cloud_egress_bytes": 0,
        "risk_level": risk_level,
        "redacted_summary": redacted_summary,
        "audit_timestamp": datetime.now(timezone.utc).isoformat(),
    }


def _scrub_step_for_receipt(step: Any) -> dict[str, Any]:
    if not isinstance(step, dict):
        return {"label": redact_pii(str(step or ""))}
    return {
        "index": int(step.get("index") or 0),
        "tier": str(step.get("tier") or "green"),
        "action": str(step.get("action") or ""),
        "label": redact_pii(str(step.get("label") or "")),
        "selector": str(step.get("selector") or ""),
        "decision": str(step.get("decision") or "allow"),
        "matched_rule": str(step.get("matched_rule") or ""),
    }


def mint_dryrun_receipt(payload: dict[str, Any], key_path: Path | None = None) -> dict[str, Any]:
    """Mint an Ed25519-signed receipt for a dry-run simulation/execution/abort."""
    priv, _pub_b64 = load_or_create_signing_key(key_path) if key_path else load_or_create_signing_key()
    goal = redact_pii(str(payload.get("goal") or "Visual Blast-Radius Dry-Run"))
    plan_steps = [_scrub_step_for_receipt(s) for s in (payload.get("plan_steps") or [])]
    blocked_steps = [_scrub_step_for_receipt(s) for s in (payload.get("blocked_steps") or [])]
    executed_steps = [_scrub_step_for_receipt(s) for s in (payload.get("executed_steps") or [])]
    guardian_pin_verified = bool(payload.get("guardian_pin_verified", False))
    external_bytes_leaked = int(payload.get("external_bytes_leaked") or 0)
    aborted = bool(payload.get("aborted", False))
    destination_origin = redact_pii(str(payload.get("destination_origin") or "local"))
    pii_fields_detected = [str(x) for x in (payload.get("pii_fields_detected") or [])]

    rb = ReceiptBuilder(goal=goal, private_key=priv)
    for st in plan_steps:
        tier = st.get("tier", "green")
        is_blocked = any(b.get("index") == st.get("index") for b in blocked_steps)
        rb.add_event(
            action=f"dryrun_{st.get('action') or 'step'}",
            target_role=tier,
            target_name=st.get("label") or st.get("selector") or "step",
            verification="aborted" if aborted else ("blocked" if is_blocked else "verified"),
            policy_decision="block" if (is_blocked or aborted) else st.get("decision", "allow"),
            details={
                "step_index": st.get("index"),
                "tier": tier,
                "matched_rule": st.get("matched_rule"),
            },
        )

    rb.add_event(
        action="dryrun_summary",
        target_role="security_gate",
        target_name=destination_origin,
        verification="aborted" if aborted else ("halted" if blocked_steps and not guardian_pin_verified else "verified"),
        policy_decision="block" if (blocked_steps and not guardian_pin_verified) or aborted else "allow",
        details={
            "plan_steps": len(plan_steps),
            "executed_steps": len(executed_steps),
            "blocked_steps": len(blocked_steps),
            "guardian_pin_verified": guardian_pin_verified,
            "external_bytes_leaked": external_bytes_leaked,
            "aborted": aborted,
            "destination_origin": destination_origin,
            "pii_fields_detected": pii_fields_detected,
        },
    )

    receipt = rb.finalize()
    ver = verify_receipt(receipt)
    sig = str(receipt.get("signature") or "")
    return {
        "ok": True,
        "receipt": receipt,
        "verification": {
            "valid": ver.valid,
            "reason": ver.reason,
            "event_count": ver.event_count,
        },
        "truncated_sig": f"{sig[:12]}…{sig[-8:]}" if len(sig) > 22 else sig,
    }


def verify_dryrun_receipt_payload(payload: dict[str, Any]) -> dict[str, Any]:
    """Verify an Ed25519-signed dry-run receipt."""
    receipt = payload.get("receipt") if isinstance(payload.get("receipt"), dict) else payload
    if not isinstance(receipt, dict):
        return {"ok": False, "valid": False, "reason": "Invalid receipt payload."}
    ver = verify_receipt(receipt)
    sig = str(receipt.get("signature") or "")
    return {
        "ok": True,
        "valid": ver.valid,
        "reason": ver.reason,
        "tampered_index": ver.tampered_index,
        "event_count": ver.event_count,
        "public_key": str(receipt.get("public_key") or ""),
        "truncated_sig": f"{sig[:12]}…{sig[-8:]}" if len(sig) > 22 else sig,
    }
