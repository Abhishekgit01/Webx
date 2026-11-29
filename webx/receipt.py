"""Ed25519-signed hash-chained receipt builder and verifier (Step 2)."""

from __future__ import annotations

import base64
import hashlib
import json
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)
from cryptography.hazmat.primitives.serialization import (
    Encoding,
    NoEncryption,
    PrivateFormat,
    PublicFormat,
)

GENESIS_HASH = "0" * 64


def canonical_json(obj: Any) -> str:
    """Deterministic JSON serialization matching the JS canonicalJson() helper."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def compute_event_hash(event_without_hash: dict[str, Any]) -> str:
    """Compute SHA-256 hex digest of canonical_json(prev_hash + event_i)."""
    payload = canonical_json(event_without_hash).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def generate_ed25519_keypair() -> tuple[Ed25519PrivateKey, str]:
    """Generate an Ed25519 keypair and return (private_key, raw_public_key_b64)."""
    priv = Ed25519PrivateKey.generate()
    pub_raw = priv.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    return priv, base64.b64encode(pub_raw).decode("ascii")


def private_key_to_b64(priv: Ed25519PrivateKey) -> str:
    return base64.b64encode(
        priv.private_bytes(Encoding.Raw, PrivateFormat.Raw, NoEncryption())
    ).decode("ascii")


def private_key_from_b64(b64: str) -> Ed25519PrivateKey:
    return Ed25519PrivateKey.from_private_bytes(base64.b64decode(b64))


@dataclass
class ReceiptVerification:
    valid: bool
    reason: str
    tampered_index: int | None = None
    event_count: int = 0


class ReceiptBuilder:
    """Builds a SHA-256 hash-chained event log and signs the head digest with Ed25519."""

    def __init__(self, goal: str, private_key: Ed25519PrivateKey | None = None) -> None:
        self.goal = str(goal or "")
        self.created_at = datetime.now(timezone.utc).isoformat()
        if private_key is None:
            self._priv, self.public_key_b64 = generate_ed25519_keypair()
        else:
            self._priv = private_key
            pub_raw = private_key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
            self.public_key_b64 = base64.b64encode(pub_raw).decode("ascii")
        self.events: list[dict[str, Any]] = []

    def add_event(
        self,
        *,
        action: str,
        target_role: str = "",
        target_name: str = "",
        verification: str = "verified",
        policy_decision: str = "allow",
        provider_calls: list[dict[str, Any]] | None = None,
        details: dict[str, Any] | None = None,
        timestamp: str | None = None,
    ) -> dict[str, Any]:
        prev_hash = self.events[-1]["event_hash"] if self.events else GENESIS_HASH
        body: dict[str, Any] = {
            "index": len(self.events),
            "timestamp": timestamp or datetime.now(timezone.utc).isoformat(),
            "action": str(action),
            "target_role": str(target_role),
            "target_name": str(target_name),
            "verification": str(verification),
            "policy_decision": str(policy_decision),
            "provider_calls": list(provider_calls or []),
            "details": dict(details or {}),
            "prev_hash": prev_hash,
        }
        event_hash = compute_event_hash(body)
        event = {**body, "event_hash": event_hash}
        self.events.append(event)
        return event

    def finalize(self) -> dict[str, Any]:
        if not self.events:
            self.add_event(action="run_complete", verification="verified", policy_decision="allow")
        final_hash = self.events[-1]["event_hash"]
        sig_bytes = self._priv.sign(final_hash.encode("utf-8"))
        return {
            "version": "1.0",
            "algorithm": "Ed25519",
            "hash_algorithm": "SHA-256",
            "goal": self.goal,
            "created_at": self.created_at,
            "public_key": self.public_key_b64,
            "final_hash": final_hash,
            "signature": base64.b64encode(sig_bytes).decode("ascii"),
            "events": list(self.events),
        }


def verify_receipt(receipt: dict[str, Any]) -> ReceiptVerification:
    """Recompute the SHA-256 chain and verify the Ed25519 signature."""
    events = receipt.get("events")
    if not isinstance(events, list) or not events:
        return ReceiptVerification(valid=False, reason="Receipt contains no events.", tampered_index=0)

    expected_prev = GENESIS_HASH
    for idx, ev in enumerate(events):
        if not isinstance(ev, dict):
            return ReceiptVerification(valid=False, reason=f"Tampered at event #{idx}: invalid object.", tampered_index=idx, event_count=len(events))
        if ev.get("index") != idx:
            return ReceiptVerification(valid=False, reason=f"Tampered at event #{idx}: index mismatch.", tampered_index=idx, event_count=len(events))
        if ev.get("prev_hash") != expected_prev:
            return ReceiptVerification(valid=False, reason=f"Tampered at event #{idx}: prev_hash mismatch.", tampered_index=idx, event_count=len(events))
        body = {k: v for k, v in ev.items() if k != "event_hash"}
        recomputed = compute_event_hash(body)
        if ev.get("event_hash") != recomputed:
            return ReceiptVerification(valid=False, reason=f"Tampered at event #{idx}: event_hash mismatch.", tampered_index=idx, event_count=len(events))
        expected_prev = recomputed

    if receipt.get("final_hash") != expected_prev:
        return ReceiptVerification(
            valid=False,
            reason=f"Tampered at event #{len(events) - 1}: final_hash mismatch.",
            tampered_index=len(events) - 1,
            event_count=len(events),
        )

    try:
        pub_bytes = base64.b64decode(str(receipt.get("public_key") or ""))
        sig_bytes = base64.b64decode(str(receipt.get("signature") or ""))
        pub_key = Ed25519PublicKey.from_public_bytes(pub_bytes)
        pub_key.verify(sig_bytes, expected_prev.encode("utf-8"))
    except (InvalidSignature, Exception) as exc:
        return ReceiptVerification(
            valid=False,
            reason=f"Invalid Ed25519 signature ({exc}).",
            tampered_index=None,
            event_count=len(events),
        )

    return ReceiptVerification(
        valid=True,
        reason="Verified: hash chain intact & Ed25519 signature valid",
        tampered_index=None,
        event_count=len(events),
    )
