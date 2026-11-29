"""Unit tests for Step 6: Zero-Trust Encrypted Vault & Self-Healing Skills."""

from __future__ import annotations

import json

import pytest

from webx.skills_recorder import (
    build_recorded_step,
    is_irreversible_step,
    relocate_by_fingerprint,
    resolve_step_value,
)
from webx.vault import (
    VaultAuthError,
    append_ledger_entry,
    apply_field_firewall,
    create_demo_vault,
    decrypt_vault,
    draft_custom_response,
    encrypt_vault,
    get_active_persona,
)


def test_aes_gcm_vault_roundtrip_and_zero_plaintext_leak():
    vault = create_demo_vault()
    envelope = encrypt_vault(vault, "demo1234")
    serialized = json.dumps(envelope)

    assert envelope["kdf"] == "PBKDF2-SHA256"
    assert envelope["iterations"] == 100_000
    assert "aarav.student@iitb.ac.in" not in serialized
    assert "+91 98765 43210" not in serialized
    assert "IIT Bombay" not in serialized

    with pytest.raises(VaultAuthError):
        decrypt_vault(envelope, "wrong-passphrase")

    decrypted = decrypt_vault(envelope, "demo1234")
    assert decrypted["active_persona"] == "Student / Hackathon"
    assert decrypted["personas"]["Job Seeker"]["email"] == "aarav.sharma.eng@example.com"


def test_persona_firewall_custom_draft_and_ledger():
    vault = create_demo_vault()
    name, persona = get_active_persona(vault, "Job Seeker")
    assert name == "Job Seeker"
    assert persona["organization"] == "WebX Labs"

    plan = [
        {"vault_field": "full_name", "value": persona["full_name"]},
        {"vault_field": "email", "value": persona["email"]},
        {"vault_field": "phone", "value": persona["phone"]},
    ]
    filtered = apply_field_firewall(plan, {"full_name", "email"})
    assert [s["vault_field"] for s in filtered] == ["full_name", "email"]

    draft = draft_custom_response("Describe a recent project", persona, router=None)
    assert "Senior Systems Engineer" in draft
    assert "WebX Labs" in draft
    assert "pipelines" in draft.lower()

    entry = append_ledger_entry(
        vault,
        origin="https://apply.example.com",
        persona="Job Seeker",
        fields_shared=["full_name", "email"],
        receipt_hash="abc123receipt",
    )
    assert entry["origin"] == "https://apply.example.com"
    assert entry["fields_shared"] == ["full_name", "email"]
    assert len(vault["ledger"]) == 1


def test_skill_auto_parameterization_and_sensitive_refusal():
    vault = create_demo_vault()
    _, student = get_active_persona(vault, "Student / Hackathon")

    email_step = build_recorded_step(
        action="input",
        fingerprint={"tag": "input", "role": "textbox", "name": "Email", "attrs": {"id": "email"}},
        value=student["email"],
        persona_fields=student,
        is_sensitive=False,
    )
    assert email_step["value"] == "{{vault.email}}"
    assert email_step["skipped_sensitive"] is False

    pw_step = build_recorded_step(
        action="input",
        fingerprint={"tag": "input", "role": "textbox", "name": "Password", "attrs": {"type": "password"}},
        value="super-secret-password",
        persona_fields=student,
        is_sensitive=True,
    )
    assert pw_step["value"] is None
    assert pw_step["skipped_sensitive"] is True

    # Replay with Job Seeker persona + firewall
    _, job_seeker = get_active_persona(vault, "Job Seeker")
    val, vfield = resolve_step_value(email_step, job_seeker, allowed_fields={"email", "full_name"})
    assert vfield == "email"
    assert val == "aarav.sharma.eng@example.com"

    blocked_val, _ = resolve_step_value(email_step, job_seeker, allowed_fields={"full_name"})
    assert blocked_val is None


def test_self_healing_relocation_and_irreversible_guard():
    original_fp = {
        "tag": "button",
        "role": "button",
        "name": "Continue",
        "text": "Continue",
        "attrs": {"id": "btn-next", "class": "primary-cta"},
        "neighbors": ["Track selection"],
    }
    mutated_candidates = [
        {
            "tag": "button",
            "role": "button",
            "name": "Cancel",
            "text": "Cancel",
            "attrs": {"id": "btn-cancel", "class": "ghost"},
            "neighbors": ["Footer"],
        },
        {
            "tag": "button",
            "role": "button",
            "name": "Continue to Next Step",
            "text": "Continue to Next Step",
            "attrs": {"id": "redesigned-step-cta", "class": "new-pill-btn"},
            "neighbors": ["Track selection"],
        },
    ]

    match, score = relocate_by_fingerprint(original_fp, mutated_candidates, min_score=0.45)
    assert match is not None
    assert match["attrs"]["id"] == "redesigned-step-cta"
    assert score >= 0.45

    submit_step = build_recorded_step(
        action="click",
        fingerprint={"tag": "button", "role": "button", "name": "Submit Application", "text": "Submit Application"},
    )
    assert is_irreversible_step(submit_step) is True
