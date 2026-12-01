"""Safe field-matching and review-gate coverage for Form Autopilot."""

from pathlib import Path

from webx.form_autopilot import build_fill_plan, is_sensitive_control


ROOT = Path(__file__).resolve().parent.parent


def test_semantic_mapping_handles_contact_and_dropdown_fields_without_guessing_missing_data():
    profile = {
        "full_name": "Test Person",
        "email": "test.person@example.test",
        "phone": "+91 90000 00000",
        "organization": "Example College",
        "country": "India",
    }
    controls = [
        {"label": "Full name", "type": "text", "required": True},
        {"placeholder": "Email address", "type": "email", "required": True},
        {"label": "Phone number", "type": "tel"},
        {"label": "College name", "type": "text"},
        {"label": "Country", "type": "select-one", "options": ["India", "United States"]},
        {"label": "Course / major", "type": "text", "required": True},
    ]

    plan = build_fill_plan(controls, profile, "http://127.0.0.1:4173/form/autopilot.html")
    matches = {row["profile_field"]: row for row in plan["mappings"]}

    assert matches["full_name"]["value"] == "Test Person"
    assert matches["email"]["value"] == "test.person@example.test"
    assert matches["organization"]["value"] == "Example College"
    assert matches["country"]["value"] == "India"
    assert any(row["label"] == "Course / major" for row in plan["unmapped"])
    assert plan["requires_submit_approval"] is True


def test_sensitive_and_choice_controls_are_never_filled_from_guesses():
    assert is_sensitive_control({"type": "password", "label": "Password"})
    assert is_sensitive_control({"type": "text", "label": "One-time verification code"})
    assert is_sensitive_control({"type": "text", "autocomplete": "one-time-code"})

    plan = build_fill_plan(
        [
            {"label": "I agree to the terms", "type": "checkbox"},
            {"label": "Preferred workshop slot", "type": "radio"},
            {"label": "Security code", "type": "text"},
        ],
        {"bio_notes": "A profile note that must not be used as consent."},
    )

    assert not plan["mappings"]
    assert len(plan["unmapped"]) == 2
    assert len(plan["skipped_sensitive"]) == 1


def test_extension_requires_review_fill_and_explicit_submit_and_fixture_is_local_only():
    background = (ROOT / "webx-extension" / "background.js").read_text(encoding="utf-8")
    content = (ROOT / "webx-extension" / "content.js").read_text(encoding="utf-8")
    sidepanel = (ROOT / "webx-extension" / "sidepanel" / "sidepanel.js").read_text(encoding="utf-8")
    fixture = (ROOT / "demo" / "form" / "autopilot.html").read_text(encoding="utf-8")
    fixture_script = (ROOT / "demo" / "form" / "autopilot.js").read_text(encoding="utf-8")

    assert '"autopilot:applyReview"' in background
    assert '"autopilot:submitReview"' in background
    assert "payload.approved !== true" in background
    assert "function matchControlToTask" in background
    assert "The form changed after a selection" in background
    assert 'tabMessage(review.tabId, "form:submitAutopilot"' in background
    assert 'case "form:validateAutopilot"' in content
    assert 'case "form:submitAutopilot"' in content
    assert 'type === "checkbox"' in content
    assert 'type === "radio"' in content
    assert 'type === "select-one"' in background
    assert "Fill reviewed fields" in sidepanel
    assert 'dataset.value = "true"' in sidepanel
    assert 'actionButton(`${String(review.submitButton.text || "Submit")} on ${host}`' in sidepanel
    assert 'data-webx-confirmation' in fixture
    assert "event.preventDefault()" in fixture_script
    assert "fetch(" not in fixture_script

