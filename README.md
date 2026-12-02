# webx

Webx — a voice-controlled AI browser agent for privacy, navigation, and cross-tab orchestration.

> **Project Category:** Hybrid (Developer Tool / Browser Extension + AI/ML)
> **Detected Stack:** Python, JavaScript / Node.js, FastAPI, Playwright, pytest, GitHub Actions

## Core Capabilities

- Category: **Hybrid**
- Powered by **Python**
- Powered by **JavaScript / Node.js**
- Powered by **FastAPI**
- Powered by **Playwright**
- Powered by **pytest**
- Powered by **GitHub Actions**
- `polyskill-extension/background.js` — PolySkill MV3 Service Worker — brokers chrome.storage.local and Ollama ranker calls.

## Architecture & Trust Model

Repository layout:

- `.github/`
- `assets/`
- `demo/`
- `docs/`
- `infra/`
- `polyskill-extension/`
- `scripts/`
- `skills/`
- `src/`
- `tests/`

Key entrypoints:

- `polyskill-extension/background.js`: PolySkill MV3 Service Worker — brokers chrome.storage.local and Ollama ranker calls.

## Commands / Integrations

CLI entrypoints:
- `webx`
CI/CD workflows:
- `.github/workflows/whackiest-readme.yml`

## Installation

```bash
webx --help
```

## Verification & Testing

```bash
python3 -m pytest -q
```

Detected test suites:
- `tests/`
- `tests/test_agent_verification.py`
- `tests/test_bridge_and_explain.py`
- `tests/test_canvas_gen.py`
- `tests/test_circle_search.py`
- `tests/test_circle_to_search.py`

## Problem Statement

# Webx — Problem Statement

Modern browser agents either leak user page data to cloud LLMs or execute brittle, unverified DOM actions without user-enforced security boundaries.

**Webx** is a local-first, zero-trust, voice-native AI browser layer designed to run on a **4 GB consumer GPU** (with deterministic offline fallbacks). It pairs a Manifest V3 Chrome extension with a local Python bridge server to deliver:

- **Closed Shadow DOM Isolation & Zero-Trust Execution**: UI overlays and side-panel controls are isolated from host page scripts.
- **Deterministic `PolicyGate` & Guardian PIN**: High-risk actions (submissions, purchases, account mutations) require explicit policy clearance and Guardian PIN approval.
- **Ed25519 Cryptographic Receipts**: Tamper-evident, locally signed execution receipts for Blast-Radius Dry-Run audits and verified runs.
- **Adversarial X-Ray**: Detects dark patterns, hidden fees, auto-renewal traps, and privacy trackers on live pages.
- **Living Prerequisite Graph & Explain Beats**: Extracts concept dependencies and generates synchronized visual/spoken explanations.
- **Blast-Radius Dry-Run & Smart Tab Comparator**: Simulates side effects before execution and compares multi-tab options with local reasoning.

## Architecture & Model Stack

Repository layout:

- `.github/`
- `assets/`
- `demo/`
- `docs/`
- `infra/`
- `polyskill-extension/`
- `scripts/`
- `skills/`
- `src/`
- `tests/`

Key entrypoints:

- `polyskill-extension/background.js`: PolySkill MV3 Service Worker — brokers chrome.storage.local and Ollama ranker calls.

## Datasets / Knowledge Sources

Configured workflows and repository modules for **datasets / knowledge sources**:

- `.github/`
- `assets/`
- `demo/`
- `docs/`
- `infra/`

## Evaluation & Benchmarks

```bash
python3 -m pytest -q
```

Detected test suites:
- `tests/`
- `tests/test_agent_verification.py`
- `tests/test_bridge_and_explain.py`
- `tests/test_canvas_gen.py`
- `tests/test_circle_search.py`
- `tests/test_circle_to_search.py`

## Setup & Usage

```bash
webx --help
```

## Key Features

### 1. Live Adversarial X-Ray & ScamShield
- Scans live pages for **red hidden prompt injections** (`opacity:0`, `font-size:0`, camouflaged/off-screen hijack instructions), **amber dark patterns** (`"Annual, billed monthly"` lock-ins, `"Ends 6 Dec."` countdown urgency banners, Year-2 promo price jumps, pre-checked paid add-ons), and **purple cross-tab memory contradictions** via SQLite FTS5 (`webx/memory_store.py`).
- Renders compact viewport-anchored pills inside a **Closed Shadow DOM** (`webx-extension/lens_canvas.js`, `dom_untouched: true`, zero `innerHTML`/`eval`) — never clamping off-screen pins onto unrelated cards — with an **`Inspect (N)` Where & Why drawer** (`Locate ↗` smooth-scrolls and spotlights the element) and spoken summary.

### 2. Zero-Number Screen-Aware Voice Agent
- Press `Shift+PageUp` or click the Ambient HUD / Sidepanel mic and speak naturally (`"open AI mode"`, `"switch to Hindi"`, `"click the camera icon"`, `"look up mechanical keyboards"`, `"play the second video"`).
- `webx-extension/voice_clicker.js` silently builds `getCompactScreenMap(50)` (`{ id, tag, role, editable, label, zone }`, including icon-only `aria-label`/`svg` controls) without cluttering the screen with number badges.
- `POST /voice/act-on-screen` (`webx/voice_router.py`) runs a `<30 ms` deterministic fast path with `bonsai-2:4b` fallback, executing `clickById` / `typeById` through `PolicyGate` and a single-voice `speechGenerationId` audio arbiter (`webx/voice.py`, `webx-extension/voice_bargein.js`).

### 3. PolySkill: Self-Healing Multi-Page Skills & Teach-by-Demo
- **Cold → Warm → Self-Healing (`webx-extension/polyskill_engine.js`, `polyskill_worker.js`):** Learns semantic controls (`role` + `name`) on first run, caches site adapters, replays future runs with **0 model calls**, and self-heals on UI drift with post-condition verification.
- **Multi-Page Teach-by-Demo (`polyskill_recorder.js`, `polyskill_compiler.js`):** Click **Record Demo** on any `http(s)` tab, perform a workflow across full-page reloads (persisted per-tab in `chrome.storage.local`), click **Stop & Compile** (compiled directly in the service worker) for a plain-English teach-back + `SKILL.md` bundle across `shopping_search_sort_open`, `video_search_play`, and `form_fill` blueprints, then **Self-Test & Save** with fresh parameters.
- **Ed25519 + PolicyGate (`polyskill_trust.js`):** Signs skill manifests and SHA-256 hash-chained step receipts with Ed25519 (`crypto.subtle`) and enforces Guardian PIN on high-risk actions.

### 4. Local-First Deep Research & Auto AI Comment Review
- **Deep Research (`webx/deep_research.py`):** Async multi-stage pipeline (`POST /api/deep_research/start` + `GET /api/deep_research/status/<jobId>`) with strict open-tab relevance filtering, 4-angle query decomposition, parallel gathering across **Wikipedia full plain-text extracts**, **arXiv Atom XML**, **OpenAlex** (`relevance_score:desc`), and **DuckDuckGo + direct web page reading**, followed by cited multi-section synthesis (`bonsai-2:4b` or deterministic extractive fallback) and Markdown export.
- **Auto AI Comment Review (`webx/deep_research.py`, `webx-extension/content.js`):** Scrapes up to 25 comments/reviews across YouTube, Amazon, Reddit, GitHub, Hacker News, and generic blogs; redacts PII; flags spam and prompt injections (`spamOrInjectionCount`); and produces sentiment breakdown, verdict, consensus, red flags, and top quote — surfaced automatically in the **Ambient HUD** (`Comment Review (N)`) and Sidepanel.

### 5. Circle-to-Search, Visual Explain, Smart Tab Compare & Local Vault
- **Circle-to-Search (`webx/vision_explain.py`, `webx/circle_grounding.py`):** Captures cropped regions (`devicePixelRatio`-aware), swaps VRAM cleanly to `gemma3:4b`, and grounds answers with PII-gated Wikipedia + DuckDuckGo snippets filtered by a strict token-overlap relevance gate.
- **Explain Beats, Narrated Diagrams & Living Prerequisite Graph:** (`webx/explain_beats.py`, `webx/narrated_diagram.py`, `webx/prereq_learning.py`) scoped strictly to main article content (`getMainContentRoot()`).
- **Smart Tab Compare, True-Cost Unit Price X-Ray & Local Vault:** (`webx/tab_comparator.py`, `webx/unit_price.py`, `webx/vault.py`, `webx/dryrun_audit.py`).

---

## Security & Privacy Invariants

- **Closed Shadow DOM (`dom_untouched: true`):** All overlays, pins, ripples, and drawers use `createElement` + `textContent` only — zero `innerHTML` or `eval`.
- **Fail-Closed `PolicyGate` + Guardian PIN:** Consequential clicks (`Place Order`, `Pay Now`, `Delete`) and non-GET form submissions require explicit user approval.
- **PII Redaction & Untrusted-Content Framing (`webx/pii.py`):** Blocks outbound search egress when PII is detected (`contains_sensitive_pii`) and redacts PII / strips prompt-injection payloads before calling local Ollama.

---

## Architecture & Quick Start

```
webx-extension/          # MV3 extension (background.js, polyskill_worker.js, content.js, overlay.js, lens_canvas.js, sidepanel/)
webx/                    # Local Python bridge (bridge_server.py :8766, deep_research.py, voice_router.py, xray_analyzer.py, ...)
tests/                   # Unit & Playwright Chromium extension integration tests
scripts/start_bridge.py  # Starts the local Webx bridge server at http://127.0.0.1:8766
```

### Run Locally
1. **Start Ollama** with `bonsai-2:4b` (and `gemma3:4b` for Circle-to-Search vision).
2. **Start the local bridge:**
   ```bash
   python3 scripts/start_bridge.py
   ```
3. **Load the extension:** Open `chrome://extensions` (or `brave://extensions`), enable **Developer mode**, and click **Load unpacked** → select `webx-extension/`.

---
