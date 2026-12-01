# Webx — Problem Statement

Modern browser agents either leak user page data to cloud LLMs or execute brittle, unverified DOM actions without user-enforced security boundaries.

**Webx** is a local-first, zero-trust, voice-native AI browser layer designed to run on a **4 GB consumer GPU** (with deterministic offline fallbacks). It pairs a Manifest V3 Chrome extension with a local Python bridge server to deliver:

- **Closed Shadow DOM Isolation & Zero-Trust Execution**: UI overlays and side-panel controls are isolated from host page scripts.
- **Deterministic `PolicyGate` & Guardian PIN**: High-risk actions (submissions, purchases, account mutations) require explicit policy clearance and Guardian PIN approval.
- **Ed25519 Cryptographic Receipts**: Tamper-evident, locally signed execution receipts for Blast-Radius Dry-Run audits and verified runs.
- **Adversarial X-Ray**: Detects dark patterns, hidden fees, auto-renewal traps, and privacy trackers on live pages.
- **Living Prerequisite Graph & Explain Beats**: Extracts concept dependencies and generates synchronized visual/spoken explanations.
- **Blast-Radius Dry-Run & Smart Tab Comparator**: Simulates side effects before execution and compares multi-tab options with local reasoning.
- **8-Language Indian Voice & UI Localization**: Supports English plus 7 Indian languages across voice commands, TTS/STT, and side-panel UI.


