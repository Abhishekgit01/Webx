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

## System Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser (MV3 Extension — webx-extension/)"]
    CS["Content Scripts<br/>(content.js, overlay.js, xray_scanner.js,<br/>voice_clicker.js, polyskill_content.js)"]
    SD["Closed Shadow DOM<br/>(lens_canvas.js)<br/>dom_untouched: true"]
    SP["Sidepanel UI<br/>(sidepanel.html / sidepanel.js)"]
    SW["Service Worker<br/>(background.js + polyskill_worker.js)"]
    OFF["Offscreen Audio<br/>(offscreen.js · speechGenerationId)"]
    ST["chrome.storage.local<br/>(adapters, recordings, skills, vault)"]
    CS --> SD
    CS <--> SW
    SP <--> SW
    SW <--> OFF
    SW <--> ST
  end

  subgraph Bridge["Local Python Bridge (127.0.0.1:8766 — webx/bridge_server.py)"]
    API["ThreadingHTTPServer<br/>/voice_route · /voice/act-on-screen<br/>/xray/analyze · /vision_explain<br/>/api/deep_research/start · /api/review_comments"]
    SEC["Security & PII Gate<br/>(pii.py · policy.py · receipt.py)"]
    DB["SQLite + FTS5 Memory<br/>(memory_store.py)"]
    API --> SEC
    API <--> DB
  end

  subgraph LocalAI["Local AI & Voice Runtime (100% On-Device)"]
    OL["Ollama (127.0.0.1:11434)<br/>bonsai-2:4b (routing, X-Ray, research)<br/>gemma3:4b (Circle-to-Search vision)"]
    VT["Local Voice<br/>faster-whisper / whisper.cpp (STT)<br/>Kokoro / Woof + ElevenLabs hybrid (TTS)"]
  end

  subgraph Web["PII-Gated Public Sources (Zero Paid API Keys)"]
    SRC["Wikipedia API · arXiv Atom XML<br/>OpenAlex API · DuckDuckGo HTML"]
  end

  SW <-->|"HTTP JSON (localhost)"| API
  API <--> OL
  API <--> VT
  API -->|"Only when contains_sensitive_pii() == False"| SRC
```

---

## Architecture Layers & Module Map

### 1. Browser Extension (`webx-extension/`)
| Component | Files | Responsibility |
|---|---|---|
| **Service Worker & Orchestration** | `background.js`, `polyskill_worker.js`, `policy.js`, `receipt.js` | Routes all extension & voice commands, enforces `ALLOWED_CONTENT_TYPES`, manages multi-page PolySkill runs & recording persistence (`polyskill_recording_<tabId>`), and calls the local bridge. |
| **Closed Shadow DOM Canvas** | `lens_canvas.js`, `overlay.js`, `superpowers_ui.js` | Renders X-Ray pins, `Inspect (N)` Where & Why drawer, Ambient HUD, click ripples, and spotlights inside `attachShadow({ mode: "closed" })` using `createElement`/`textContent` only (`dom_untouched: true`, zero `innerHTML`/`eval`). |
| **Page Scanners & Voice Clicker** | `xray_scanner.js`, `scamshield_scanner.js`, `voice_clicker.js`, `target_resolver.js`, `content.js` | Detects hidden prompt injections, dark patterns, comments/reviews (`extractPageComments`), and silent viewport interactive maps (`getCompactScreenMap(50)`). |
| **PolySkill Engine & Trust** | `polyskill_engine.js`, `polyskill_recorder.js`, `polyskill_compiler.js`, `polyskill_trust.js`, `polyskill_content.js` | Cold → Warm → Self-Healing execution, multi-page Teach-by-Demo capture & worker compilation (`SKILL.md` + `replay.json`), and **Ed25519** (`crypto.subtle`) manifest + SHA-256 hash-chained receipt signing. |
| **Sidepanel & Offscreen Audio** | `sidepanel/sidepanel.html`, `sidepanel/sidepanel.js`, `offscreen.js`, `voice_bargein.js` | Apply (Vault), Live (Talk to Webx, Deep Research, Auto AI Comment Review), and Skills (PolySkill + Teach-by-Demo) panels, plus single-voice audio arbitration (`speechGenerationId`). |

### 2. Local Python Bridge (`webx/`)
| Module | Responsibility |
|---|---|
| `bridge_server.py` | `ThreadingHTTPServer` on `127.0.0.1:8766` exposing `/health`, `/voice_route`, `/voice/act-on-screen`, `/voice/resolve-target`, `/xray/analyze`, `/vision_explain`, `/api/deep_research`, `/api/deep_research/start`, `/api/deep_research/status/<jobId>`, `/api/review_comments`, `/tabs/compare`, `/diagram/generate`, `/prereq/*`, `/dryrun/*`, `/tts`, `/stt`. |
| `voice_router.py` | Deterministic + `bonsai-2:4b` voice routing, `act_on_screen` (`<30 ms` fast path + LLM fallback + question guard), and Jarvis briefings. |
| `deep_research.py` | Async multi-stage Deep Research (4-angle decomposition, open-tab noise/relevance gate, parallel Wikipedia/arXiv/OpenAlex/DDG+page reader, gap-fill, cited synthesis) and Auto AI Comment Review (sentiment, consensus, red flags, spam/injection guard). |
| `xray_analyzer.py` & `scamshield.py` | Cross-tab SQLite FTS5 contradiction checks + fine-print/urgency/lock-in analysis with `why` + `evidence` extraction. |
| `vision_explain.py` & `circle_grounding.py` | VRAM-swapped `gemma3:4b` Circle-to-Search + PII-gated Wikipedia/DuckDuckGo HTML grounding with strict token-overlap relevance gate. |
| `pii.py`, `policy.py`, `receipt.py`, `vault.py` | Fail-closed PII egress blocking (`contains_sensitive_pii`), PII redaction (`redact_pii`), `PolicyGate` + Guardian PIN enforcement, and hash-chained audit receipts. |
| `memory_store.py`, `tab_comparator.py`, `unit_price.py`, `narrated_diagram.py`, `prereq_learning.py` | SQLite FTS5 browsing memory, multi-tab comparison, true unit-price extraction, narrated diagrams, and prerequisite concept graphs. |

---

## Core Features

1. **Live Adversarial X-Ray & ScamShield:** Detects red hidden prompt injections, amber dark patterns (`"Annual, billed monthly"` lock-ins, `"Ends 6 Dec."` urgency banners, Year-2 promo price jumps, pre-checked add-ons), and purple cross-tab contradictions; renders viewport-only pills (zero off-screen clamping) + `Inspect (N)` drawer with `Locate ↗`.
2. **Zero-Number Screen-Aware Voice Agent:** Press `Shift+PageUp` or click the mic and speak naturally (`"open AI mode"`, `"switch to Hindi"`, `"click the camera icon"`, `"look up mechanical keyboards"`). Silently maps visible controls including icon-only `aria-label`/`svg` elements without number-badge clutter.
3. **PolySkill (Self-Healing + Multi-Page Teach-by-Demo):** Learns semantic controls on cold runs, replays at **0 model calls**, and compiles multi-page recordings (`Record Demo -> Stop & Compile -> Self-Test & Save`) in the service worker across `shopping_search_sort_open`, `video_search_play`, and `form_fill` blueprints with Ed25519-signed receipts.
4. **Local-First Deep Research & Auto AI Comment Review:** Multi-stage async research with live progress trace, strict open-tab relevance filtering, clickable `[n]` citations, Markdown export, and automatic comment/review summarization with prompt-injection & spam flagging surfaced in the Ambient HUD and Sidepanel.
5. **Circle-to-Search, Explain Beats, Narrated Diagrams & Smart Tab Compare:** Cropped region vision explain (`gemma3:4b`) with web grounding, main-content-scoped narrated explanations, and multi-tab price/feature comparison.

---

## Security & Privacy Guarantees
- **Zero Host DOM Mutation (`dom_untouched: true`):** Closed Shadow DOM + `createElement`/`textContent` only (no `innerHTML` or `eval`).
- **Fail-Closed `PolicyGate` + Guardian PIN:** High-risk clicks (`Place Order`, `Pay Now`, `Delete`) and non-GET form submits always require human approval.
- **Zero-Egress PII Guard & Untrusted-Content Framing:** `pii.contains_sensitive_pii()` blocks outbound searches on PII; `pii.redact_pii()` and `<untrusted_sources>` / `<untrusted_comments>` framing isolate external content from Ollama.

---

## Quick Start

1. **Install & start Ollama** with `bonsai-2:4b` (and `gemma3:4b` for Circle-to-Search vision).
2. **Start the local bridge:**
   ```bash
   python3 scripts/start_bridge.py
   ```
3. **Load the extension:** Open `chrome://extensions` (or `brave://extensions`), enable **Developer mode**, and click **Load unpacked** → select `webx-extension/`.

---
