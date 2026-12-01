---
name: safe-form-guard
description: Fill only non-PII form fields (skipping password, card, OTP, email, and phone), verify field values, and intentionally halt before submit via PolicyGate with Guardian PIN required.
---

# Safe Form Guard (PolicyGate)

## Steps
1. `fill_safe_fields(name, note)` — fill visible non-PII text/textarea inputs while skipping password, card, CVV, OTP, PIN, email, and phone fields; verify values match.
2. `guard_submit()` — locate any Submit/Checkout/Send button and intentionally halt via `WebxPolicy.PolicyGate` (`guardianPinRequired: true`) without clicking.

## Deterministic Verification & PolicyGate
- Never submits forms or touches PII/credential fields.
- Emits `{ haltedByPolicy: true, guardianPinRequired: true }` and a verified Ed25519-signed receipt.
