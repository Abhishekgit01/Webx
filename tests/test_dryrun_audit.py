"""Tests for Pre-Flight Dry-Run PII Audit, Ed25519 Receipt Minting/Verification, and Voice Routing."""

from __future__ import annotations

import json
from pathlib import Path
import threading
import urllib.request

import pytest

from webx.bridge_server import create_bridge_server
from webx.dryrun_audit import (
    audit_dryrun_plan,
    mint_dryrun_receipt,
    verify_dryrun_receipt_payload,
)
from webx.voice_router import route_voice_utterance


def _post_json(url: str, payload: dict) -> dict:
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        return json.loads(resp.read().decode("utf-8"))


def test_dryrun_audit_detects_pii_types_without_leaking_values() -> None:
    res = audit_dryrun_plan(
        {
            "destination_origin": "http://127.0.0.1:8767/checkout",
            "page_origin": "http://127.0.0.1:8767",
            "fields": [
                {"name": "email", "type": "email", "value_preview": "aarav@example.com"},
                {"name": "phone", "type": "tel", "value_preview": "+91 98765 43210"},
                {"name": "password", "type": "password", "value_preview": "SuperSecret123!"},
                {"name": "cc-number", "type": "text", "autocomplete": "cc-number"},
                {"name": "address", "type": "text", "autocomplete": "street-address"},
            ],
            "steps": [
                {"index": 1, "tier": "green", "action": "fill", "label": "Fill Name"},
                {"index": 2, "tier": "red", "action": "submit", "label": "Place Order"},
            ],
        }
    )
    assert res["ok"] is True
    assert res["external_bytes_leaked"] == 0
    assert res["cloud_egress_bytes"] == 0
    assert res["risk_level"] == "red"
    assert set(["email", "phone", "password", "payment_card", "address"]).issubset(
        set(res["pii_fields_detected"])
    )
    serialized = json.dumps(res)
    assert "aarav@example.com" not in serialized
    assert "98765" not in serialized
    assert "SuperSecret123!" not in serialized


def test_dryrun_receipt_mint_verify_and_tamper_detection(tmp_path: Path) -> None:
    key_path = tmp_path / "test_ed25519.json"
    minted = mint_dryrun_receipt(
        {
            "goal": "Checkout Dry-Run",
            "plan_steps": [
                {"index": 1, "tier": "green", "action": "fill", "label": "Fill Name", "decision": "allow"},
                {"index": 2, "tier": "red", "action": "submit", "label": "Pay Now", "decision": "needs_approval"},
            ],
            "executed_steps": [{"index": 1, "tier": "green", "action": "fill", "label": "Fill Name"}],
            "blocked_steps": [{"index": 2, "tier": "red", "action": "submit", "label": "Pay Now"}],
            "guardian_pin_verified": False,
            "external_bytes_leaked": 0,
            "destination_origin": "http://127.0.0.1:8767/checkout",
            "pii_fields_detected": ["email", "phone"],
        },
        key_path=key_path,
    )
    assert minted["ok"] is True
    assert minted["verification"]["valid"] is True

    verified = verify_dryrun_receipt_payload({"receipt": minted["receipt"]})
    assert verified["ok"] is True
    assert verified["valid"] is True

    tampered = json.loads(json.dumps(minted["receipt"]))
    tampered["events"][0]["target_name"] = "TAMPERED_STEP"
    tamper_res = verify_dryrun_receipt_payload({"receipt": tampered})
    assert tamper_res["valid"] is False
    assert tamper_res["tampered_index"] == 0


def test_bridge_dryrun_endpoints(tmp_path: Path) -> None:
    server = create_bridge_server(host="127.0.0.1", port=0)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        audit = _post_json(
            f"http://127.0.0.1:{port}/dryrun/audit",
            {
                "destination_origin": "http://127.0.0.1:8767/checkout",
                "fields": [{"name": "email", "type": "email", "value_preview": "user@test.com"}],
                "steps": [{"index": 1, "tier": "red", "action": "submit", "label": "Pay"}],
            },
        )
        assert audit["ok"] is True
        assert audit["external_bytes_leaked"] == 0
        assert "email" in audit["pii_fields_detected"]
        assert "user@test.com" not in json.dumps(audit)

        minted = _post_json(
            f"http://127.0.0.1:{port}/dryrun/receipt/mint",
            {
                "goal": "Bridge Dry-Run",
                "plan_steps": [{"index": 1, "tier": "green", "action": "fill", "label": "Fill Name"}],
                "blocked_steps": [],
                "guardian_pin_verified": False,
                "external_bytes_leaked": 0,
            },
        )
        assert minted["ok"] is True
        assert minted["verification"]["valid"] is True

        verified = _post_json(
            f"http://127.0.0.1:{port}/dryrun/receipt/verify",
            {"receipt": minted["receipt"]},
        )
        assert verified["ok"] is True
        assert verified["valid"] is True
    finally:
        server.shutdown()
        server.server_close()


def test_voice_router_dryrun_commands() -> None:
    r1 = route_voice_utterance("preview before acting")
    assert r1["ok"] is True
    assert r1["action"] == "page_action"
    assert r1["params"]["command"] == "dry_run"

    r2 = route_voice_utterance("dry run checkout")
    assert r2["ok"] is True
    assert r2["action"] == "page_action"
    assert r2["params"]["command"] == "dry_run"
