"""Portable Ed25519-signed .webxskill.json packs with strict PII & secret scrubbing."""

from __future__ import annotations

import base64
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
from typing import Any

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

DEFAULT_KEY_PATH = Path.home() / ".webx" / "skills_signing_key.json"

_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_PHONE_RE = re.compile(r"(?<!\w)(?:\+?\d[\d\s\-().]{7,}\d)(?!\w)")
_TOKEN_RE = re.compile(r"\b(?:xi-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{12,}|Bearer\s+[A-Za-z0-9._-]{10,})\b", re.I)
_VAULT_PLACEHOLDER_RE = re.compile(r"^\{\{vault\.[a-zA-Z0-9_.-]+\}\}$")


def _canonical_pack_payload(pack: dict[str, Any]) -> bytes:
    """Serialize the signable skill pack fields deterministically."""
    signable = {
        "pack_version": str(pack.get("pack_version") or "1.0"),
        "id": str(pack.get("id") or ""),
        "name": str(pack.get("name") or ""),
        "target_url": str(pack.get("target_url") or ""),
        "steps": pack.get("steps") if isinstance(pack.get("steps"), list) else [],
        "signed_at": str(pack.get("signed_at") or ""),
    }
    return json.dumps(signable, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def scan_skill_for_pii(skill: dict[str, Any]) -> list[str]:
    """Return a list of PII/secret violations; empty list means clean."""
    errors: list[str] = []
    steps = skill.get("steps") if isinstance(skill.get("steps"), list) else []
    for idx, step in enumerate(steps):
        if not isinstance(step, dict):
            continue
        field_key = str(step.get("fieldKey") or step.get("field") or "").lower()
        for key in ("value", "text", "valueTemplate", "payloadText"):
            raw = step.get(key)
            if not isinstance(raw, str) or not raw.strip():
                continue
            val = raw.strip()
            if _VAULT_PLACEHOLDER_RE.match(val):
                continue
            if "password" in field_key or "secret" in field_key or "token" in field_key:
                errors.append(f"Step {idx + 1}: literal value not allowed for sensitive field '{field_key}' (use {{vault.*}})")
            if _EMAIL_RE.search(val):
                errors.append(f"Step {idx + 1}: literal email detected in '{key}' (use {{vault.email}})")
            if _PHONE_RE.search(val):
                errors.append(f"Step {idx + 1}: literal phone number detected in '{key}' (use {{vault.phone}})")
            if _TOKEN_RE.search(val):
                errors.append(f"Step {idx + 1}: literal API token/bearer detected in '{key}'")
    return errors


def extract_required_vault_fields(skill: dict[str, Any]) -> list[str]:
    """Extract unique {{vault.*}} field names referenced by the skill steps."""
    found: list[str] = []
    seen: set[str] = set()
    steps = skill.get("steps") if isinstance(skill.get("steps"), list) else []
    for step in steps:
        if not isinstance(step, dict):
            continue
        for key in ("value", "text", "valueTemplate", "payloadText"):
            raw = str(step.get(key) or "")
            for m in re.finditer(r"\{\{vault\.([a-zA-Z0-9_.-]+)\}\}", raw):
                fld = m.group(1)
                if fld not in seen:
                    seen.add(fld)
                    found.append(fld)
    return found


def load_or_create_signing_key(key_path: Path = DEFAULT_KEY_PATH) -> tuple[Ed25519PrivateKey, str]:
    """Load persistent Ed25519 signing key or generate a new one."""
    try:
        if key_path.exists():
            data = json.loads(key_path.read_text(encoding="utf-8"))
            priv = Ed25519PrivateKey.from_private_bytes(base64.b64decode(data["private_key"]))
            pub_b64 = base64.b64encode(
                priv.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
            ).decode("ascii")
            return priv, pub_b64
    except Exception:
        pass

    priv = Ed25519PrivateKey.generate()
    priv_b64 = base64.b64encode(
        priv.private_bytes(serialization.Encoding.Raw, serialization.PrivateFormat.Raw, serialization.NoEncryption())
    ).decode("ascii")
    pub_b64 = base64.b64encode(
        priv.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    ).decode("ascii")
    try:
        key_path.parent.mkdir(parents=True, exist_ok=True)
        key_path.write_text(json.dumps({"private_key": priv_b64, "public_key": pub_b64}, indent=2), encoding="utf-8")
    except Exception:
        pass
    return priv, pub_b64


def sign_skill_pack(
    skill: dict[str, Any],
    *,
    private_key: Ed25519PrivateKey | None = None,
    key_path: Path = DEFAULT_KEY_PATH,
) -> dict[str, Any]:
    """Scrub PII/secrets and sign a .webxskill.json pack with Ed25519."""
    if not isinstance(skill, dict) or not isinstance(skill.get("steps"), list) or not skill["steps"]:
        raise ValueError("Skill must contain a non-empty 'steps' list.")

    pii_errors = scan_skill_for_pii(skill)
    if pii_errors:
        raise ValueError("; ".join(pii_errors))

    if private_key is None:
        priv, pub_b64 = load_or_create_signing_key(key_path)
    else:
        priv = private_key
        pub_b64 = base64.b64encode(
            priv.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
        ).decode("ascii")

    pack: dict[str, Any] = {
        "pack_version": "1.0",
        "id": str(skill.get("id") or f"skill-{hashlib.sha256(str(skill.get('name') or 'pack').encode()).hexdigest()[:8]}"),
        "name": str(skill.get("name") or "Webx Skill Pack"),
        "target_url": str(skill.get("target_url") or ""),
        "steps": skill["steps"],
        "required_vault_fields": extract_required_vault_fields(skill),
        "signed_at": datetime.now(timezone.utc).isoformat(),
        "algorithm": "Ed25519",
        "public_key": pub_b64,
    }
    digest = hashlib.sha256(_canonical_pack_payload(pack)).digest()
    sig = priv.sign(digest)
    pack["payload_sha256"] = digest.hex()
    pack["signature"] = base64.b64encode(sig).decode("ascii")
    return pack


def verify_skill_pack(pack: dict[str, Any]) -> dict[str, Any]:
    """Verify Ed25519 signature and confirm zero raw PII/secrets in a .webxskill.json pack."""
    if not isinstance(pack, dict):
        return {"ok": False, "valid_signature": False, "pii_clean": False, "errors": ["Pack must be a JSON object."]}

    errors: list[str] = []
    pii_errors = scan_skill_for_pii(pack)
    pii_clean = len(pii_errors) == 0
    errors.extend(pii_errors)

    valid_sig = False
    try:
        pub_b64 = str(pack.get("public_key") or "")
        sig_b64 = str(pack.get("signature") or "")
        if not pub_b64 or not sig_b64:
            errors.append("Missing Ed25519 public_key or signature.")
        else:
            pub = Ed25519PublicKey.from_public_bytes(base64.b64decode(pub_b64))
            sig = base64.b64decode(sig_b64)
            digest = hashlib.sha256(_canonical_pack_payload(pack)).digest()
            pub.verify(sig, digest)
            valid_sig = True
    except Exception as exc:
        errors.append(f"Invalid Ed25519 signature: {exc}")

    return {
        "ok": bool(valid_sig and pii_clean),
        "valid_signature": valid_sig,
        "pii_clean": pii_clean,
        "required_vault_fields": extract_required_vault_fields(pack),
        "errors": errors,
    }
