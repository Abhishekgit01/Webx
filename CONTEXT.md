# Webx — Complete Project Context

> **The local-first, privacy-first browser agent that refuses dark patterns, moves values across tabs without the clipboard, and proves its work with a receipt.**

- **Repository:** `/home/abhi/Projects/webx`
- **Git HEAD:** `main` @ `5a97eee` (*Merge pull request #1 from jhansi131619-bit/main*)
- **Local Working Tree:** Uncommitted updates in `webx-extension/` (`background.js`, `content.js`, `sidepanel/sidepanel.html`, `sidepanel/sidepanel.js`, `README.md`) + untracked `PRESENTATION_CONTEXT.md`
- **Last Updated:** 2026-11-29

---

## 1. What Webx Is

Most AI agent demos show a chatbot *claiming* it completed a task. Webx focuses on the hostile parts of the web that break real browser automation: manipulative cookie-consent overlays, background trackers, brittle selectors, cross-tab copy-paste, and unverified form submissions.

Webx ships two working surfaces built around the same 5-phase pattern:

1. **Python + Playwright Reference Agent & Mission Control (`webx/`, `demo/`):**
   - Deterministic, offline-ready local demo (`http://127.0.0.1:4173/shop/` → `http://127.0.0.1:4173/form/`) orchestrated from a FastAPI + SSE dashboard (`http://127.0.0.1:8000` or `--port 8010`).
   - Emits a single structured event stream to the terminal, live SSE dashboard, `trace.jsonl`, `run.json`, `memory.json`, `report.md`, and 6 screenshots in `artifacts/latest/`.
2. **Manifest V3 Chrome Extension (`webx-extension/`):**
   - Zero-build-step side-panel agent (`Ctrl + Shift + Y` / `Cmd + Shift + Y`) that runs on **live websites** and **Google Forms**.
   - Blocks tracker requests at the network layer via `declarativeNetRequest` (`rules/trackers.json`), rejects cookie banners, extracts prices, compares prices across tabs, and auto-fills/submits the target form.

---

## 2. Architecture & Core Mechanics

### 5-Phase Guarded Runbook
| Phase | Python (`webx/`) | Chrome Extension (`webx-extension/`) | Verification |
| :--- | :--- | :--- | :--- |
| **1. Open / Context** | Opens local storefront in Tab 1 | Uses active tab or opens default live product | Page visible & loaded (`waitForTabReady`) |
| **2. Privacy Sentinel** | Clicks reject + aborts 3 tracker routes | Rejects consent banner + DNR tracker rules | Consent state verified / banner hidden |
| **3. Extract / Capture** | Reads first product (`$149.00`) | Tiered extractor (`JSON-LD` → `DOM` → `regex`) | Price normalized + method recorded |
| **4. Cross-Tab Handoff** | Writes `memory.json` handoff record | Saves to `chrome.storage.session` | Explicit `source → target` provenance |
| **5. Form Fill & Verify** | Fills fields, submits, waits for receipt | Injects value, submits, checks confirmation | Field read-back + visible receipt / `/formResponse` |

### Fallback Ladders
- **Consent Rejection:** `[data-webx-reject]` → `#reject-all` → OneTrust / Cookiebot IDs → ARIA/role/text scoring (`Reject all`, `Decline`, `Necessary only`) → JS DOM walker → optional vision click (Python) / local hide + blocker log.
- **Price Extraction (Extension `content.js`):**
  1. `extractFromDemoCard` (`[data-webx-first-product]`)
  2. `extractFromJsonLd` (`application/ld+json` `Product` / `offers.price`)
  3. `extractFromMicrodata` (`[itemprop='price']`)
  4. `extractFromMeta` (`og:price:amount`, `product:price:amount`)
  5. `extractFromDataPrices` (`[data-webx-price]`, `[data-price]`)
  6. `extractFromSelectors` (`.product-price`, `.price`, `[class*='current-price' i]`, etc.)
  7. `extractFromBodyText` (currency regex fallback)

### Optional Integrations (Fail-Soft)
All external services are optional; if keys are missing or offline, Webx degrades cleanly without failing the mission:
- **Vision Fallback (`webx/llm.py`):** `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` for unfamiliar controls.
- **Voice (`webx/voice.py`, `sidepanel.js`):** Browser `SpeechSynthesis` by default; optional `ELEVENLABS_API_KEY` for neural audio.
- **Cloud Run Memory (`webx/cloud.py`, `infra/`):** Optional AWS SAM stack (API Gateway HTTP API → Python 3.12 Lambda → DynamoDB) configured via `WEBX_CLOUD_URL` / `WEBX_CLOUD_TOKEN` or extension settings.

---

## 3. Current Extension Behavior & Defaults (`webx-extension/`)

Recent updates made in this session so every quick-action button works out of the box:

- **Default Target Google Form (`DEFAULT_TARGET_FORM_URL`):**
  `https://docs.google.com/forms/d/e/1FAIpQLSc4DxOKb7AUBpN01aqSON1BdUWjx1Pxo682dH59GVoWgcXj6Q/viewform`
  *(Question: `price 1 *` short-answer field; set in `background.js`, `sidepanel/sidepanel.js`, and `webx-extension/README.md`.)*
- **Default Live Product (`DEFAULT_LIVE_PRODUCT_URL`):**
  `https://www.ikea.com/us/en/p/fado-table-lamp-white-70096377/` (`$29.99` via `Product` JSON-LD).
  - `resolveSourceTab()` in `background.js` uses your active `http(s)` tab if one is open, or automatically opens `DEFAULT_LIVE_PRODUCT_URL` if you're on `chrome://newtab`, `chrome://extensions`, or only have the target form open.
- **Multi-Tab Price Comparison (`Compare prices` button):**
  - Added to `sidepanel.html` and `sidepanel.js` (`renderComparison()`), wired to `comparePrices()` in `background.js` (`price:compare` message & `"compare"` / `"cheapest"` / `"best price"` command intent).
  - Scans open non-target-form tabs (auto-rejecting consent banners), or opens `DEFAULT_COMPARE_URLS` if fewer than 2 tabs are open:
    1. `https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html` (`£51.77`)
    2. `https://books.toscrape.com/catalogue/tipping-the-velvet_999/index.html` (`£53.74`)
  - Sorts extracted prices ascending, marks the lowest as `BEST` (`state.capture`), and lets **Fill form** submit the winning price directly.
- **Tab Load & Auto-Capture Fixes:**
  - `openOrFocus()` now awaits `waitForTabReady()` so newly opened tabs finish loading before extraction.
  - `applyStoredCapture()` (**Fill form**) automatically runs `captureFromActiveTab()` first if no price is stored yet.
  - `extractPrice()` in `content.js` prioritizes `JSON-LD` / `microdata` / `meta` ahead of generic `[data-price]` so IKEA's `$4.99` upsell widget no longer overrides the `$29.99` lamp price.

### Verified Live Sites (Probed with Chrome)
| Site | Status | Best For | Observed Behavior |
| :--- | :---: | :--- | :--- |
| **IKEA US (FADO Lamp)** (`ikea.com/us/en/p/fado-table-lamp-white-70096377/`) | `200` | Live price extraction | `~4.3s`, extracts **`$29.99`** from `Product` JSON-LD. |
| **Books to Scrape — *A Light in the Attic*** | `200` | Price comparison #1 | `~3.3s`, extracts **`£51.77`**, zero bot-blocking. |
| **Books to Scrape — *Tipping the Velvet*** | `200` | Price comparison #2 | `~1.6s`, extracts **`£53.74`**, zero bot-blocking. |
| **Le Monde (EN)** (`lemonde.fr/en/`) | `200` | Cookie consent rejection | Renders **`Reject all cookies`** button matching sentinel. |
| **IKEA UK** (`ikea.com/gb/en/`) | `200` | Cookie consent rejection | Renders **`Reject all`** button matching sentinel. |

---

## 4. Repository Map

```text
webx/
├── webx/                     # Python agent, FastAPI dashboard, Playwright skills
│   ├── agent.py              # Bounded 5-phase runbook & lifecycle
│   ├── browser.py            # Chrome detection, route tracker blocking, screenshots
│   ├── skills.py             # Consent, extraction, form fill, receipt verification
│   ├── memory.py             # Cross-tab JSON facts & handoffs (memory.json)
│   ├── events.py             # Shared EventBus -> terminal, SSE, trace.jsonl, report.md
│   ├── dashboard.py          # FastAPI API, SSE stream, single-run lock
│   ├── dashboard/            # Mission Control web UI
│   ├── demo_server.py        # Local static server for demo/ (default port 4173)
│   ├── llm.py                # Optional OpenAI/Anthropic vision fallback
│   ├── voice.py              # Optional ElevenLabs + local audio
│   ├── cloud.py              # Best-effort AWS run-memory sync
│   └── report.py             # Generates report.md and run.json
├── demo/                     # Offline local storefront (/shop/) & form (/form/)
├── webx-extension/           # Manifest V3 Chrome extension (no build step)
│   ├── manifest.json         # Permissions, sidePanel, DNR rules, Ctrl+Shift+Y
│   ├── background.js         # Service worker, orchestration, comparePrices(), AWS sync
│   ├── content.js            # Consent sentinel, tiered price extraction, Google Forms fill
│   ├── rules/trackers.json   # Declarative tracker blocking rules
│   └── sidepanel/            # Side panel UI (HTML, CSS, JS)
├── infra/                    # Optional AWS SAM template & Lambda handler
├── scripts/                  # happy_path.py (standalone), generate_tts.py
├── tests/                    # 10 pytest tests (mission, dashboard API, e2e flow)
├── docs/                     # ARCHITECTURE.md, HACKATHON.md, assets/
├── PITCH.md                  # Merged via PR #1: pitch + extension ops guide
├── PRESENTATION_CONTEXT.md   # Deep presentation & evidence reference
└── CONTEXT.md                # This unified context file
```

---

## 5. Verification, Commands & Setup

### Verified Test & Syntax Results
- `python3 -m pytest -q`: **10 passed** (7 mission parsing, 2 dashboard API, 1 headless e2e storefront→form flow).
- **Live-site benchmark (`python3 scripts/benchmark.py`):** 19/20 sites loaded (1 disallowed by `robots.txt`), **7/8 (88%)** product price extraction (7/7 excluding `robots.txt`-disallowed), **5/5** control pages clean (`benchmarks/results.md`).
- **Rule sets (`THIRD_PARTY.md`):** 203 Consent-O-Matic CMP rules (MIT, `8ca8500d2643`) + 366 DuckDuckGo Tracker Radar MV3 rules (CC BY-NC-SA 4.0, `0114ce9bb23b`).
- **Extension JS syntax (`node --check`):** `background.js`, `content.js`, and `sidepanel.js` all passed (`JS syntax OK`).
- **MCP Server:** `python3 -m webx.mcp_server` exposes 6 stdio tools (`reject_consent`, `extract_price`, `blocked_trackers`, `handoff`, `verify_receipt`, `run_mission`).

### Quick Commands
```bash
# Check environment & browser detection
python3 -m webx doctor

# Start Mission Control + local demo servers (use --port 8010 if 8000 is busy)
./run_demo.sh --no-open --port 8010
# Dashboard: http://127.0.0.1:8010 | Shop: http://127.0.0.1:4173/shop/ | Form: http://127.0.0.1:4173/form/

# Run headless CLI demo
python3 -m webx demo --headless --slowmo 0 --pace 0 --no-narration

# Run test suite
python3 -m pytest -q
```

### Loading the Chrome Extension
1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select `/home/abhi/Projects/webx/webx-extension` (or click **Reload `↻`** if already loaded).
3. Pin **Webx** and press `Ctrl + Shift + Y` (`Cmd + Shift + Y` on Mac) to open the side panel.

---

## 6. Pitch & Judge Q&A Cheat Sheet

- **Hook:** *"Every AI agent demo shows a chatbot claiming it booked your flight. The hard part isn't the chat—it's the web itself: cookie banners built to trick you, trackers loading behind your back, and values stranded across tabs. Webx handles the hostile parts first and proves the result with a receipt."*
- **30-Second Pitch:** *"Webx is a local-first browser worker that rejects non-essential tracking, extracts structured prices, moves them across tabs through explicit agent memory instead of the clipboard, and proves form submission with a verified receipt. It runs offline with Python and Playwright—zero API keys needed—and ships as a Manifest V3 Chrome extension for live sites and Google Forms."*
- **Key Judge Answers:**
  - *"Is this AI or a script?"* → Bounded agent with mission parsing, tiered fallback skills, state verification, and optional vision fallback—LLM deliberately kept off the critical path for speed (`7.3s`) and determinism.
  - *"Why local demo pages?"* → Reproducible offline stage demo; the Chrome extension validates the same pattern on live sites (IKEA, Le Monde, Books to Scrape, Google Forms).
  - *"What about logins/payments/CAPTCHAs?"* → Explicitly out of scope; human approval gates, secret isolation, and domain policy packs are the roadmap built on top of this verification layer.
