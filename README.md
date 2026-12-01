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
- `webx/providers/__init__.py` — Local-first, cloud-ready provider abstraction package for Webx.
- `webx/__init__.py` — Webx — an AI browser agent that shields, navigates, and orchestrates.
- `webx/cli.py` — Webx command line: demo, mission control, doctor.
- `webx/demo_server.py` — Zero-dependency local server for the demo storefront and research form.

## Architecture & Trust Model

Repository layout:

- `.github/`
- `assets/`
- `demo/`
- `docs/`
- `infra/`
- `scripts/`
- `tests/`
- `webx/`

Key entrypoints:

- `webx/providers/__init__.py`: Local-first, cloud-ready provider abstraction package for Webx.
- `webx/__init__.py`: Webx — an AI browser agent that shields, navigates, and orchestrates.
- `webx/cli.py`: Webx command line: demo, mission control, doctor.
- `webx/demo_server.py`: Zero-dependency local server for the demo storefront and research form.
- `webx/mcp_server.py`: Zero-dependency MCP JSON-RPC 2.0 stdio server for Webx.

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
- `tests/test_bridge_and_explain.py`
- `tests/test_canvas_gen.py`
- `tests/test_circle_search.py`
- `tests/test_compare.py`
- `tests/test_cursor_explain_and_brief.py`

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
- `scripts/`
- `tests/`
- `webx/`

Key entrypoints:

- `webx/providers/__init__.py`: Local-first, cloud-ready provider abstraction package for Webx.
- `webx/__init__.py`: Webx — an AI browser agent that shields, navigates, and orchestrates.
- `webx/cli.py`: Webx command line: demo, mission control, doctor.
- `webx/demo_server.py`: Zero-dependency local server for the demo storefront and research form.
- `webx/mcp_server.py`: Zero-dependency MCP JSON-RPC 2.0 stdio server for Webx.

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
- `tests/test_bridge_and_explain.py`
- `tests/test_canvas_gen.py`
- `tests/test_circle_search.py`
- `tests/test_compare.py`
- `tests/test_cursor_explain_and_brief.py`

## Setup & Usage

```bash
webx --help
```

## Requirements

- Python 3.10+
- Google Chrome, Chromium, or Brave (auto-detected)
- Linux, macOS, or Windows

## Setup

```bash
cd webx
python3 -m pip install -r requirements-dev.txt
./run_demo.sh
```

`run_demo.sh` installs any missing Python packages, starts the local demo server, and
opens <http://127.0.0.1:8000>. Click **Run mission** in the dashboard.

If no system browser is available, install Playwright's Chromium once:

```bash
python3 -m playwright install chromium
```

You can also set `WEBX_CHROME_PATH` to a specific browser binary.

## Chrome extension

`webx-extension/` is a Manifest V3 side-panel agent with no build step. It defaults
to live pages and the provided Google Form; the deterministic local storefront
remains a fallback.

1. Open `chrome://extensions`, enable **Developer mode**, and choose **Load unpacked**.
2. Select the `webx-extension/` directory.
3. Open a live product page with a visible price and click the Webx toolbar icon.
4. Click **Capture the price**, then open the target Google Form. Switching to the
   form tab injects the stored value automatically.
5. For a full run, click **Run mission** or type
   `Get price and apply to target form`. Webx rejects consent, captures the price,
   fills and submits the form, and verifies Google's response page.

The target form URL is configurable in panel settings. Voice uses ElevenLabs when a
key is configured; browser speech and typed commands are the fallbacks. The optional
AWS run-memory endpoint is configured in the same panel, and a failed sync never
blocks a mission.

For the offline fallback, start `./run_demo.sh`, open
<http://127.0.0.1:4173/shop/>, and set the target form URL to
`http://127.0.0.1:4173/form/`. The mission then captures `$149.00` from the demo
storefront and verifies the local receipt.

See [`webx-extension/README.md`](webx-extension/README.md) for load steps,
commands, settings, permissions, and troubleshooting.

### Review and fill a general form

Form Autopilot uses the profile you save once in the Webx side panel. Open a form
in the active tab and choose **Find form on this page**. Review the suggested values,
then choose **Fill reviewed fields**. Webx waits for a separate submit approval and
records the site, fields, and result in **Forms filled** without saving entered
values. For the local demo, start `./run_demo.sh` and open
<http://127.0.0.1:4173/form/autopilot.html>.

<!-- WHACKIEST:PRESERVE:START -->
## Demo flow

1. Opens the local Nimbus Supply Co. storefront in tab 1.
2. Rejects all non-essential cookies and verifies the consent state.
3. Blocks tracker requests at the network layer.
4. Captures the first product's name and price ($149.00).
5. Opens the research form in tab 2 and moves the price through agent memory.
6. Fills the first field, submits the form, and verifies the receipt.

## Outputs

Each run replaces `artifacts/latest/` with:

| File | Contents |
| --- | --- |
| `report.md` | Outcome, trace table, and screenshot references |
| `run.json` | Mission, result, and structured events |
| `trace.jsonl` | Append-only event stream |
| `memory.json` | Cross-tab facts and handoff records |
| `01-*.png` … `06-*.png` | Six screenshots of the verified flow |

Artifacts are git-ignored. The dashboard serves them from `/artifacts/latest/`.

## How it works

Webx uses a bounded five-phase runbook: open, privacy, extract, handoff, and form.
Every phase performs a real browser action followed by a real verification. Events are
published to the terminal, the dashboard's SSE stream, `trace.jsonl`, and the final
report from a single event bus.

Each skill tries reliable selectors first and falls back only when necessary:

| Step | Fallback order |
| --- | --- |
| Consent | Demo attributes → common banner IDs → accessible role/text → DOM walker → optional vision |
| Price | Product data attributes → price selectors → JSON-LD → body text |
| Form | Labelled fields → first form input → submit button → `requestSubmit()` |
| Verification | Page state and visible receipt, not an assumed delay |

The vision fallback is optional and requires an OpenAI or Anthropic API key.

## Configuration

All integrations are optional and fail without affecting the core demo. Copy
`.env.example` to `.env` only if you need them.

| Variable | Purpose |
| --- | --- |
| `OPENAI_API_KEY` | OpenAI vision fallback for unfamiliar controls |
| `ANTHROPIC_API_KEY` | Anthropic vision fallback |
| `ELEVENLABS_API_KEY` | ElevenLabs narration |
| `WEBX_COMPLETION_AUDIO` | Path to a custom completion audio clip |
| `WEBX_CLOUD_URL` | AWS run-memory endpoint |
| `WEBX_CLOUD_TOKEN` | Optional bearer token for the AWS endpoint |
| `WEBX_CHROME_PATH` | Explicit Chrome/Chromium binary |

### Voice

The dashboard uses the browser's `SpeechSynthesis` API by default. For ElevenLabs
audio, generate the voice pack and run with `--audio`:

```bash
export ELEVENLABS_API_KEY=...
python3 scripts/generate_tts.py
python3 -m webx demo --audio
```

### AWS run memory

The optional SAM stack stores run summaries in DynamoDB:

```bash
cd infra
sam build
sam deploy --guided
```

Set `WEBX_CLOUD_URL` to the `RunsEndpoint` output. Deployment details, the API
contract, and cleanup steps are in [`infra/README.md`](infra/README.md).

## Commands

| Command | Purpose |
| --- | --- |
| `python3 -m webx serve` | Start Mission Control and the demo server |
| `python3 -m webx demo` | Run the headed agent in the terminal |
| `python3 -m webx demo --headless --pace 0` | Run without pacing |
| `python3 -m webx doctor` | Check dependencies, browser, and optional keys |
| `python3 -m webx tts --dry-run` | Preview the ElevenLabs lines |
| `python3 scripts/happy_path.py` | Run the standalone end-to-end flow |
| `make test` | Run the test suite |

Demo flags: `--task`, `--base-url`, `--port`, `--slowmo`, `--pace`, `--hold`,
`--audio`, `--no-narration`.

## Tests

```bash
python3 -m pytest -q
```

The suite covers mission parsing, a headless end-to-end run with artifact and memory
assertions, and the dashboard API. Browser tests skip if Chrome or Chromium is not
available.

## Project structure

```
webx/
  agent.py          Runbook and mission lifecycle
  browser.py        Playwright session, tracker blocking, screenshots
  skills.py         Consent, extraction, form fill, verification
  memory.py         Cross-tab facts and handoffs
  events.py         Event bus for terminal, SSE, and trace
  dashboard.py      FastAPI API, SSE stream, run runner
  dashboard/        Mission Control UI
  demo_server.py    Local static server
  voice.py          ElevenLabs and local audio
  llm.py            Optional vision fallback
  report.py         report.md and run.json
demo/
  shop/             Demo storefront
  form/             Demo research form
webx-extension/     Manifest V3 Chrome extension (side panel, no build step)
scripts/
  happy_path.py     Standalone single-file demo
  generate_tts.py   ElevenLabs voice pack
tests/
docs/
infra/              SAM, Lambda, and DynamoDB run memory
```

## Scope

The included flow is a guarded runbook tuned to the local storefront and form. It does
not attempt arbitrary purchases, authentication, or CAPTCHA solving. The optional
vision model can click unfamiliar controls, but it is not part of the critical path.

## Switch to ElevenLabs / AWS

Webx is **local-only by default** (`providers.yaml` sets `policy.local_only: true`, `policy.allow_cloud: false`). No page content, audio, or run records leave your machine unless you opt in.

### 1. Switch TTS to ElevenLabs
- In `providers.yaml`:
  - Set `policy.local_only: false` and `policy.allow_cloud: true` (or export `WEBX_ALLOW_CLOUD=true`).
  - Under `tts.chain`, set `elevenlabs.enabled: true`.
- Set `ELEVENLABS_API_KEY` in `.env` (or paste it in the extension's **Settings → Voice**).
- **What leaves the machine:** Only the short spoken-receipt or summary text string sent to `https://api.elevenlabs.io/v1/text-to-speech/...`.

### 2. Switch Store / LLM to AWS (SAM + Bedrock)
- In `providers.yaml`:
  - Set `policy.local_only: false` and `policy.allow_cloud: true`.
  - Under `store.chain`, set `aws_sam.enabled: true` and set `WEBX_CLOUD_URL` in `.env` (or extension **Settings → Run memory**).
  - Under `llm.chain` (optional), set `bedrock.enabled: true` and configure `AWS_PROFILE` / IAM credentials (no keys in the repo).
- **What leaves the machine:**
  - `aws_sam`: Compact run summary JSON (`runId`, `task`, `price`, `product`, `trackersBlocked`, `tabs`, `status`) via `POST /runs`.
  - `bedrock`: Compact interactive element snapshots (`ref`, `role`, `name`) **only** when rule tiers fail, and **never** when `sensitive=True` unless `user_approved_cloud=True` for that run.

## MCP server

Webx exposes its privacy-first browser skills over stdio using the official Python MCP SDK (`webx/mcp_server.py`):

- `reject_consent(url)`
- `extract_price(url)`
- `blocked_trackers(url)`
- `handoff(key, value, source, target)`
- `verify_receipt(run_id)`
- `run_mission(mission)`

Register in an MCP client (`claude_desktop_config.json` or Antigravity MCP config):

```json
{
  "mcpServers": {
    "webx": {
      "command": "python3",
      "args": ["-m", "webx.mcp_server"],
      "cwd": "/home/abhi/Projects/webx"
    }
  }
}
```

Example tool call: `extract_price(url="https://www.ikea.com/us/en/p/fado-table-lamp-white-70096377/")` returns structured JSON with product name, `$29.99`, `json-ld` method, consent outcome, blocked tracker owners, and screenshot path.

### Extension permissions & overlay DOM footprint

- **Permissions:** The Chrome extension adds `declarativeNetRequestFeedback` (alongside `declarativeNetRequest`, `sidePanel`, `storage`, `tabs`, `scripting`, `activeTab`, `<all_urls>`) solely to read per-tab matched DNR tracker rules and attribute them to owners in the side panel (fails soft outside unpacked/feedback mode).
- **On-screen overlay DOM footprint:** `overlay.js` appends **one** closed Shadow DOM host element with a per-session random attribute (`data-wxh-<random>`) in the top layer (`popover="manual"` with fixed fallback) and modifies **zero** host page DOM nodes or attributes. Pressing `Esc` removes the host element completely; the `toggle-overlay` command (`Alt+Shift+W` default, user-rebindable at `chrome://extensions/shortcuts` or `brave://extensions/shortcuts`) hides/shows the overlay without conflicting with Chrome/Brave `Ctrl+W`/`Ctrl+Shift+W`/`Ctrl+Shift+Y`.

## Docs

- [Architecture](docs/ARCHITECTURE.md)
- [Demo script](docs/DEMO_SCRIPT.md)
- [Third-party licenses](THIRD_PARTY.md)
- [Benchmark results](benchmarks/results.md)
- [Hackathon runbook](docs/HACKATHON.md)
- [AWS run memory](infra/README.md)

## License

MIT. See [LICENSE](LICENSE).
<!-- WHACKIEST:PRESERVE:END -->
