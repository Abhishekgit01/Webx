# Webx Open-Source Tooling Research

**Date:** 2026-11-29  
**Question:** Which open-source tools can make Webx actually work on real sites and be useful, without giving up its local-first, verification-first position?  
**Method:** Repo review, benchmark review, GitHub metadata and license verification (November 2026). Star counts are approximate and move daily.

---

## 0. Executive summary

Webx does not need another browser-agent framework. It already has the hard parts that most demos skip: deterministic skills, a verification/receipt layer, a local-first provider router, a 30-site extraction benchmark, and a working MV3 extension. The gaps are narrower and more fixable:

1. **Consent is the weakest link.** The 20-site benchmark detected **0 consent banners on 7 consent-group sites**, so the custom ladder is effectively unvalidated against real CMPs. Adopt **DuckDuckGo Autoconsent** (MPL-2.0, ~1,000 site rules + 149 generated, works in Playwright and extensions) and keep Consent-O-Matic (MIT) as fallback.
2. **Perception exists but is not wired in.** `perception.py` already produces `{ref, role, name, state}` snapshots, but `agent.py` still drives raw selectors. Standardize on the **Playwright accessibility-tree + ref contract** (the same idea as Playwright MCP), and make vision a fallback, not the main loop.
3. **The runbook is fixed.** `agent.py` always goes storefront → consent → price → form. Add a **typed skill planner** (PydanticAI, MIT) that chooses among verified skills, not raw clicks. Keep deterministic verification after every step.
4. **There is no site memory.** Wire `healing.py` into a small **SQLite + sqlite-vec** site-recipe store so repeat runs get faster and cheaper. Use `rapidfuzz` + `sentence-transformers` + `GLiNER` for product identity.
5. **“Useful” is not measured.** Add **BrowserGym/AgentLab + WebArena-Verified + WebShop + a custom 50-task shopping suite**, and trace every run with **Langfuse** (MIT core) + OpenLLMetry. Without this, every reliability claim is anecdotal.
6. **The extension should stay a UI/executor, not become a model host.** Port patterns from **Nanobrowser** (Apache-2.0) — side panel, tab groups, model settings, Ask/Auto modes — and call a local Python agent/Ollama service for heavy planning. Ship the existing MCP server as a distribution channel.

**The one-line strategy:** adopt proven primitives for consent, perception, planning, eval, and observability; keep Webx’s receipt/verification layer as the differentiator. Do not try to out-generalize browser-use.

---

## 1. Where Webx stands today

### What is already strong

- **Deterministic demo path** with real verification, six screenshots, `trace.jsonl`, `report.md`, and `run.json`.
- **Extraction ladder** that already handles data attributes, JSON-LD, microdata, meta tags, selectors, and text fallback.
- **Local-first provider router** (`providers.yaml`) with Ollama, Kokoro/Piper, faster-whisper, and cloud adapters behind an explicit opt-in policy.
- **MV3 extension** with side panel, DNR tracker rules, consent heuristics, Google Forms injection, and voice fallback.
- **MCP server** exposing `reject_consent`, `extract_price`, `blocked_trackers`, `handoff`, `verify_receipt`, and `run_mission`.
- **Recent scaffolding** for perception (`perception.py`), self-healing (`healing.py`), comparison (`compare.py`), and Bayesian scoring (`scoring.py`).

### Evidence of the gaps

| Gap | Evidence | Consequence |
| --- | --- | --- |
| Consent untested on live CMPs | `benchmarks/results.md`: 0/7 consent-group sites detected a banner; 6 “no banner”, 1 robots-blocked | The privacy story is the pitch, but it is not proven on real consent walls |
| Extraction still has holes | `benchmarks/coverage_results.md`: 11/30 unreadable, 5 estimated with router-on | “Works on any store” is not yet true |
| LLM fallback can hurt | Router-on moved structured 11 → 9 while estimated 0 → 5 | Use the LLM only when structured extraction fails, not as a replacement |
| Fixed runbook | `agent.py` hard-codes storefront → form; `perception.py`, `healing.py`, `compare.py`, `scoring.py` are not imported by `agent.py` | New capabilities do not affect the actual mission |
| Extension is form-specific | Google Forms selectors and default form URL in `background.js` / `content.js` | “Any form” is a demo claim, not a general capability |
| Comparison eval is not comparison | `benchmarks/human_sanity_10.md` pairs a lamp, a book, and a Pokémon plush | It validates extraction, not same-product comparison |
| No standard eval or tracing | Custom 20/30-site scripts only; no per-step traces beyond JSONL | Hard to debug real-site failures or prove improvement |

### The moat to protect

Webx should not compete with browser-use on open-ended autonomy. Its defensible position is:

> **A privacy-first browser worker that proves what it did.** Consent handled correctly, trackers blocked, values moved with provenance, and submissions verified with a receipt.

Every tool choice below should strengthen that position, not dilute it.

---

## 2. Recommended stack at a glance

| Layer | Adopt | License | Why it fits Webx |
| --- | --- | --- | --- |
| Consent | **DuckDuckGo Autoconsent** + Consent-O-Matic fallback | MPL-2.0 + MIT | ~1,000 site rules, Playwright + extension support, real-world CMP coverage |
| Perception | **Playwright `aria_snapshot()` + refs** (Playwright MCP contract) | Apache-2.0 | Token-efficient, deterministic, no vision cost; already half-built in `perception.py` |
| Planning | **PydanticAI** typed skill planner | MIT | Structured outputs, model-agnostic, local Ollama support; browser-use 1.0 is built on it |
| Action | **Playwright**; Stagehand optional for self-healing | Apache-2.0 / MIT | Keep the existing executor; add self-healing only where selectors break |
| Memory | **SQLite + sqlite-vec** | Apache-2.0 / MIT | Site recipes, selector fingerprints, product embeddings; zero infrastructure |
| Product matching | **RapidFuzz + sentence-transformers + GLiNER** | MIT / Apache-2.0 | Same-product checks, title similarity, brand/model/SKU extraction |
| Extraction | **extruct + trafilatura + selectolax + price-parser** | BSD / Apache-2.0 / MIT / BSD | Structured data, main content, fast DOM, price normalization |
| Eval | **BrowserGym + AgentLab + WebArena-Verified + WebShop + ClawBench** | Apache-2.0 / MIT | Standard tasks + shopping tasks + daily tasks; reproducible metrics |
| Observability | **Langfuse** (MIT core) + **OpenLLMetry** | MIT / Apache-2.0 | Per-step traces, screenshots, costs, verifier outcomes |
| Security | **Presidio + LLM Guard + Guardrails AI** | MIT / MIT / Apache-2.0 | PII redaction, prompt-injection checks, output validation |
| Monitoring | **changedetection.io + Apprise** | Apache-2.0 / BSD-2-Clause | Price/restock monitoring and notifications; turns one-shot runs into a product |
| Voice | **Kokoro + Piper + faster-whisper** | Apache-2.0 / MIT / MIT | Fully local voice; already referenced in `providers.yaml` |
| Extension | **Nanobrowser patterns**; WXT optional | Apache-2.0 / MIT | Side-panel agent UX, tab groups, local-model settings; avoid reinventing |
| Distribution | **Existing MCP server** + Playwright/Chrome DevTools MCP | Apache-2.0 | Let Claude/Cursor/other agents use Webx’s privacy skills |

---

## 3. Deep dives

### 3.1 Consent: Autoconsent is the single biggest reliability win

**Tool:** [`duckduckgo/autoconsent`](https://github.com/duckduckgo/autoconsent) — MPL-2.0, ~138 stars, actively maintained (Nov 2026).

**Why it matters:**

- It is a library of rules for common consent popups, designed for **Chrome extensions and Playwright-orchestrated headless browsers**.
- The repo contains **~1,000 site-specific rule files** under `rules/autoconsent` plus **149 generated rules** under `rules/generated`.
- DuckDuckGo’s own browser apps use it, so it is battle-tested against real CMPs.
- It exposes heuristic popup/button classification separately, so it can also post-process crawl data.

**Current Webx coverage:** Consent-O-Matic rules (MIT, 203 rules) plus a custom fuzzy text pass. That is a good fallback, but it is not enough: the live benchmark detected no banner on 7 consent-group sites.

**Integration plan:**

1. **Python/Playwright:** inject `dist/autoconsent.playwright.js` before navigation, run the opt-out action, then verify the banner is hidden. Keep Consent-O-Matic as Tier 2.
2. **Extension:** add Autoconsent as a content-script module with a background message bridge; keep the existing fuzzy pass as Tier 3.
3. **Verification:** do not treat “click returned” as success. Check banner visibility, consent state, and `window.__webxConsent`-style signals. Record the method.
4. **Benchmark:** re-run the 20-site suite and report consent success separately from extraction success.

**License note:** MPL-2.0 is file-level copyleft. It is compatible with an MIT project if the MPL files stay separate and their notices are preserved. Include it in `THIRD_PARTY.md`.

**Expected impact:** the largest single jump in real-site reliability, and a much stronger privacy demo.

---

### 3.2 Perception and action: standardize on the accessibility tree

**Tools:**

- [`microsoft/playwright-mcp`](https://github.com/microsoft/playwright-mcp) — Apache-2.0, ~40k stars. Uses Playwright accessibility snapshots, not screenshots, and exposes `browser_snapshot`, `browser_click`, `browser_network_requests`, etc.
- [`vercel-labs/agent-browser`](https://github.com/vercel-labs/agent-browser) — Apache-2.0, ~55k stars. A compact CLI with `snapshot -i` returning refs like `@e1`, then `click @e1`.
- Webx’s own `perception.py`, which already returns `{ref, role, name, state}` and tags elements with `data-webx-ref`.

**Recommendation:** do not adopt a whole framework just for perception. Adopt the **contract**:

```
snapshot(page) -> [{ref, role, name, state}]
click(ref), type(ref, text), select(ref, value), scroll(direction), extract(schema)
```

Then make `agent.py` use it. This is the same direction as Playwright MCP and browser-use 1.0, and it keeps Webx’s existing `data-webx-ref` tagging.

**Why accessibility first:**

- Cheaper and faster than screenshots.
- Deterministic enough to verify.
- Works with small local text models.
- Avoids sending page pixels to a cloud model.

**Vision fallback:** use **Qwen3-VL** (Apache-2.0; 2B/4B/8B/32B/72B/235B-A22B) via Ollama or vLLM only when the accessibility tree fails. For a 6–8 GB RTX 3050, a quantized 2B/4B model is the realistic choice. **OmniParser** (model weights MIT; repo CC-BY-4.0 — verify the split) is an alternative for canvas/closed-shadow-DOM UIs, but it adds latency and another model.

**What to avoid:** making screenshot-coordinate clicking the default. It is slower, costlier, and harder to verify. Keep it as the last rung.

---

### 3.3 Planning: typed skills, not open-ended clicking

**Options:**

| Tool | License | Fit for Webx | Notes |
| --- | --- | --- | --- |
| [PydanticAI](https://github.com/pydantic/pydantic-ai) | MIT | **Best fit** | Typed agents, structured outputs, model-agnostic, Ollama/OpenAI-compatible; browser-use 1.0 is built on it |
| [browser-use](https://github.com/browser-use/browser-use) | MIT | Optional “explore” mode | 122k stars; v1.0 writes Python in a persistent REPL against CDP; supports any OpenAI-compatible server and local Chromium; default is cloud, so configure local mode and disable telemetry |
| [Stagehand](https://github.com/browserbase/stagehand) | MIT | Form-filling/self-healing | `observe()` returns real selectors; `act()` self-heals; `extract()` is schema-validated; Python SDK exists; the `browse` CLI can do deterministic snapshot/click without an LLM |
| [LangGraph](https://github.com/langchain-ai/langgraph) | MIT | Durable multi-step workflows | 45k stars; checkpoints, human-in-the-loop; heavier than needed for a single mission |
| [smolagents](https://github.com/huggingface/smolagents) | Apache-2.0 | Lightweight code agents | Good with local models; less typed than PydanticAI |

**Recommendation:** build a **typed skill planner** on PydanticAI, not a raw click planner. The planner chooses from Webx’s verified skills:

```python
class PlanStep(BaseModel):
    skill: Literal[
        "reject_consent", "extract_product", "compare_prices",
        "fill_form", "verify_receipt", "ask_user"
    ]
    args: dict[str, Any]
    verify: str
    risk: Literal["safe", "confirm", "blocked"]
```

Rules:

- **Max steps and budget** per mission (e.g., 12 steps, 60 seconds of model time).
- **Verify after every action**; a step that cannot be verified is a failure, not a success.
- **Approval gates** for `submit`, `pay`, `delete`, and anything that leaves the machine.
- **Never let page content override the system prompt.** Treat page text as untrusted input.
- **Local model:** use a 4B–8B quantized model for skill selection (Qwen3.8 4B/8B or the already-tested Gemma 3 4B). A 27B model is only realistic on a larger GPU. The repo’s current `qwen2.5:1.5b` is too small for planning; it is fine for tiny classification only.
- **Use browser-use only as an optional “explore unfamiliar site” mode**, not the critical path. It is excellent at open-ended tasks, but Webx’s value is verified, bounded work.

**Why not just adopt browser-use wholesale?** Because it would replace Webx’s differentiator with a generic agent loop. Borrow the action schema and local-model plumbing; keep the receipt/verification layer.

---

### 3.4 Site memory and self-healing: make repeat runs cheap

**Current state:** `healing.py` can fingerprint an element and relocate it by role/name/text/attributes/neighbors, but it is not used by `agent.py`. `compare.py` and `scoring.py` are also unwired.

**Recommended design:**

- **SQLite** table `site_recipes`:
  - `host`, `url_pattern`, `skill`, `selector_or_fingerprint`, `success_count`, `last_verified`, `notes`
- **sqlite-vec** for embeddings of page titles/product names and recipe descriptions.
- On a new page: retrieve top-k recipes, try them, fall back to the planner.
- On success: update the recipe’s success count and fingerprint.
- On failure: record the failure and the page state; do not silently overwrite a working recipe.

**Product matching:**

- `rapidfuzz` (MIT) for title/brand fuzzy matching.
- `sentence-transformers` (Apache-2.0) for semantic similarity; small local embedding models are enough.
- `GLiNER` (Apache-2.0) for zero-shot extraction of brand, model, SKU, and attributes.
- Keep `compare.py`’s rule: never declare “best” unless the rows are the same product, in stock, and structured-data backed.

**Fix the comparison benchmark:** the current 10-pair sanity sheet compares different products (lamp vs book vs Pokémon). That validates extraction, not comparison. Build groups of the **same product across retailers** using GTIN/MPN/SKU, and measure whether Webx correctly says “same product” or “not comparable.”

---

### 3.5 Evaluation: make “useful” measurable

**Recommended benchmarks:**

| Benchmark | License | What it measures | Use |
| --- | --- | --- | --- |
| [BrowserGym](https://github.com/ServiceNow/BrowserGym) + [AgentLab](https://github.com/ServiceNow/AgentLab) | Apache-2.0 | Standard web tasks, reproducible experiments | Core eval harness |
| [WebArena-Verified](https://github.com/ServiceNow/webarena-verified) | Apache-2.0 | Verified subset of WebArena | Smaller, faster CI suite |
| [WebArena](https://github.com/web-arena-x/webarena) | Apache-2.0 | Realistic self-hosted web environment | Full eval when needed |
| [WebShop](https://github.com/princeton-nlp/WebShop) | MIT | Shopping/search/choice tasks | Shopping-specific eval |
| [ClawBench](https://github.com/TIGER-AI-Lab/ClawBench) | Apache-2.0 | Daily browser tasks | Breadth check |
| [Mind2Web](https://github.com/OSU-NLP-Group/Mind2Web) | MIT | Offline grounding/navigation | Perception/action eval |
| [WebBench](https://github.com/Halluminate/WebBench) | MIT | ~2.5k read/action tasks | Optional breadth |
| Custom 50-task shopping suite | Webx | Extract → compare → fill → verify | The metric that matters most |

**Custom suite design:**

- 50 tasks across 10–15 real product pages and 5 forms.
- Each task has a deterministic checker: expected price/currency, expected product identity, consent state, form receipt.
- Run headless in CI nightly; run headed before a demo.
- Cap cost/time per task; record steps and human interventions.

**Metrics to report:**

- Task success rate.
- Verification rate (did the agent prove the action?).
- Consent success rate on pages with a banner.
- Extraction accuracy (price, currency, product name).
- Form-fill accuracy and submission verification.
- Median steps, latency, and model cost.
- Human interventions per 10 tasks.

**Important:** keep the existing 20/30-site extraction benchmarks. They are good regression tests. Add the standard benchmarks for credibility, not to replace them.

---

### 3.6 Observability: trace every step, not just the final result

**Tools:**

- [Langfuse](https://github.com/langfuse/langfuse) — MIT Expat for the core; `ee/` directories are commercial. ~38k stars. Traces, evals, prompt management, self-hostable.
- [OpenLLMetry](https://github.com/traceloop/openllmetry) — Apache-2.0. OpenTelemetry instrumentation for LLM calls.
- [OpenTelemetry](https://opentelemetry.io/) — Apache-2.0. The underlying standard.
- [Phoenix](https://github.com/Arize-ai/phoenix) — Elastic-2.0; good, but not OSI-approved. Use only if the license is acceptable.

**Trace schema:** for each step, record:

```json
{
  "run_id": "...",
  "step": 3,
  "skill": "extract_product",
  "url": "...",
  "dom_hash": "...",
  "screenshot": "latest/03-price.png",
  "action": {"type": "extract", "ref": "e12"},
  "verifier": {"ok": true, "method": "json-ld", "price": "$29.99"},
  "model": {"provider": "ollama", "name": "qwen3.8:8b", "latency_ms": 840},
  "network": {"blocked": 3, "tracker_owners": ["..." ]}
}
```

This is what lets you debug a real-site failure without reproducing it by hand. It also produces the evidence that judges/users actually trust.

---

### 3.7 Extension strategy: UI/executor now, cross-browser later

**Closest open-source reference:** [Nanobrowser](https://github.com/nanobrowser/nanobrowser) — Apache-2.0, ~14k stars, Chrome/Edge side-panel agent.

What to borrow:

- Side-panel chat + task runbook.
- Multiple tasks in tab groups.
- Ask/Auto permission modes.
- Per-task model selection, including local Ollama/LM Studio/OpenAI-compatible endpoints.
- Long-task summarization and memory.
- File/image attachments and result export.

What not to do:

- **Do not run a large model in the MV3 service worker.** Use Ollama or a local FastAPI agent service.
- **Do not hard-code a single Google Form.** Generalize to label/name/placeholder/ARIA matching, input types, iframes, and shadow DOM.
- **Do not fork Nanobrowser wholesale.** Apache-2.0 is compatible with MIT, but keep attribution and avoid inheriting unrelated complexity.

**Build tooling:** keep the zero-build vanilla extension for the demo if that is a feature. If the extension grows, migrate to [WXT](https://github.com/wxt-dev/wxt) (MIT, ~11k stars) for cross-browser builds, HMR, and manifest generation. Add [webextension-polyfill](https://github.com/mozilla/webextension-polyfill) (MPL-2.0) only if Firefox support matters.

**Architecture options:**

- **Option A (fastest):** extension = UI + DOM executor; local Python service = planner + Playwright + skills. Communicate over `localhost` WebSocket or native messaging. This reuses the existing agent and keeps the extension small.
- **Option B (self-contained):** port the planner into the extension and call Ollama directly. Simpler install, but duplicates logic and hits service-worker limits.
- **Recommendation:** Option A for the full agent; keep simple one-shot actions (capture price, reject consent) in the extension so it works without the server.

**MCP distribution:** the existing `webx/mcp_server.py` is a low-effort, high-leverage channel. Add `compare_prices`, `fill_form`, and `blocked_trackers` tools, and document one-line registration for Claude Desktop/Cursor. Other agents get Webx’s privacy layer without installing the extension.

---

### 3.8 Shopping intelligence: turn one-shot runs into an ongoing product

**Tools:**

- [changedetection.io](https://github.com/dgtlmoon/changedetection.io) — Apache-2.0, ~36k stars. Website change detection with price/restock monitoring, browser steps, visual selectors, notifications, Docker. Excellent fit for “watch this product.”
- [Apprise](https://github.com/caronc/apprise) — BSD-2-Clause. One API for 100+ notification services (email, Discord, Slack, Telegram, webhooks).
- [DuckDB](https://github.com/duckdb/duckdb) — MIT, ~43k stars. Embedded analytics for price history; no server.
- [SearXNG](https://github.com/searxng/searxng) — AGPL-3.0, ~40k stars. Metasearch for product discovery. Run it as a separate service; do not embed it in an MIT codebase without understanding the AGPL network clause.
- Existing extraction stack: `extruct` (BSD), `trafilatura` (Apache-2.0), `selectolax` (MIT), `price-parser` (BSD-3-Clause).

**Product idea:** Webx captures and verifies a price; changedetection.io watches the page and fires a webhook when the price drops or stock returns; Apprise notifies the user; DuckDB stores the history. That is a useful, recurring product rather than a one-time demo.

**Caution:** respect `robots.txt`, terms of service, and rate limits. Do not turn monitoring into abusive scraping.

---

### 3.9 Security and privacy: page content is untrusted input

**Tools:**

- [Presidio](https://github.com/microsoft/presidio) — MIT, ~12k stars. Detect/redact PII before sending anything to a cloud model.
- [LLM Guard](https://github.com/protectai/llm-guard) — MIT. Prompt-injection, PII, and toxicity scanners.
- [Guardrails AI](https://github.com/guardrails-ai/guardrails) — Apache-2.0. Output validation and structured constraints.
- [E2B](https://github.com/e2b-dev/E2B) — Apache-2.0. Sandboxed execution for untrusted code/agents.
- [Steel Browser](https://github.com/steel-dev/steel-browser) — Apache-2.0, ~8k stars. Self-hosted browser sessions with Docker, cookies, debugging UI. Good for isolated/remote runs.

**Rules:**

- Never let page text override the system prompt or approval policy.
- Redact PII before any cloud call; keep `providers.yaml`’s `local_only` default.
- Require explicit approval for submit/pay/delete and for sending page content to a cloud model.
- Use a domain allowlist and a separate browser profile for agent work.
- Log what left the machine, not just what the agent did.

**Tracker-blocking licenses:**

- DuckDuckGo Tracker Radar is **CC BY-NC-SA 4.0** — noncommercial. Webx already flags this in `THIRD_PARTY.md`. For a commercial product, replace it or isolate it as optional user-installed data.
- uBlock Origin and Ghostery are **GPL-3.0** — do not copy their code into an MIT extension. Use the **MPL-2.0** [`@cliqz/adblocker`](https://github.com/cliqz-oss/adblocker) engine if you need a programmatic filter engine, and review the licenses of any filter lists you ship.
- Consent-O-Matic is MIT; Autoconsent is MPL-2.0. Both are compatible with an open-source project if notices are kept.

---

## 4. What not to use (and why)

| Tool | License / status | Why not as a core dependency |
| --- | --- | --- |
| [Skyvern](https://github.com/Skyvern-AI/skyvern) | AGPL-3.0 | Strong vision/workflow automation, but AGPL’s network clause is a problem for proprietary distribution; anti-bot measures are excluded from the open-source repo. Use as a separate service only if you accept AGPL. |
| [UI-TARS](https://github.com/bytedance/UI-TARS) / [UI-TARS-desktop](https://github.com/bytedance/UI-TARS-desktop) | Apache-2.0, **archived** | Was influential, but archived as of 2026. Do not build a new dependency on it. |
| [Magnitude](https://github.com/magnitudedev/browser-agent) | Apache-2.0, less active | Vision-first, but requires a large visually grounded model (Claude Sonnet 4 or Qwen2.5-VL 72B). Not local-first on a 3050. |
| [Lightpanda](https://github.com/lightpanda-io/browser) | AGPL-3.0 | 9x faster/16x lighter than Chromium for crawling, but not a full-fidelity interactive browser. Great for extraction at scale, not for the agent’s main loop. |
| DuckDuckGo Tracker Radar | CC BY-NC-SA 4.0 | Noncommercial + share-alike. Fine for a noncommercial demo; a licensing problem for a commercial product. |
| uBlock Origin / Ghostery | GPL-3.0 | Do not copy into an MIT extension. Use MPL-2.0 `@cliqz/adblocker` or your own rules. |
| [Camoufox](https://github.com/daijro/camoufox) / stealth tooling | MPL-2.0 | Anti-detect browsing is a ToS/ethical risk and a maintenance treadmill. Not a core strategy. |
| [Phoenix](https://github.com/Arize-ai/phoenix) | Elastic-2.0 | Good product, but not OSI-approved. Prefer Langfuse/OpenLLMetry if license cleanliness matters. |
| Langfuse `ee/` features | Commercial | The core is MIT, but the enterprise directories are not. Check before shipping those features. |
| browser-use cloud defaults | Commercial service | The library is MIT, but the default model/browser is cloud. Configure local Chromium/OpenAI-compatible endpoints and disable telemetry. |
| SearXNG embedded | AGPL-3.0 | Great metasearch, but the AGPL network clause matters if you expose it. Run it as a separate service. |

---

## 5. Build vs adopt

| Capability | Build or adopt? | Recommendation |
| --- | --- | --- |
| Consent | Adopt | Autoconsent + Consent-O-Matic fallback; stop growing custom CMP rules |
| Perception | Adopt contract, keep tagging | Playwright aria snapshot + refs; keep `data-webx-ref` |
| Planner | Build on PydanticAI | Typed skill planner; browser-use only for optional exploration |
| Action executor | Keep | Playwright already works; add Stagehand-style self-healing selectively |
| Site memory | Build | SQLite + sqlite-vec; this is a real differentiator |
| Product matching | Adopt libraries | RapidFuzz + sentence-transformers + GLiNER |
| Extraction | Keep/adopt | Existing stack is good; add `extruct` for JSON-LD/microdata/RDFa |
| Eval | Adopt + custom | BrowserGym/AgentLab/WebShop + 50-task shopping suite |
| Observability | Adopt | Langfuse + OpenLLMetry; do not build a tracing UI |
| Security | Adopt | Presidio + LLM Guard + Guardrails; build only the approval policy |
| Monitoring/alerts | Adopt | changedetection.io + Apprise |
| Extension UX | Adopt patterns | Nanobrowser as reference; WXT only if build complexity grows |
| MCP | Keep/extend | Existing server is a distribution advantage |

---

## 6. Six-week plan

### Week 1 — Baseline and consent

- Add Autoconsent to Python and the extension; keep Consent-O-Matic as fallback.
- Re-run the 20-site benchmark; report consent success separately.
- Freeze a 50-task shopping suite with deterministic checkers.
- **Exit:** consent success measured; baseline metrics recorded.

### Week 2 — Perception and action contract

- Wire `perception.py` into `agent.py`; make `click/type/extract` use refs.
- Add a typed action schema and bounded step budget.
- Add a DOM hash + screenshot to every step.
- **Exit:** the demo still passes; every action is traceable by ref.

### Week 3 — Typed planner

- Add `webx/planner.py` on PydanticAI with the skill registry.
- Use Ollama + a 4B–8B model; keep the deterministic runbook as fallback.
- Add approval gates for submit/pay.
- **Exit:** planner handles at least 10 scripted missions; fallback still works.

### Week 4 — Site memory and matching

- Add `site_recipes` SQLite table + sqlite-vec retrieval.
- Wire `healing.py`; add RapidFuzz/sentence-transformers/GLiNER for product identity.
- Fix the comparison eval to use same-product groups.
- **Exit:** repeat runs use stored recipes; comparison accuracy measured.

### Week 5 — Extension and MCP

- Port Nanobrowser-style Ask/Auto modes and tab groups.
- Add a local agent service bridge; keep one-shot actions serverless.
- Add `compare_prices`, `fill_form`, `blocked_trackers` MCP tools.
- **Exit:** extension runs a full mission against a local agent; MCP tools work in Claude/Cursor.

### Week 6 — Observability, monitoring, and proof

- Add Langfuse/OpenLLMetry traces.
- Add changedetection.io + Apprise for price alerts.
- Publish a benchmark report: success, verification, consent, extraction, latency, cost.
- **Exit:** a credible “it works on real sites” story with numbers.

---

## 7. Risks and open questions

1. **License review.** MPL/AGPL/GPL/NC all appear in this space. Keep a `THIRD_PARTY.md` entry for every new dependency and decide early whether Webx is MIT-only, dual-licensed, or open-core.
2. **Prompt injection.** Page content can contain instructions. The planner must treat it as data, not policy. Add LLM Guard/Presidio and an approval gate before any external side effect.
3. **Anti-bot and ToS.** Do not make stealth/anti-bot a core feature. Respect robots.txt and rate limits; report blocked sites honestly.
4. **Local model quality.** 4B–8B models are good at skill selection, not open-ended reasoning. Keep deterministic verification and fallbacks; do not let the model be the only source of truth.
5. **Maintenance.** Selectors break. Site memory + self-healing + nightly eval are the mitigation, not a one-time fix.
6. **Scope creep.** The temptation is to become a general browser agent. Webx’s advantage is privacy + verification. Stay focused on shopping, forms, and consent.

---

## 8. Sources

**Agent / browser**

- https://github.com/browser-use/browser-use (MIT)
- https://github.com/browserbase/stagehand (MIT)
- https://github.com/Skyvern-AI/skyvern (AGPL-3.0)
- https://github.com/nanobrowser/nanobrowser (Apache-2.0)
- https://github.com/web-infra-dev/midscene (MIT)
- https://github.com/microsoft/playwright-mcp (Apache-2.0)
- https://github.com/ChromeDevTools/chrome-devtools-mcp (Apache-2.0)
- https://github.com/steel-dev/steel-browser (Apache-2.0)
- https://github.com/lightpanda-io/browser (AGPL-3.0)
- https://github.com/vercel-labs/agent-browser (Apache-2.0)
- https://github.com/simular-ai/Agent-S (Apache-2.0)
- https://github.com/magnitudedev/browser-agent (Apache-2.0)

**Consent / privacy**

- https://github.com/duckduckgo/autoconsent (MPL-2.0)
- https://github.com/cavi-au/Consent-O-Matic (MIT)
- https://github.com/duckduckgo/tracker-radar (CC BY-NC-SA 4.0)
- https://github.com/gorhill/uBlock (GPL-3.0)
- https://github.com/ghostery/ghostery-extension (GPL-3.0)
- https://github.com/cliqz-oss/adblocker (MPL-2.0)
- https://github.com/microsoft/presidio (MIT)
- https://github.com/protectai/llm-guard (MIT)
- https://github.com/guardrails-ai/guardrails (Apache-2.0)

**Models / local runtime**

- https://github.com/QwenLM/Qwen3-VL (Apache-2.0)
- https://github.com/microsoft/OmniParser (weights MIT; repo CC-BY-4.0 — verify)
- https://github.com/ollama/ollama (MIT)
- https://github.com/ggml-org/llama.cpp (MIT)
- https://github.com/vllm-project/vllm (Apache-2.0)
- https://github.com/hexgrad/kokoro (Apache-2.0)
- https://github.com/rhasspy/piper (MIT; espeak-ng GPL-3.0)
- https://github.com/SYSTRAN/faster-whisper (MIT)
- https://github.com/ggml-org/whisper.cpp (MIT)

**Evaluation**

- https://github.com/ServiceNow/BrowserGym (Apache-2.0)
- https://github.com/ServiceNow/AgentLab (Apache-2.0)
- https://github.com/web-arena-x/webarena (Apache-2.0)
- https://github.com/ServiceNow/webarena-verified (Apache-2.0)
- https://github.com/princeton-nlp/WebShop (MIT)
- https://github.com/TIGER-AI-Lab/ClawBench (Apache-2.0)
- https://github.com/OSU-NLP-Group/Mind2Web (MIT)
- https://github.com/Halluminate/WebBench (MIT)
- https://github.com/browser-use/benchmark (check license before redistributing)
- https://github.com/promptfoo/promptfoo (MIT)

**Observability / data / extension**

- https://github.com/langfuse/langfuse (MIT core)
- https://github.com/traceloop/openllmetry (Apache-2.0)
- https://github.com/Arize-ai/phoenix (Elastic-2.0)
- https://github.com/dgtlmoon/changedetection.io (Apache-2.0)
- https://github.com/caronc/apprise (BSD-2-Clause)
- https://github.com/duckdb/duckdb (MIT)
- https://github.com/searxng/searxng (AGPL-3.0)
- https://github.com/wxt-dev/wxt (MIT)
- https://github.com/mozilla/webextension-polyfill (MPL-2.0)
- https://github.com/rapidfuzz/RapidFuzz (MIT)
- https://github.com/UKPLab/sentence-transformers (Apache-2.0)
- https://github.com/urchade/GLiNER (Apache-2.0)
- https://github.com/asg017/sqlite-vec (Apache-2.0 / MIT)
- https://github.com/pydantic/pydantic-ai (MIT)
- https://github.com/langchain-ai/langgraph (MIT)
- https://github.com/huggingface/smolagents (Apache-2.0)

---

## Appendix A — Integration sketches

### A.1 Consent pre-step (Python)

```python
# Illustrative shape, not a literal API call.
# Follow autoconsent/docs/api.md for the exact Playwright entry point.
page.add_init_script(path=str(AUTOCONSENT_PLAYWRIGHT_JS))
page.goto(url)
run_autoconsent_opt_out(page)          # library-specific
assert banner_hidden(page), "consent click did not close the banner"
```

Keep Consent-O-Matic as a second attempt and the fuzzy DOM pass as a third. Record which tier succeeded.

### A.2 Typed plan step

```python
class PlanStep(BaseModel):
    skill: Literal[
        "reject_consent", "extract_product", "compare_prices",
        "fill_form", "verify_receipt", "ask_user"
    ]
    args: dict[str, Any]
    verify: str
    risk: Literal["safe", "confirm", "blocked"]
```

### A.3 Site recipe row

```json
{
  "host": "www.ikea.com",
  "url_pattern": "/us/en/p/*",
  "skill": "extract_product",
  "fingerprint": {"role": "main", "name": "FADO", "attrs": {"data-testid": "product-price"}},
  "success_count": 7,
  "last_verified": "2026-11-29T10:00:00Z"
}
```

### A.4 Eval metrics table

| Metric | Target (v1) |
| --- | --- |
| Task success | ≥ 70% on the 50-task shopping suite |
| Verification rate | ≥ 95% of successful tasks have a receipt/check |
| Consent success | ≥ 80% on pages with a detected banner |
| Price accuracy | ≥ 90% exact currency + amount |
| Form-fill accuracy | ≥ 95% read-back match |
| Median steps | ≤ 8 per task |
| Human interventions | ≤ 1 per 10 tasks |

These are starting targets, not promises. The point is to have a number that moves.
