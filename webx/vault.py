"""Zero-Trust Encrypted Personal Vault (Step 6).

Mirrors the WebCrypto AES-256-GCM + PBKDF2-HMAC-SHA256 (100,000 iterations,
16-byte random salt, 12-byte random IV) format used by `webx-extension/vault.js`.
"""

from __future__ import annotations

import base64
import json
import os
import re
from datetime import datetime, timezone
from typing import Any

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC


PBKDF2_ITERATIONS = 100_000
SALT_BYTES = 16
IV_BYTES = 12


class VaultAuthError(ValueError):
    """Raised when vault decryption fails due to bad passphrase or tampering."""


def create_demo_vault() -> dict[str, Any]:
    """Return a pre-populated demo vault with Student / Hackathon & Job Seeker personas."""
    return {
        "active_persona": "Student / Hackathon",
        "personas": {
            "Student / Hackathon": {
                "full_name": "Aarav Sharma",
                "first_name": "Aarav",
                "last_name": "Sharma",
                "email": "aarav.student@iitb.ac.in",
                "phone": "+91 98765 43210",
                "organization": "IIT Bombay",
                "role": "CS Undergrad & Hackathon Builder",
                "city": "Mumbai",
                "postal_code": "400076",
                "country": "India",
                "website": "https://aarav.dev",
                "github": "https://github.com/aarav-builds",
                "linkedin": "https://linkedin.com/in/aarav-sharma",
                "projects": "Built Webx, a local-first privacy & accessibility browser agent with Ed25519 receipts.",
                "highlights": "Won Smart India Hackathon; shipped 4 open-source developer tools.",
                "bio_notes": "Passionate about local AI, browser security, and accessible tools.",
            },
            "Job Seeker": {
                "full_name": "Aarav Sharma",
                "first_name": "Aarav",
                "last_name": "Sharma",
                "email": "aarav.sharma.eng@example.com",
                "phone": "+91 98201 11223",
                "organization": "WebX Labs",
                "role": "Senior Systems Engineer",
                "city": "Bengaluru",
                "postal_code": "560001",
                "country": "India",
                "website": "https://aarav.dev",
                "github": "https://github.com/aarav-builds",
                "linkedin": "https://linkedin.com/in/aarav-sharma",
                "projects": "Architected low-latency Python & TypeScript browser automation pipelines.",
                "highlights": "5+ years in distributed systems, security, and ML inference.",
                "bio_notes": "Seeking backend or AI systems engineering roles.",
            },
            "Shopping": {
                "full_name": "Aarav Sharma",
                "first_name": "Aarav",
                "last_name": "Sharma",
                "email": "aarav.orders@example.com",
                "phone": "+91 98765 43210",
                "organization": "",
                "role": "",
                "city": "Mumbai",
                "postal_code": "400076",
                "country": "India",
                "website": "",
                "github": "",
                "linkedin": "",
                "projects": "",
                "highlights": "",
                "bio_notes": "Standard shipping address.",
            },
        },
        "ledger": [],
    }


def _derive_key(passphrase: str, salt: bytes, iterations: int = PBKDF2_ITERATIONS) -> bytes:
    if not passphrase:
        raise VaultAuthError("Passphrase must not be empty.")
    kdf = PBKDF2HMAC(
        algorithm=hashes.SHA256(),
        length=32,
        salt=salt,
        iterations=iterations,
    )
    return kdf.derive(passphrase.encode("utf-8"))


def encrypt_vault(vault_data: dict[str, Any], passphrase: str) -> dict[str, Any]:
    """Encrypt vault dictionary into an AES-256-GCM JSON-serializable envelope."""
    salt = os.urandom(SALT_BYTES)
    iv = os.urandom(IV_BYTES)
    key = _derive_key(passphrase, salt, PBKDF2_ITERATIONS)
    plaintext = json.dumps(vault_data, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    ct = AESGCM(key).encrypt(iv, plaintext, None)
    return {
        "v": 1,
        "kdf": "PBKDF2-SHA256",
        "iterations": PBKDF2_ITERATIONS,
        "salt_b64": base64.b64encode(salt).decode("ascii"),
        "iv_b64": base64.b64encode(iv).decode("ascii"),
        "ct_b64": base64.b64encode(ct).decode("ascii"),
    }


def decrypt_vault(envelope: dict[str, Any], passphrase: str) -> dict[str, Any]:
    """Decrypt an AES-256-GCM vault envelope; raises VaultAuthError on bad passphrase."""
    try:
        salt = base64.b64decode(envelope["salt_b64"])
        iv = base64.b64decode(envelope["iv_b64"])
        ct = base64.b64decode(envelope["ct_b64"])
        iterations = int(envelope.get("iterations", PBKDF2_ITERATIONS))
    except Exception as exc:
        raise VaultAuthError("Invalid encrypted vault envelope.") from exc

    key = _derive_key(passphrase, salt, iterations)
    try:
        plaintext = AESGCM(key).decrypt(iv, ct, None)
        data = json.loads(plaintext.decode("utf-8"))
        if not isinstance(data, dict):
            raise VaultAuthError("Decrypted vault payload is not an object.")
        return data
    except InvalidTag as exc:
        raise VaultAuthError("Wrong passphrase or corrupted vault.") from exc
    except VaultAuthError:
        raise
    except Exception as exc:
        raise VaultAuthError("Failed to decode decrypted vault.") from exc


def get_active_persona(vault_data: dict[str, Any], persona_name: str | None = None) -> tuple[str, dict[str, str]]:
    """Return (persona_name, fields_dict) for the requested or active persona."""
    personas = vault_data.get("personas") or {}
    name = persona_name or vault_data.get("active_persona") or next(iter(personas), "Default")
    fields = dict(personas.get(name) or {})
    return name, fields


def apply_field_firewall(
    fill_plan: list[dict[str, Any]],
    allowed_fields: set[str] | list[str] | None,
) -> list[dict[str, Any]]:
    """Filter a fill plan so unchecked Per-Site Field Firewall fields are strictly skipped."""
    if allowed_fields is None:
        return list(fill_plan)
    allowed = {str(f) for f in allowed_fields}
    return [step for step in fill_plan if str(step.get("vault_field") or "") in allowed]


def draft_custom_response(
    prompt: str,
    persona_fields: dict[str, str],
    router: Any = None,
) -> str:
    """Draft a concise 2-3 sentence answer grounded strictly in persona_fields."""
    clean_prompt = re.sub(r"\s+", " ", str(prompt or "")).strip()
    role = (persona_fields.get("role") or "").strip()
    org = (persona_fields.get("organization") or "").strip()
    projects = (persona_fields.get("projects") or "").strip()
    highlights = (persona_fields.get("highlights") or "").strip()
    bio = (persona_fields.get("bio_notes") or "").strip()

    if router is not None:
        try:
            facts = {k: v for k, v in persona_fields.items() if v and k in {
                "full_name", "role", "organization", "projects", "highlights", "bio_notes", "github", "website"
            }}
            schema = {
                "type": "object",
                "properties": {"draft": {"type": "string"}},
                "required": ["draft"],
            }
            messages = [
                {
                    "role": "system",
                    "content": (
                        "Write a concise 2-3 sentence first-person answer to the form question "
                        "using ONLY the provided user facts. Do not invent any facts."
                    ),
                },
                {
                    "role": "user",
                    "content": f"Question: {clean_prompt}\nUser facts: {json.dumps(facts)}",
                },
            ]
            out = router.generate_structured(messages, schema, max_tokens=140, timeout=4.0)
            draft = str((out or {}).get("draft") or "").strip()
            if draft:
                return draft
        except Exception:
            pass

    # Deterministic vault-grounded fallback
    parts: list[str] = []
    if role and org:
        parts.append(f"I am a {role} at {org}.")
    elif role:
        parts.append(f"I work as a {role}.")
    if projects and ("project" in clean_prompt.lower() or "built" in clean_prompt.lower() or not parts):
        parts.append(projects if projects.endswith(".") else f"{projects}.")
    if highlights:
        parts.append(highlights if highlights.endswith(".") else f"{highlights}.")
    elif bio and len(parts) < 2:
        parts.append(bio if bio.endswith(".") else f"{bio}.")

    if not parts:
        return "Grounded response unavailable: add projects or bio notes to your active Vault persona."
    return " ".join(parts[:3])


def append_ledger_entry(
    vault_data: dict[str, Any],
    *,
    origin: str,
    persona: str,
    fields_shared: list[str],
    receipt_hash: str,
) -> dict[str, Any]:
    """Append a 'Where My Data Went' entry to the vault's local ledger."""
    entry = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "origin": origin,
        "persona": persona,
        "fields_shared": list(fields_shared),
        "receipt_hash": receipt_hash,
    }
    ledger = vault_data.setdefault("ledger", [])
    ledger.append(entry)
    return entry
