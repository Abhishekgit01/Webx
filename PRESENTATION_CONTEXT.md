# Webx — Presentation Context Pack

> **The browser agent that refuses the dark patterns, moves the value, and proves the work.**

**Repository:** `/home/abhi/Projects/webx`  
**Branch / commit:** `main` @ `48a347e` — *Add live-site consent, price, and Google Forms support*  
**Evidence date:** 24 November 2026  
**Build status:** demo-complete, live-validated, **10/10 tests passing**  
**Fresh local run:** **7.3s**, `$149.00`, **3 trackers blocked**, **2 tabs**, form submitted and receipt verified  
**Deck format:** 16:9, 1920×1080 or 13.333×7.5 in  
**Purpose:** everything needed to write the deck, build the complex visuals, run the demo, and answer judge questions without inventing a single fact.

---

## How to use this pack

This is not a summary. It is the source material for the whole presentation: the story, the product, the architecture, the exact evidence, the slide-by-slide copy, the visual recipes, the demo scripts, and the Q&A.

Use it in this order:

1. **Read Part I** to decide the narrative and the tone.
2. **Read Part II** to understand what actually ships and how to draw it.
3. **Read Part III** for the proof, metrics, and claim discipline.
4. **Build from Part IV** — the slide blueprint, visual recipes, and PPTX production system.
5. **Rehearse from Part V** — demo scripts, taglines, Q&A, and recovery plans.
6. **Keep Part VI open** during build — selectors, commands, file map, and glossary.

### The one rule

**Be bold about the mission. Be precise about the evidence.**

“Best project in the world” is a positioning standard, not a fabricated award. The deck can absolutely say we set out to build the best browser agent in the world for the parts of the web everyone else ignores. It should then prove that claim with a receipt, a trace, a test suite, and a live form response.

### Source hierarchy

When two statements disagree, trust them in this order:

1. **Code and tests** — what actually runs.
2. **Fresh `artifacts/latest`** — the 7.3s successful run generated for this pack.
3. **Live validation evidence** — Books to Scrape, Le Monde, Google Forms.
4. **Repository docs** — architecture and hackathon runbook.
5. **Screenshots** — excellent for the deck, but a moment in time.

### What this deck must make the audience feel

- **Seen:** the web is genuinely hostile to agents, and everyone in the room has suffered through it.
- **Surprised:** Webx treats privacy and proof as product features, not policy footnotes.
- **Convinced:** the demo is real, the receipt is real, and the architecture is small enough to understand.
- **Hungry:** this is the trust layer that browser agents need before anyone lets them near real accounts.

---

## Contents

**Part I — The story**
1. The 60-second version
2. Identity, voice, and taglines
3. The problem
4. The solution
5. The product surfaces
6. The hero demo
7. The feature atlas

**Part II — The system**
8. Architecture
9. Data, state, and contracts
10. Tech stack and repository map
11. Validation and evidence
12. Security, privacy, and limitations
13. Performance and metrics
14. Competitive landscape and why Webx wins

**Part III — The proof**
15. Claims vs evidence
16. Judge Q&A
17. Roadmap

**Part IV — The deck**
18. PPTX production system
19. Slide-by-slide blueprint
20. Complex visual recipes

**Part V — The stage**
21. Demo scripts
22. Copy bank and soundbites
23. Recovery plans

**Part VI — The appendix**
24. Exact selectors and rules
25. Commands, files, and glossary

---

# Part I — The story

## 1. The 60-second version

### The big idea

**The web was built for humans, then optimized against them. Webx is the browser agent that handles the hostile parts first — consent banners, tracker requests, scattered tabs, and forms that fight back — then proves the result with a receipt.**

### The one-liner

> **Webx is a local-first browser agent that rejects non-essential tracking, captures what you asked for, moves it across tabs, and verifies the outcome.**

### The 30-second pitch

> “Every agent demo shows a chatbot claiming it did something. The hard part isn’t the chat. It’s the web itself: cookie banners designed to trick you, prices buried in three different layouts, and the same value stranded across four tabs. Webx is a browser worker that refuses the dark patterns, moves the value through agent memory instead of the clipboard, and leaves a receipt you can audit. It runs locally with Python and Playwright, ships as a Chrome extension, and needs no API keys for the core demo.”

### The 60-second pitch

> “The web was built for humans and dark patterns, not agents. Before an agent can be useful, it has to survive the consent banner, find the real value on the page, carry that value across tabs, and prove the form actually submitted. Webx does exactly that.
>
> One brief: go to the storefront, reject the cookie banner, grab the price of the first item, and save it to the research form. Webx opens the page, finds the honest button, verifies the banner is gone, blocks three tracker requests at the network layer, captures the Ridgeline Field Lantern at $149.00, moves that value into a second tab through explicit agent memory, fills the form, submits it, and waits for the receipt.
>
> Every step emits a structured event. The same stream powers the terminal, the live dashboard, the JSONL trace, the report, and six screenshots. It is not a chat wrapper with a browser bolted on. It is a bounded, inspectable browser worker — and the foundation for agents we would actually let near our accounts.”

### The proof strip

Use this strip on the title slide or the closing slide:

| Metric | Value | What it means |
| --- | ---: | --- |
| Local end-to-end run | **7.3s** | Headless, pacing disabled, fresh run |
| Price captured | **$149.00** | Ridgeline Field Lantern |
| Trackers blocked | **3** | Network-layer aborts in the local demo |
| Tabs orchestrated | **2** | Storefront → research form |
| Phases verified | **5** | Open, privacy, extract, handoff, form |
| Evidence files | **6 screenshots + report + run.json + trace.jsonl + memory.json** | Auditable by default |
| Automated tests | **10/10 passing** | Parsing, dashboard API, full browser flow |
| Live-site checks | **£51.77**, Le Monde consent, Google Form submission | Beyond the local demo |

### The closing line

> **“Give it a brief. Check the receipt.”**

---

## 2. Identity, voice, and taglines

### What Webx is

| Attribute | Definition |
| --- | --- |
| **Category** | Local-first browser agent / browser worker |
| **Audience** | Hackathon judges, agent builders, privacy-minded product teams, automation leads |
| **Core promise** | Handle the hostile parts of the web, then prove the result |
| **Personality** | Calm, precise, quietly confident, a little anti-dark-pattern rebellious |
| **Visual world** | Forest green, lime light, warm clay, editorial serif, mono instrumentation |
| **Enemy** | Consent theatre, tracker sprawl, copy-paste context loss, “trust me” automation |
| **Mascot / motif** | Shield + browser frame + receipt |

### Why the name works

**Webx** sounds like the next interface to the web: short, memorable, a little technical, and broad enough to cover consent, extraction, handoff, and verification. It does not sound like a single-purpose scraper. It sounds like infrastructure for the browser itself.

### Tagline options

Choose by context:

| Use | Line |
| --- | --- |
| **Hero / title** | **Tell the web what you want.** |
| **Product** | **The browser agent with a receipt.** |
| **Privacy** | **Privacy first. Proof always.** |
| **Workflow** | **Five moves. Zero copy-paste.** |
| **Technical** | **Local-first. Observable. Verified.** |
| **Stage** | **It refuses the dark patterns, then does the work.** |
| **Close** | **Give it a brief. Check the receipt.** |
| **Bold** | **The best project in the world at the part everyone skips.** |
| **Editorial** | **Built for the long way home.** |

### Elevator pitches at three lengths

**7 seconds**

> “Webx is a browser agent that rejects cookie banners, moves prices across tabs, and proves the form submitted.”

**30 seconds**

> “The web is hostile to agents: consent banners, tracker sprawl, and context trapped across tabs. Webx handles those first. It rejects non-essential cookies, captures the value you asked for, moves it through agent memory, fills the form, and verifies the receipt. Local-first, observable, and honest about its scope.”

**60 seconds**

> “Most agent demos are a chat transcript with a success claim. Webx is the opposite. It is a bounded browser worker with five verified phases: open, privacy, extract, handoff, form. Every phase performs a real browser action and then verifies the result. It blocks tracker requests at the network layer, captures the Ridgeline Field Lantern at $149.00, hands the value to a second tab through explicit memory, and waits for the form receipt before calling the mission complete. The same event stream powers the dashboard, trace, report, and six screenshots. It runs offline on a laptop, ships as a Chrome extension, and has an optional AWS memory path. No API keys are required for the core demo.”

### Voice: how Webx should sound

**Do**

- Speak in concrete verbs: reject, capture, move, fill, verify, prove.
- Use short sentences. Let the numbers carry weight.
- Say “we chose” and “we deliberately did not” — agency is credible.
- Name the limitation before the judge does.
- Treat privacy as an engineering behavior, not a moral slogan.
- Use “browser worker” more than “assistant”.

**Don’t**

- Call it “fully autonomous”.
- Call it “production-ready”.
- Claim it “works on every site”.
- Claim it “blocks all trackers”.
- Claim an award, benchmark, or customer we do not have.
- Use “revolutionary”, “game-changing”, or “seamless” without a receipt.
- Pretend the local demo is the live internet.

### The “best project in the world” framing

This is the requested tone. Keep it bold, but attach it to a **specific standard** so it lands as conviction rather than delusion.

**Say this:**

> “We set out to build the best browser agent in the world for the parts of the web everyone else ignores: consent, context, and proof.”

> “This is the best project in the world at one specific thing: refusing the dark patterns and leaving evidence behind.”

> “If the category is ‘agents you can actually trust with a browser’, this is the project we wanted to win with.”

> “We didn’t build the loudest agent. We built the one with the receipt.”

> “The best project in the world is not the one that claims the most. It’s the one that can prove the most.”

**Not this:**

> “We are objectively the best project in the world.”  
> “This is production-ready for every website.”  
> “We block all trackers and handle every consent banner.”  
> “No other project does this.”

The first set is a standard. The second set is a claim we cannot defend. The deck should live in the first set.

### Vocabulary

| Instead of… | Say… |
| --- | --- |
| chatbot | browser worker / browser agent |
| script | guarded runbook / bounded agent |
| scraping | context capture |
| copy-paste | cross-tab handoff |
| success message | receipt / verification |
| demo | recorded mission / live run |
| fake it | deterministic local fallback |
| AI magic | layered skills + optional vision fallback |
| privacy policy | privacy sentinel / network-layer enforcement |

---

## 3. The problem

### The three failures Webx attacks

| Failure | What it looks like | Why it matters for agents |
| --- | --- | --- |
| **Consent theatre** | A giant “Accept all” button, a tiny “Reject” link, and a banner that reappears if you click the wrong thing. | An agent that clicks “Accept” to get on with the task has just sold the user’s privacy for convenience. |
| **Context tax** | The price is on tab one, the form is on tab three, and the value lives in the clipboard, a note, or the user’s head. | Agents that cannot carry state across tabs are just fancy page readers. |
| **Confidence gap** | The agent says “done”, but nobody can tell whether the form submitted, the field saved, or the receipt matched. | Trust collapses the first time an agent claims success without proof. |

### The web is hostile to agents

The modern page is not a clean API. It is a negotiation:

- Consent overlays rendered by third-party CMPs, sometimes inside iframes.
- Prices split across data attributes, JSON-LD, microdata, meta tags, and visible text.
- Forms with custom validation, native setters, shadow DOM, and multi-step confirmation.
- Trackers that load before the user has made a choice.
- Layout changes that break last week’s selector.

A useful browser agent has to survive all of that **before** it can do the thing the user actually asked for.

### The trust gap in one image

Left side: a chat bubble that says **“Booked it!”**  
Right side: an empty form, no receipt, no trace, no screenshot.

The audience should feel the difference immediately. The rest of the deck is Webx moving from the left side to the right side.

### Why now

Agent models are getting better at planning, but the browser is still the bottleneck. The winning products will not be the ones with the most eloquent plan. They will be the ones that can:

1. **Act** in a real browser.
2. **Verify** the action had the intended effect.
3. **Explain** what happened after the fact.
4. **Respect** the user’s privacy while doing it.

Webx is a deliberate bet on that order.

### Problem statement for the deck

> **“The web is not agent-ready. Consent is adversarial, context is fragmented, and success is unverifiable. Webx is the trust layer that fixes the first three things an agent must get right.”**

---

## 4. The solution

### What Webx does

Webx takes a natural-language brief and runs a bounded, five-phase browser mission:

1. **Open** the storefront and inspect the page.
2. **Reject** non-essential cookies and verify the banner is gone.
3. **Extract** the first product’s name and price with layered fallbacks.
4. **Hand off** the value to a second tab through explicit agent memory.
5. **Fill and verify** the form, then wait for a receipt or confirmation.

Every phase performs a real browser action followed by a real verification. Nothing is reported as complete just because a click returned.

### The four pillars

| Pillar | Promise | Proof in the product |
| --- | --- | --- |
| **Privacy sentinel** | Refuse the dark pattern, then enforce it at the network layer. | Consent state verified; 3 tracker requests aborted; `dom:[data-webx-reject]` recorded. |
| **Context capture** | Find the value even when the page changes shape. | 7 extractor layers; method recorded; `$149.00` from data attributes. |
| **Cross-tab handoff** | Move the value without the clipboard. | Explicit `storefront → research-form` handoff in memory; 2 tabs orchestrated. |
| **Verified action** | A click is not a completion. A receipt is. | Field read-back; receipt price matched; `/formResponse` confirmation on Google Forms. |

### What Webx is not

- Not a general-purpose autonomous agent.
- Not a chatbot with a browser tool.
- Not a production credential vault.
- Not a CAPTCHA solver.
- Not a payments product.
- Not a claim that every website will work tomorrow.

The deck should say this early. It buys credibility for everything else.

### The product loop

```text
Brief → Plan → Act → Observe → Verify → Evidence
          ↑                              │
          └────────── memory ────────────┘
```

The loop is deliberately small. The innovation is not a giant model on the critical path. It is the **discipline** around the model: stable selectors, explicit state, verification, and an evidence trail.

### The receipt metaphor

A receipt is the perfect product metaphor because it implies:

- **A transaction happened.**
- **The value is recorded.**
- **Both sides can check it.**
- **It survives after the screen closes.**

Webx produces a receipt for the form, a receipt for the run, and a receipt for the demo. The deck should return to this metaphor on the title, the demo, and the close.

### The category-defining sentence

> **“Webx is not trying to be the smartest agent in the room. It is trying to be the first one you would trust with your browser.”**

---

## 5. The product surfaces

Webx is one idea expressed through five surfaces. The deck should show the surface that matches the point being made, not all five at once.

### 5.1 Python Mission Control

**What it is:** A FastAPI dashboard with a live SSE trace, a five-move runbook, browser view, voice narration, and evidence links.

**What to show:** `docs/assets/dashboard.png` — 1440×1369. It shows the complete state, 3 trackers, 2 tabs, `$149.00`, 17.4s, and the full trace.

**Why it matters:** It makes the agent’s internals visible. The audience can watch the plan become actions and actions become verified outcomes.

**Demo line:** “This is not a loading spinner. This is the actual event stream — plan, act, observe, verify.”

### 5.2 Chrome extension

**What it is:** A Manifest V3 side-panel agent with no build step, running on live pages.

**What to show:** A side-panel screenshot at 380–420px wide, dark forest UI, lime mic, five-step runbook, captured data card, activity log. Pair it with a live product page behind it.

**Why it matters:** It proves Webx is not a local theater piece. It is a product you can load in Chrome today.

**Demo line:** “Same runbook, same verification, but now it lives in the browser you already use.”

### 5.3 Local Nimbus storefront

**What it is:** A deterministic, offline demo storefront with a satirical consent banner, three local tracker requests, and stable `data-webx-*` hooks.

**What to show:** `docs/assets/storefront.png` — 1440×900. The hero, the lantern, and the consent banner are all visible.

**Why it matters:** It makes the live demo reliable on bad Wi-Fi without faking the browser behavior.

**Demo line:** “The page is local. The browser actions, network interception, and verification are real.”

### 5.4 Local research form and receipt

**What it is:** A local form that accepts the captured price, product, source, and notes, then renders an explicit receipt and sets a verifiable submitted flag.

**What to show:** `docs/assets/confirmation.png` — 1440×900. The receipt shows the product, price, source, and time.

**Why it matters:** It closes the loop visually. The audience sees the value arrive and the receipt appear.

**Demo line:** “The mission only succeeds if the receipt is visible and the price matches.”

### 5.5 Live Google Form

**What it is:** The provided Google Form, filled through the live extension path and submitted for real.

**What to show:** The two 1280×900 validation screenshots:
- `/tmp/opencode/webx-google-form-filled.png`
- `/tmp/opencode/webx-google-form-submitted.png`

**Why it matters:** It proves the extension can operate outside the local demo.

**Demo line:** “This is a real Google Form, a real response, and Google’s own confirmation page.”

**Important nuance:** The provided form’s question is “Wts the capital city of India”. The validation proves **injection and submission**, not semantic answer quality. Say that clearly if asked.

### 5.6 Optional AWS run memory

**What it is:** An API Gateway + Lambda + DynamoDB stack that stores compact run summaries.

**What to show:** A simple three-box diagram, not a live AWS console. The point is the architecture, not the account.

**Why it matters:** It shows a credible path from local demo to hosted run history without pretending the demo needs the cloud.

**Demo line:** “Local is the source of truth. AWS is the mirror. If the cloud is down, the mission still completes.”

### Surface selection matrix

| If the point is… | Show… |
| --- | --- |
| Product completeness | Dashboard + extension side panel |
| Privacy | Storefront consent banner + tracker metric |
| Extraction | Storefront product card + trace event |
| Cross-tab work | Two browser frames + handoff JSON |
| Verification | Confirmation receipt + Google Form confirmation |
| Architecture | System diagram |
| Scale story | AWS diagram |
| Live credibility | Google Form before/after |

---

## 6. The hero demo

### The canonical mission

> “Navigate to the demo storefront, reject the cookie banner, grab the price of the first item, and save it to the research form.”

This exact brief drives the CLI, dashboard, tests, and demo. Keep it consistent across the deck and the stage.

### The exact five phases

| Phase | Real action | Verification | Evidence |
| --- | --- | --- | --- |
| **Open** | Load Nimbus Supply Co. in tab 1 | Catalog/body visible | `01-storefront-loaded.png` |
| **Privacy** | Find and click “Reject all” | Consent state is `rejected` or banner hidden; tracker requests aborted | `02-cookies-rejected.png`, 3 trackers |
| **Extract** | Read the first product card | Non-empty price normalized to currency; method recorded | `03-price-captured.png`, `$149.00` |
| **Handoff** | Open research form in tab 2; write explicit handoff | Two live pages; value present in memory | `04-research-tab-ready.png`, handoff record |
| **Form** | Fill price, product, source, notes; submit | Field reads back the captured value; receipt visible and matching | `05-form-populated.png`, `06-submission-verified.png` |

### The 8-beat storyboard

Use this for the deck, the demo narration, and the video edit.

| Beat | Time | What happens | What to say |
| --- | ---: | --- | --- |
| **1. The brief** | 0:00–0:15 | Mission Control is idle. The brief is visible. | “One brief. No selector instructions. No step-by-step prompt.” |
| **2. The open** | 0:15–0:30 | Tab 1 loads Nimbus. The consent banner appears. | “The first thing the agent meets is the thing most agents ignore.” |
| **3. The refusal** | 0:30–0:50 | “Reject all” is clicked. Banner disappears. Tracker count appears. | “It doesn’t accept convenience. It finds the honest button and verifies the state.” |
| **4. The capture** | 0:50–1:10 | Product card is read. `$149.00` appears in the trace. | “Ridgeline Field Lantern, $149. The method is recorded: data attributes.” |
| **5. The handoff** | 1:10–1:30 | Tab 2 opens. Handoff event appears. | “The value moves through memory, not the clipboard.” |
| **6. The fill** | 1:30–1:50 | Price, product, source, notes populate. | “It writes the value, then reads it back.” |
| **7. The receipt** | 1:50–2:10 | Form submits. Receipt appears. | “The mission succeeds only when the receipt matches.” |
| **8. The evidence** | 2:10–2:40 | Report, run.json, trace, six screenshots. | “Every run leaves a package you can audit.” |

### Fresh run numbers

These are from the clean local run generated for this pack:

```text
Status:             SUCCESS
Price:              $149.00
Product:            Ridgeline Field Lantern
Consent method:     dom:[data-webx-reject]
Trackers blocked:   3
Tabs orchestrated:  2
Form submitted:     True
Duration:           7.3s
Events:             14
Screenshots:        6
Tests:              10/10 passing
```

### The live variant

Use this when you want to prove the extension is not only a local demo:

| Check | Result | What it proves |
| --- | --- | --- |
| Books to Scrape product page | `£51.77` captured | Live price extraction with currency normalization |
| Le Monde consent banner | “Reject all cookies” matched and clicked | Live consent heuristics beyond the demo |
| Provided Google Form | `$149.00` injected, submitted, “Your response has been recorded.” | Live form injection and real submission |
| Fuzzy synthetic banner | `Necessary Only` matched | Fuzzy text pass works beyond exact selectors |
| Background harness | Message routing and state updates passed | Extension service-worker orchestration is testable |
| Syntax checks | Passed | No build-step syntax regressions |
| Test suite | 10/10 | Core behavior is covered |

### What to show, in what order

**If you have 3 minutes:** dashboard → storefront → consent rejection → capture → handoff → receipt → one evidence shot → close.

**If you have 5 minutes:** add the extension side panel and the live Google Form screenshots.

**If you have 10 minutes:** add the architecture diagram, the fallback ladders, the AWS path, and the Q&A.

### What not to do

- Do not run the live extension for the first time on stage.
- Do not open a random live site without a backup tab.
- Do not claim the Google Form answer is semantically correct; it is an injection proof.
- Do not leave `artifacts/latest` from an old failed run on screen.
- Do not narrate every log line. Narrate the three moments that matter: refusal, handoff, receipt.

---

## 7. The feature atlas

This section is the deep inventory. Use it to write technical slides, answer judges, and choose which details deserve a visual.

### 7.1 Privacy sentinel

**What it does:** Finds a consent banner, identifies the most privacy-preserving rejection control, clicks it, verifies the banner actually closed, and records the method. In the Python reference implementation, tracker requests are also aborted at the Playwright network layer.

**Why it is hard:** Consent banners are adversarial by design. The “Reject” control is often visually small, semantically vague, or rendered inside a third-party iframe. A naive agent clicks the biggest button and calls it done.

**The layered approach:**

```text
Known demo attribute
  → common CMP IDs (OneTrust, Cookiebot, generic cookie/consent)
  → accessible role/text
  → DOM walker with reject scoring
  → fuzzy page-wide reject pass
  → optional vision fallback
  → local DOM intervention as a last resort
```

**Reject scoring in the extension:**

| Button text | Score | Why |
| --- | ---: | --- |
| `Reject all` | 10 | Explicit, broad refusal |
| `Decline all` | 9 | Same intent, different wording |
| `Reject` | 8 | Explicit refusal |
| `Decline` | 7 | Explicit refusal |
| `Necessary only` / `Essential only` | 6 | Minimal collection |
| `Do not sell` / `Do not share` | 5 | Privacy-preserving but narrower |
| Other reject/decline/refuse text | 4 | Fallback |
| `Accept all`, `Allow all`, `Agree`, `Got it`, `Manage`, `Preferences` | 0 | Not a rejection |

**Fuzzy pass:** If no banner container is found but the page contains consent language, the content script scans visible buttons and links for `Reject`, `Decline`, `Necessary Only`, or `Only Necessary`. This is how it handles live layouts that do not match the known selectors.

**Verification:** Success is not “the click returned”. The agent checks the demo’s explicit consent signal, the document dataset, or the banner’s hidden/display state. If the banner refuses to close, it hides the banner locally and records a blocker rather than pretending it worked.

**Tracker blocking:**

- **Python path:** Playwright route interception aborts matching requests before they reach the network.
- **Extension path:** `declarativeNetRequest` rules block common tracker hosts and the local `/shop/track/` path.
- **What is counted:** The extension counts declared tracker nodes that did not load. The rules apply at the network layer regardless of the count.
- **Honest limit:** It is not a full content blocker. Dynamically injected trackers and shadow-DOM CMPs may not be visible to the content script.

**Demo numbers:** 3 local tracker requests blocked: `track/heatmap.js`, `track/ads.js`, and `track/pixel.gif`.

**Visual idea:** A consent gauntlet with the score table on one side and the verified state on the other. The “Accept all” button is huge and clay-colored; the “Reject all” button is small and lime; the agent’s path goes straight to the small one.

### 7.2 Context capture

**What it does:** Extracts the first product’s name and price, normalizes the currency, and records which method succeeded.

**The extension’s extractor order:**

| Order | Extractor | Example signal | Method label |
| ---: | --- | --- | --- |
| 1 | Demo card | `[data-webx-first-product]` with `data-price` | `data-attributes` |
| 2 | Data price nodes | `[data-webx-price]`, `[data-price]` | `data-attributes` |
| 3 | JSON-LD | `Product` / `offers.price` | `json-ld` |
| 4 | Microdata | `[itemprop='price']` | `microdata` |
| 5 | Meta tags | `product:price:amount`, `og:price:amount` | `meta-tags` |
| 6 | Visible selectors | `.product-price`, `.price`, `[data-testid*='price']` | `dom-selector` |
| 7 | Body text | Currency-symbol regex | `text-regex` |

**Currency handling:** Supports `$`, `€`, `£`, `₹`, `¥`, `US$`, `USD`, `EUR`, `GBP`, `CAD`, `AUD`, `INR`, and `JPY`. Handles comma/period variants such as `1,234.56` and `1.234,56`.

**Scoring for visible selectors:** Prefers `itemprop`, demo attributes, and product containers; penalizes header/footer/nav matches; skips consent containers.

**What gets captured:**

```json
{
  "name": "Ridgeline Field Lantern",
  "price": "$149.00",
  "priceValue": 149.0,
  "currency": "USD",
  "url": "http://127.0.0.1:4173/shop/",
  "method": "data-attributes",
  "selector": "[data-webx-first-product]",
  "capturedAt": "2026-11-24T21:42:51.000Z",
  "pageTitle": "Nimbus Supply Co. — Goods for the long way home"
}
```

**Live proof:** Books to Scrape captured `£51.77`, proving the live selector path and GBP normalization.

**Visual idea:** A seven-rung ladder descending into the page, with the first successful rung lit lime and the method label stamped on the capture card. The ladder is more interesting than a generic “AI extracts data” box.

### 7.3 Cross-tab handoff

**What it does:** Moves the captured value from the product tab to the form tab through explicit agent memory, not the clipboard.

**Python path:**

```json
{
  "key": "product_price",
  "value": "$149.00",
  "from": "storefront",
  "to": "research-form",
  "at": "2026-11-24T16:12:54+00:00"
}
```

**Extension path:**

- `chrome.storage.session` key `webxCapture` stores `{ capture, sourceUrl, savedAt }`.
- `chrome.storage.session` key `webxAutoFill` stores a map of `tabId → { signature, at, price }`.
- `chrome.storage.session` key `webxState` stores the run state, phases, metrics, events, and last run.
- `chrome.storage.local` key `webxSettings` stores the user’s settings.

**Guard conditions:**

- Auto-fill skips when a mission is already running.
- Auto-fill skips if the tab is not a Google Form.
- Auto-fill skips the `/formResponse` confirmation page.
- Auto-fill skips if the stored capture has already been applied to that tab (signature match).
- Auto-fill records are capped at 25 tabs and cleaned up when a tab closes.

**Why it matters:** The clipboard is a human workaround. Agent memory is an explicit, inspectable record. The handoff can be asserted in tests and shown in the dashboard.

**Visual idea:** Two browser frames connected by a lime “memory bus”. A `$149.00` packet travels along the bus, while the clipboard icon is greyed out with a slash through it. Under the bus, the handoff JSON is visible.

### 7.4 Form fill and verification

**Local form path:**

- Finds the form via `[data-webx-form]`, `[data-webx-target-form]`, or a visible `<form>`.
- Finds the price field via `[data-webx-first-field]`, `input[name='price']`, `#price`, or the first fillable text input.
- Finds product, source, and notes fields through name/id/placeholder/label tokens.
- Injects values with the native setter, then dispatches `input` and `change` events.
- Reads the price field back and compares numerically or textually.
- Submits via a visible submit button or `form.requestSubmit()`.
- Waits for the demo’s explicit submitted flag, a visible confirmation, or receipt text.

**Google Forms path:**

- Detects `docs.google.com/forms` and `forms.gle`.
- Finds the short-answer field with `input[type="text"].whsOnd.zHQkBf`, then fallbacks:
  - `input.whsOnd.zHQkBf`
  - `input[type='text'][jsname='YPqjbf']`
  - `input[type='text'][aria-labelledby]`
- Injects the captured price with the native setter.
- Reads the field back and verifies the value.
- Submits by finding a visible control whose text includes “Submit”.
- Because Google Forms navigates to `/formResponse` and destroys the content-script context, the service worker waits for the response page and verifies “Your response has been recorded.”

**Why it matters:** The hardest part of form automation is not typing. It is proving the value stuck and the submission was accepted.

**Visual idea:** A two-panel close-up. Left: the price field with a lime focus ring and a “read-back verified” chip. Right: the Google confirmation page with a checkmark. Between them, a small code chip: `native setter → input → change → read back`.

### 7.5 Voice and commands

**What it does:** Accepts spoken or typed commands, runs the same intent parser, and speaks the verified result.

**Voice stack:**

| Layer | Technology | Fallback |
| --- | --- | --- |
| Speech-to-text | ElevenLabs `scribe_v1` | Browser `SpeechRecognition` / `webkitSpeechRecognition` |
| Text-to-speech | ElevenLabs `eleven_turbo_v2_5` | Browser `speechSynthesis` |
| Command input | Spoken transcript | Typed command bar |

**Command intents:**

| Intent | Example | Action |
| --- | --- | --- |
| `mission` | “Get price and apply to target form” | Full five-phase run |
| `privacy` | “Reject all cookies” | Consent sentinel on active tab |
| `capture` | “Capture the price” | Extract and store without opening the target |
| `fill` | “Fill the target form” | Apply the stored capture |
| `openDemo` | “Open the local storefront” | Focus or open the demo |
| `sync` | “Sync to AWS” | Send the last verified run |
| `reset` | “Reset the session” | Clear state and capture |

**Why it matters:** Voice is the interface that makes the agent feel like a worker, not a script. But typed commands are the deterministic fallback, so a bad microphone never kills the demo.

**Visual idea:** A waveform that resolves into a command chip, then into the five-phase runbook. Keep it subtle; the voice is not the product, the verified action is.

### 7.6 Observability and evidence

**What it does:** Emits one structured event per action and fans it out to every surface.

**The event bus feeds:**

1. Terminal renderer.
2. Dashboard SSE stream.
3. `trace.jsonl`.
4. `report.md`.
5. `run.json`.
6. Screenshot references.

**Event shape:**

```json
{
  "seq": 14,
  "type": "agent.event",
  "kind": "verify",
  "status": "success",
  "phase": "form",
  "title": "Form submitted and verified",
  "detail": "Receipt visible: $149.00 logged for Ridgeline Field Lantern on tab 2.",
  "data": {
    "form_submitted": true,
    "filled_price": "$149.00",
    "receipt": { "receipt-price": "$149.00" }
  },
  "narration": "...",
  "shot": "latest/06-submission-verified.png",
  "ts": "2026-11-24T21:42:55.000+00:00",
  "clock": "21:42:55",
  "elapsed": 7.3
}
```

**Why it matters:** The evidence is not a separate reporting layer bolted on at the end. It is the same event stream the agent uses to work.

**Visual idea:** A central event bus with six outputs. Around it, a constellation of the six screenshots. The audience should see that “evidence” is a first-class product surface.

### 7.7 Optional AWS run memory

**What it does:** Mirrors a compact run summary to API Gateway → Lambda → DynamoDB when the operator opts in.

**Resources:**

| Resource | Purpose |
| --- | --- |
| `WebxHttpApi` | HTTP API with CORS; `POST /runs`, `GET /runs`, `GET /runs/{runId}` |
| `WebxMemoryFunction` | Python 3.12 Lambda; 10s timeout; 256 MB |
| `WebxRunsTable` | On-demand DynamoDB; encrypted at rest; `runId` hash key |

**Safety:**

- Optional bearer token (`ApiToken`).
- Request body capped at 48 KB.
- Task capped at 1,400 characters.
- `runId` validated against a safe pattern.
- Floats converted to `Decimal` for DynamoDB.
- Cloud sync is best-effort; a failure never fails the mission.
- Only a compact run summary leaves the machine: no page content, no form values, no history, no credentials.

**Visual idea:** A laptop on the left with a solid local loop; a dotted line to AWS on the right. The dotted line is labeled “opt-in, best-effort, compact summary only.” This is a scale story, not a dependency story.

### 7.8 Guardrails and reliability

**Guardrails:**

- Single-run lock in the dashboard; `409` if a run is active.
- `missionInFlight` and `autoFillInFlight` flags in the extension.
- Message-origin checks: control messages only from the side panel; content events only from web pages.
- Timeouts on every tab message and form operation.
- Retry with content-script injection when a tab was opened before install.
- Maximum event count (90 in the extension) and maximum text lengths.
- Cloud sync timeout (8s in the extension; best-effort in Python).
- Graceful degradation for missing API keys, missing `ffplay`, dead cloud endpoints, and missing voice packs.
- Browser detection with `WEBX_CHROME_PATH`, platform paths, `PATH`, and Playwright’s bundled Chromium.

**Why it matters:** A demo that only works on a perfect laptop is not a product. The guardrails are what make the 7.3s run repeatable.

**Visual idea:** A “guardrail” strip under the architecture: lock, timeout, origin check, fail-soft, retry. Small, mono, precise.

# Part II — The system

## 8. Architecture

### 8.1 Design principles

| Principle | Decision | Consequence |
| --- | --- | --- |
| **Reliable on stage** | Deterministic selectors on local pages; verification after every action; no external assets | The demo survives bad Wi-Fi |
| **Inspectable** | One structured event stream feeds terminal, dashboard, trace, and report | Every claim has a trail |
| **Honest autonomy** | Bounded five-phase runbook; vision is optional | No LLM on the critical path |
| **Privacy by default** | Tracker requests aborted at the network layer; local data only | Privacy is behavior, not copy |
| **Cheap to run** | Python + Playwright + stdlib demo server; AWS optional | No paid API required for the demo |
| **Hackathon-complete** | Live UI, voice, evidence, tests, docs, cloud path | It feels like a product, not a prototype |

### 8.2 System context

```mermaid
flowchart LR
    Operator([Operator]) -->|brief / voice| Dashboard[Mission Control<br/>FastAPI + SSE]
    Dashboard -->|POST /api/run| Agent[WebxAgent<br/>five-phase runbook]
    Operator -->|CLI| Agent
    Agent --> Browser[Playwright<br/>Chrome / Chromium]
    Browser --> Shop[Nimbus storefront<br/>/shop/]
    Browser --> Form[Research form<br/>/form/]
    Agent --> Memory[(AgentMemory<br/>memory.json)]
    Agent --> Events[EventBus]
    Events --> Terminal[Terminal renderer]
    Events --> SSE[SSE stream]
    Events --> Trace[trace.jsonl]
    Agent --> Artifacts[artifacts/latest<br/>6 screenshots + report + run.json]
    Agent -. optional .-> Vision[OpenAI / Anthropic<br/>vision fallback]
    Agent -. optional .-> Cloud[API Gateway → Lambda → DynamoDB]
```

**Slide takeaway:** “Nothing in the solid path needs the internet. The dashed paths are opt-in.”

### 8.3 Local run lifecycle

```mermaid
sequenceDiagram
    autonumber
    participant U as Operator
    participant A as WebxAgent
    participant B as BrowserSession
    participant S as Storefront
    participant F as Research form
    participant M as AgentMemory
    participant E as EventBus

    U->>A: run(task)
    A->>A: parse_mission + reset artifacts
    A->>E: run / plan events
    A->>B: start()
    A->>B: open_tab(shop)
    B->>S: navigate
    A->>E: observe storefront
    A->>S: dismiss_consent()
    S-->>A: consent state = rejected
    A->>E: success privacy + tracker count
    A->>S: extract_first_product()
    S-->>A: name, $149.00, method
    A->>M: set product facts
    A->>B: open_tab(form)
    B->>F: navigate
    A->>M: handoff(price, storefront → research-form)
    A->>E: handoff event
    A->>F: fill first field, submit
    F-->>A: confirmation + receipt
    A->>E: verify event
    A->>A: hold (headed only)
    A->>B: close()
    A->>M: status complete
    A->>E: summary + evidence events
    A-->>U: result dict
```

### 8.4 Extension runtime

```mermaid
flowchart TB
    Sidepanel[Side panel UI<br/>voice, runbook, logs] <-->|runtime messages| SW[Service worker<br/>orchestration + state]
    SW <-->|tabs.sendMessage| Content[Content script<br/>top frame + CMP frames]
    SW --> Session[(chrome.storage.session<br/>webxState / webxCapture / webxAutoFill)]
    SW --> Local[(chrome.storage.local<br/>webxSettings)]
    SW --> DNR[declarativeNetRequest<br/>10 tracker rules]
    SW -. optional .-> AWS[Run memory API]
    Content --> Page[Live page DOM]
    Page --> Content
```

**Why two runtimes?** The Python agent is the reference implementation and test fixture. The Chrome extension is the interactive product surface. They share the same five-phase idea, the same verification discipline, and the same evidence vocabulary, but they use the APIs native to their environment.

### 8.5 Phase state machine

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Consent: run mission
    Consent --> Capture: rejected or skipped
    Capture --> Handoff: price captured
    Handoff --> Fill: target tab ready
    Fill --> Verify: fields read back
    Verify --> Complete: receipt / formResponse
    Consent --> Error: blocked
    Capture --> Error: no price
    Handoff --> Error: target unavailable
    Fill --> Error: field rejected
    Verify --> Error: no confirmation
    Error --> Idle: reset
    Complete --> Idle: reset
```

**Python phase names:** `open`, `privacy`, `extract`, `handoff`, `form`, then `done`.  
**Extension phase names:** `consent`, `capture`, `handoff`, `fill`, `verify`.  
**Mapping:** `open` ↔ pre-consent navigation; `privacy` ↔ `consent`; `extract` ↔ `capture`; `handoff` ↔ `handoff`; `form` ↔ `fill` + `verify`.

### 8.6 Event fan-out

```mermaid
flowchart LR
    Action[Browser action] --> Bus[EventBus]
    Bus --> Terminal[Terminal]
    Bus --> SSE[Dashboard SSE]
    Bus --> Trace[trace.jsonl]
    Bus --> Report[report.md]
    Bus --> RunJSON[run.json]
    Bus --> Shots[6 screenshots]
```

**One event, five outputs.** That is the sentence to put on the observability slide.

### 8.7 Trust boundaries

```mermaid
flowchart LR
    subgraph Local[Local by default]
        Page[Page DOM]
        Content[Content script]
        SW[Service worker]
        Store[(Session storage)]
        Artifacts[Artifacts]
    end
    subgraph Optional[Opt-in only]
        LLM[Vision model]
        Voice[ElevenLabs]
        Cloud[AWS run memory]
    end
    Page --> Content --> SW --> Store --> Artifacts
    SW -. screenshot .-> LLM
    SW -. audio .-> Voice
    SW -. compact summary .-> Cloud
```

**The trust boundary is the product.** The audience should be able to point at the dotted lines and understand exactly what leaves the machine.

### 8.8 Optional AWS path

```mermaid
flowchart LR
    Agent[Webx agent / extension] -->|POST /runs<br/>JSON + optional bearer| API[API Gateway HTTP API]
    API --> Lambda[Lambda Python 3.12]
    Lambda --> DDB[(DynamoDB<br/>webx-runs-prod)]
    Client[curl / dashboard] -->|GET /runs| API
    API --> Client
```

**Deployment shape:** SAM template, HTTP API, Lambda, DynamoDB, CORS, optional token, scoped IAM. The local JSON memory remains the source of truth.

### 8.9 Component responsibilities

| Component | File | Responsibility |
| --- | --- | --- |
| CLI | `webx/cli.py` | `demo`, `serve`, `doctor`, `tts`; flags and diagnostics |
| Agent | `webx/agent.py` | Mission lifecycle, five phases, narration, hold, report and cloud hooks |
| Browser session | `webx/browser.py` | Chrome detection, context, tracker routing, cursor overlay, screenshots |
| Skills | `webx/skills.py` | Consent rejection, price extraction, form fill and verification |
| Mission parser | `webx/mission.py` | Extracts URLs and intent from the brief; applies local defaults |
| Memory | `webx/memory.py` | Thread-safe JSON facts, run ID, explicit cross-tab handoffs |
| Events | `webx/events.py` | Thread-safe append-only event log with live callback and trace file |
| Dashboard | `webx/dashboard.py` | FastAPI app, state, run lock, SSE, artifact/static mounts |
| Dashboard UI | `webx/dashboard/` | Mission Control, live trace, metrics, runbook, voice |
| Demo server | `webx/demo_server.py` | Stdlib static server for `demo/`, health endpoint, free-port fallback |
| Report writer | `webx/report.py` | `report.md` with trace/evidence and `run.json` |
| Voice | `webx/voice.py` | ElevenLabs synthesis, local clip playback, graceful silence |
| Vision | `webx/llm.py` | Optional screenshot → click-point fallback |
| Cloud memory | `webx/cloud.py` | Best-effort POST of a compact run record to AWS |
| Infrastructure | `infra/` | SAM template, Lambda handler, deploy docs |
| Standalone proof | `scripts/happy_path.py` | Independent single-file Playwright flow |
| Extension service worker | `webx-extension/background.js` | Message router, mission state, tab orchestration, AWS sync |
| Extension content script | `webx-extension/content.js` | Consent sentinel, price extraction, form fill and receipt |
| Extension side panel | `webx-extension/sidepanel/` | Voice capture, TTS, state rendering, settings |

### 8.10 How to draw the architecture for a slide

**Do:**

- Use three horizontal bands: **Surfaces** (CLI, dashboard, extension), **Orchestration** (runbook, state, guardrails), **Skills + browser** (consent, extract, fill, verify, Playwright / Chrome APIs).
- Put memory and evidence on the right as a vertical rail.
- Use a dotted line for AWS and vision, with a small “optional” label.
- Keep the solid path obviously solid. The visual should answer “what actually runs?” at a glance.

**Don’t:**

- Draw every file as a separate box.
- Put the LLM in the center.
- Use cloud icons for local components.
- Make the diagram symmetrical if the system is not.

---

## 9. Data, state, and contracts

### 9.1 Event envelope

Every Python event is JSON-serializable and uses the same shape:

```json
{
  "seq": 7,
  "type": "agent.event",
  "kind": "extract",
  "status": "success",
  "phase": "extract",
  "title": "Captured $149.00",
  "detail": "Ridgeline Field Lantern · extraction method: data-attributes",
  "data": {
    "price": "$149.00",
    "price_value": 149.0,
    "tab": 1
  },
  "narration": "Captured $149.00 ...",
  "shot": "latest/03-price-captured.png",
  "ts": "2026-11-24T21:42:53.000+00:00",
  "clock": "21:42:53",
  "elapsed": 5.2
}
```

**Kinds in the current runbook:** `run`, `plan`, `action`, `observe`, `success`, `extract`, `handoff`, `verify`, `warn`, `error`, `cloud`.

**Statuses:** `info`, `success`, `warn`, `error`.

### 9.2 Result shape

The `run_agent()` result is the contract used by the dashboard, tests, report, and cloud sync:

```json
{
  "success": true,
  "run_id": "20261124-214248",
  "task": "Navigate to the demo storefront, reject the cookie banner, grab the price of the first item, and save it to the research form.",
  "mission": {
    "task": "...",
    "shop_url": "http://127.0.0.1:42463/shop/",
    "form_url": "http://127.0.0.1:42463/form/",
    "wants_privacy": true,
    "wants_price": true,
    "wants_form": true,
    "custom_urls": false
  },
  "price": "$149.00",
  "product": "Ridgeline Field Lantern",
  "price_value": 149.0,
  "trackers_blocked": 3,
  "tabs": 2,
  "cookies_rejected": 1,
  "form_submitted": true,
  "consent_method": "dom:[data-webx-reject]",
  "final_url": "http://127.0.0.1:42463/form/",
  "duration_seconds": 7.34,
  "error": null
}
```

### 9.3 Memory document

`artifacts/latest/memory.json` is the cross-tab and cross-run memory:

```json
{
  "run_id": "20261124-214248",
  "created_at": "2026-11-24T21:42:48+00:00",
  "facts": {
    "mission": { "value": "Navigate to the demo storefront...", "source": "operator" },
    "status": { "value": "complete", "source": "agent" },
    "consent": { "value": "rejected", "source": "privacy-sentinel" },
    "trackers_blocked": { "value": 3, "source": "browser-session" },
    "product_name": { "value": "Ridgeline Field Lantern", "source": "storefront" },
    "product_price": { "value": "$149.00", "source": "storefront" },
    "product_sku": { "value": "NB-001", "source": "storefront" },
    "source_url": { "value": "http://127.0.0.1:42463/shop/", "source": "storefront" },
    "form_submitted": { "value": true, "source": "research-form" },
    "confirmation": { "value": "$149.00", "source": "research-form" },
    "duration_seconds": { "value": 7.34, "source": "agent" }
  },
  "handoffs": [
    {
      "key": "product_price",
      "value": "$149.00",
      "from": "storefront",
      "to": "research-form",
      "at": "2026-11-24T21:42:54+00:00"
    }
  ]
}
```

**Why facts carry `source`:** The report can distinguish what the operator asked, what the storefront provided, and what the form verified. That is how “trust me” becomes “check this”.

### 9.4 Extension state

`chrome.storage.session` key `webxState`:

```json
{
  "version": 1,
  "status": "complete",
  "error": null,
  "startedAt": "2026-11-24T21:42:48.000Z",
  "updatedAt": "2026-11-24T21:42:55.000Z",
  "phases": {
    "consent": "done",
    "capture": "done",
    "handoff": "done",
    "fill": "done",
    "verify": "done"
  },
  "capture": {
    "name": "Ridgeline Field Lantern",
    "price": "$149.00",
    "priceValue": 149.0,
    "currency": "USD",
    "url": "http://127.0.0.1:4173/shop/",
    "method": "data-attributes",
    "selector": "[data-webx-first-product]",
    "capturedAt": "2026-11-24T21:42:52.000Z"
  },
  "lastFill": {
    "ok": true,
    "verified": true,
    "filled": {
      "price": "$149.00",
      "product": "Ridgeline Field Lantern",
      "source": "http://127.0.0.1:4173/shop/",
      "notes": "Captured $149.00 from Ridgeline Field Lantern via data-attributes. Filled by Webx."
    },
    "filledPrice": "$149.00",
    "expectedPrice": "$149.00",
    "field": "price"
  },
  "lastRun": {
    "id": "run-...",
    "status": "complete",
    "task": "Capture a product price and populate the target form",
    "price": "$149.00",
    "product": "Ridgeline Field Lantern",
    "sourceUrl": "http://127.0.0.1:4173/shop/",
    "targetUrl": "https://docs.google.com/forms/.../viewform",
    "trackersBlocked": 3,
    "tabs": 2,
    "durationMs": 7340,
    "result": {
      "success": true,
      "form_submitted": true,
      "confirmation": "Your response has been recorded.",
      "filled": { "price": "$149.00" },
      "receipt": {},
      "duration_seconds": 7.3
    }
  },
  "metrics": {
    "trackersBlocked": 3,
    "tabs": 2,
    "durationMs": 7340
  },
  "aws": {
    "status": "disabled",
    "detail": "No endpoint configured",
    "runId": null,
    "syncedAt": null
  },
  "autoConsent": {
    "tabId": 12,
    "url": "http://127.0.0.1:4173/shop/",
    "method": "fuzzy:Reject all",
    "at": "2026-11-24T21:42:51.000Z"
  },
  "events": []
}
```

### 9.5 Extension storage keys

| Key | Area | Shape | Purpose |
| --- | --- | --- | --- |
| `webxSettings` | `local` | settings object | Persistent user settings |
| `webxState` | `session` | state object | Current run, phases, metrics, events |
| `webxCapture` | `session` | `{ capture, sourceUrl, savedAt }` | Last captured value |
| `webxAutoFill` | `session` | `{ [tabId]: { signature, at, price } }` | Prevents duplicate auto-fill |

### 9.6 Capture and auto-fill records

**Capture:**

```json
{
  "capture": {
    "name": "Ridgeline Field Lantern",
    "price": "$149.00",
    "priceValue": 149,
    "currency": "USD",
    "url": "http://127.0.0.1:4173/shop/",
    "method": "data-attributes",
    "selector": "[data-webx-first-product]",
    "capturedAt": "2026-11-24T21:42:52.000Z",
    "pageTitle": "Nimbus Supply Co. — Goods for the long way home",
    "sku": "NB-001"
  },
  "sourceUrl": "http://127.0.0.1:4173/shop/",
  "savedAt": "2026-11-24T21:42:52.000Z"
}
```

**Auto-fill:**

```json
{
  "42": {
    "signature": "2026-11-24T21:42:52.000Z|$149.00|http://127.0.0.1:4173/shop/",
    "at": "2026-11-24T21:42:54.000Z",
    "price": "$149.00"
  }
}
```

### 9.7 Settings defaults

| Setting | Default | Purpose |
| --- | --- | --- |
| `elevenLabsApiKey` | `""` | Enables ElevenLabs STT/TTS |
| `elevenLabsVoiceId` | `21m00Tcm4TlvDq8ikWAM` | TTS voice |
| `elevenLabsModel` | `eleven_turbo_v2_5` | TTS model |
| `elevenLabsSttModel` | `scribe_v1` | STT model |
| `targetFormUrl` | Provided Google Form | Page the agent fills |
| `demoUrl` | `http://127.0.0.1:4173/shop/` | Offline fallback |
| `autoConsent` | `true` | Run the sentinel automatically |
| `speak` | `true` | Speak verified confirmations |
| `cloudUrl` | `""` | API Gateway endpoint |
| `cloudToken` | `""` | Optional bearer token |
| `syncCloud` | `false` | Send verified run summaries |

### 9.8 Cloud payload

```json
{
  "runId": "run-...",
  "task": "Capture a product price and populate the target form",
  "status": "complete",
  "price": "$149.00",
  "product": "Ridgeline Field Lantern",
  "trackersBlocked": 3,
  "tabs": 2,
  "createdAt": "2026-11-24T21:42:48.000Z",
  "result": {
    "success": true,
    "form_submitted": true,
    "duration_seconds": 7.3,
    "receipt": {}
  }
}
```

### 9.9 Dashboard API

| Route | Purpose |
| --- | --- |
| `GET /` | Mission Control UI |
| `GET /api/health` | Liveness and run state |
| `GET /api/state` | Last result, integrations, demo URLs, voice-pack presence |
| `POST /api/run` | Validate a brief and start a run (`202`), `409` if busy, `422` if invalid |
| `GET /api/events` | SSE event stream; replays history; keepalive every 12s |
| `GET /api/config` | Max task length, default brief, project root |
| `/artifacts/*` | Evidence files |
| `/static/*` | Dashboard assets |

**Limits:** task length 3–1,400 characters; pace 0–4; one run at a time.

### 9.10 Extension message types

| Type | Direction | Purpose |
| --- | --- | --- |
| `state:get` | Side panel → worker | Read state |
| `settings:get` | Side panel → worker | Read settings |
| `settings:save` | Side panel → worker | Persist settings |
| `mission:run` | Side panel → worker | Full mission |
| `command:run` | Side panel → worker | Parse and run a command |
| `privacy:reject` | Side panel → worker | Reject consent on active tab |
| `price:capture` | Side panel → worker | Capture price only |
| `form:apply` | Side panel → worker | Apply stored capture |
| `form:autoFill` | Side panel → worker | Manual Google Form auto-fill |
| `state:reset` | Side panel → worker | Clear session |
| `aws:sync` | Side panel → worker | Sync last verified run |
| `tab:openTarget` | Side panel → worker | Open/focus target form |
| `tab:openDemo` | Side panel → worker | Open/focus demo storefront |
| `content:event` | Content → worker | Consent auto-rejection event |

### 9.11 Content-script commands

| Command | Purpose |
| --- | --- |
| `ping` | Confirm the content script is alive |
| `page:scan` | Return page, consent, tracker, and form state |
| `consent:reject` | Find and click the best rejection control |
| `price:extract` | Run the extractor ladder and return a capture |
| `form:prepare` | Check whether a fillable form is ready |
| `form:fill` | Fill the price/product/source/notes fields |
| `form:submit` | Submit and collect receipt/confirmation |
| `form:fillAndSubmit` | Convenience wrapper |

### 9.12 AWS API

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/runs` | Store a run summary |
| `GET` | `/runs` | List the 25 most recent runs |
| `GET` | `/runs/{runId}` | Fetch one run |
| `GET` | `/health` | Service health |

**Validation:** JSON object body; 48 KB maximum; task required, max 1,400 chars; safe `runId` pattern; optional bearer token.

---

## 10. Tech stack and repository map

### 10.1 Stack

| Layer | Technology | Version / note | Why |
| --- | --- | --- | --- |
| Language | Python | 3.10+ | Readable orchestration and testable skills |
| Browser automation | Playwright | `>=1.45` | Real browser actions, network interception, screenshots |
| Dashboard | FastAPI | `>=0.110` | Async SSE, typed request models, fast local server |
| Server | Uvicorn | `>=0.29` | Simple local serving |
| HTTP client | HTTPX | `>=0.27` | Voice / cloud integrations |
| Env | python-dotenv | `>=1.0` | Optional configuration |
| Tests | pytest | `>=8.0` | Fast, readable assertions |
| Extension | Vanilla JS / HTML / CSS | Manifest V3, Chrome 116+ | No build step, easy to load and inspect |
| Extension APIs | Side Panel, storage, tabs, scripting, declarativeNetRequest | Chrome 116+ | Native browser integration |
| Voice | ElevenLabs | Optional | Studio-quality STT/TTS |
| Voice fallback | Browser Speech APIs | Built-in | No key required |
| Cloud | AWS SAM / API Gateway / Lambda / DynamoDB | Python 3.12 | Optional run memory |
| Demo server | Python stdlib | No extra dependency | Offline reliability |

### 10.2 Repository map

```text
webx/
├── README.md
├── PRESENTATION_CONTEXT.md
├── pyproject.toml
├── requirements.txt
├── requirements-dev.txt
├── run_demo.sh
├── Makefile
├── webx/
│   ├── agent.py          Five-phase mission lifecycle
│   ├── browser.py        Playwright session, tracker blocking, screenshots
│   ├── skills.py         Consent, extraction, form fill, verification
│   ├── mission.py        Natural-language brief → bounded plan
│   ├── memory.py         Facts and handoffs
│   ├── events.py         Event bus + trace
│   ├── dashboard.py      FastAPI app, SSE, run lock
│   ├── dashboard/        Mission Control UI
│   ├── demo_server.py    Static demo server
│   ├── report.py         report.md + run.json
│   ├── voice.py          ElevenLabs / local audio
│   ├── llm.py            Optional vision fallback
│   ├── cloud.py          Optional AWS sync
│   └── config.py         Settings and environment
├── demo/
│   ├── shop/             Nimbus Supply Co. storefront
│   └── form/             Product Price Watch form
├── webx-extension/
│   ├── manifest.json
│   ├── background.js
│   ├── content.js
│   ├── rules/trackers.json
│   └── sidepanel/
├── scripts/
│   ├── happy_path.py     Standalone Playwright proof
│   └── generate_tts.py   ElevenLabs voice pack
├── tests/
│   ├── test_mission.py
│   ├── test_dashboard_api.py
│   └── test_demo_flow.py
├── docs/
│   ├── ARCHITECTURE.md
│   ├── HACKATHON.md
│   └── assets/
└── infra/
    ├── template.yaml
    ├── lambda/handler.py
    └── README.md
```

### 10.3 Commands

| Command | Purpose |
| --- | --- |
| `./run_demo.sh` | Start Mission Control and the demo server; opens browser |
| `python3 -m webx serve` | Start Mission Control |
| `python3 -m webx demo` | Headed agent in the terminal |
| `python3 -m webx demo --headless --slowmo 0 --pace 0 --no-narration` | Fast headless run |
| `python3 -m webx doctor` | Check dependencies, browser, optional keys |
| `python3 -m webx tts --dry-run` | Preview ElevenLabs lines |
| `python3 scripts/happy_path.py` | Standalone end-to-end flow |
| `python3 -m pytest -q` | Run the test suite |
| `make test` | Same as pytest |
| `cd infra && sam build && sam deploy --guided` | Deploy optional AWS stack |

### 10.4 Environment variables

| Variable | Purpose |
| --- | --- |
| `OPENAI_API_KEY` | OpenAI vision fallback |
| `ANTHROPIC_API_KEY` | Anthropic vision fallback |
| `ELEVENLABS_API_KEY` | ElevenLabs narration |
| `WEBX_COMPLETION_AUDIO` | Custom completion audio clip |
| `WEBX_CLOUD_URL` | AWS run-memory endpoint |
| `WEBX_CLOUD_TOKEN` | Optional bearer token |
| `WEBX_CHROME_PATH` | Explicit Chrome/Chromium binary |

**None of these are required for the core demo.**

---

## 11. Validation and evidence

### 11.1 Test suite: 10/10 passing

| Test file | Tests | What it proves |
| --- | ---: | --- |
| `tests/test_mission.py` | 7 | Brief parsing, URL assignment, intent detection, whitespace handling |
| `tests/test_dashboard_api.py` | 2 | Health/state/validation + a real headless dashboard run |
| `tests/test_demo_flow.py` | 1 | Full storefront → form flow, artifacts, memory, trace, receipt |
| **Total** | **10** | Core behavior is covered |

**Run command:**

```bash
python3 -m pytest -q
```

**Observed output:**

```text
..........
```

`10 passed` with `-q`.

**Browser-dependent tests skip automatically if Chrome/Chromium is unavailable.** That is a feature, not a hidden failure: the suite is honest about its environment.

### 11.2 End-to-end assertions

`test_headless_storefront_to_form_flow` asserts the exact outcome, not a screenshot:

| Assertion | Expected |
| --- | --- |
| `result["success"]` | `True` |
| `result["price"]` | `"$149.00"` |
| `result["price_value"]` | `149.0` |
| `result["product"]` | `"Ridgeline Field Lantern"` |
| `result["cookies_rejected"]` | `1` |
| `result["consent_method"]` | starts with `"dom:"` |
| `result["trackers_blocked"]` | `>= 3` |
| `result["tabs"]` | `2` |
| `result["form_submitted"]` | `True` |
| `result["final_url"]` | ends with `/form/` |
| `result["duration_seconds"]` | `> 0` |

**Artifacts asserted:**

- `report.md`, `run.json`, `trace.jsonl` exist.
- Report status is `SUCCESS`.
- Report contains `$149.00` and `Ridgeline Field Lantern`.
- Six screenshots exist and are larger than 10 KB.
- `run.json` has at least 10 events.
- `memory.json` has the consent, price, submitted, and status facts.
- One handoff exists: `storefront → research-form`, value `$149.00`.
- Trace phases include `open`, `privacy`, `extract`, `handoff`, `form`.
- The verify event has `form_submitted: true`, `filled_price: "$149.00"`, and receipt price `$149.00`.

### 11.3 Fresh local run

Generated for this pack with:

```bash
python3 -m webx demo --headless --slowmo 0 --pace 0 --no-narration
```

**Observed summary:**

```text
MISSION COMPLETE
price $149.00   ·   3 trackers blocked   ·   2 tabs orchestrated   ·   form recorded
artifacts/latest · 7.3s
```

**Outcome table:**

| Metric | Value |
| --- | --- |
| Product | Ridgeline Field Lantern |
| Price captured | `$149.00` |
| Consent banner | `dom:[data-webx-reject]` |
| Trackers blocked | `3` |
| Tabs orchestrated | `2` |
| Form submitted | `True` |
| Duration | `7.3s` |
| Events | `14` |
| Screenshots | `6` |

### 11.4 Live validation matrix

| Validation | Result | Evidence |
| --- | --- | --- |
| Live price extraction | `£51.77` from Books to Scrape | Live extension capture |
| Live consent rejection | Le Monde “Reject all cookies” matched and clicked | Live extension consent state |
| Google Form injection | `$149.00` placed in the short-answer field | `/tmp/opencode/webx-google-form-filled.png` |
| Google Form submission | “Your response has been recorded.” | `/tmp/opencode/webx-google-form-submitted.png` |
| Fuzzy consent | `Necessary Only` matched in a synthetic banner | Extension fuzzy test |
| Background harness | Message routing and state updates passed | Mocked service-worker harness |
| Syntax checks | Passed | Extension JS syntax validation |
| Automated tests | 10/10 | `pytest -q` |

**What the live matrix proves:** the extension is not a local-only mock. It can operate on live pages and a real Google Form.

**What it does not prove:** universal compatibility with every consent banner, form, or site.

### 11.5 Evidence inventory

| Asset | Dimensions | Use |
| --- | --- | --- |
| `docs/assets/dashboard.png` | 1440×1369 | Hero dashboard / full Mission Control |
| `docs/assets/storefront.png` | 1440×900 | Problem slide / consent banner |
| `docs/assets/confirmation.png` | 1440×900 | Receipt / verified action |
| `artifacts/latest/01-storefront-loaded.png` | viewport | Open phase |
| `artifacts/latest/02-cookies-rejected.png` | viewport | Privacy phase |
| `artifacts/latest/03-price-captured.png` | viewport | Extract phase |
| `artifacts/latest/04-research-tab-ready.png` | viewport | Handoff |
| `artifacts/latest/05-form-populated.png` | viewport | Fill |
| `artifacts/latest/06-submission-verified.png` | viewport | Verify |
| `/tmp/opencode/webx-google-form-filled.png` | 1280×900 | Live Google Form fill |
| `/tmp/opencode/webx-google-form-submitted.png` | 1280×900 | Live Google Form confirmation |

**Freeze the live evidence before it disappears:**

```bash
mkdir -p docs/assets/live
cp /tmp/opencode/webx-google-form-filled.png docs/assets/live/google-form-filled.png
cp /tmp/opencode/webx-google-form-submitted.png docs/assets/live/google-form-submitted.png
```

**Freeze the successful local run:**

```bash
cp -r artifacts/latest artifacts/backup
```

### 11.6 What is proven vs not proven

| Claim | Status | Evidence |
| --- | --- | --- |
| Local flow works end-to-end | **Proven** | Fresh run + test |
| Price, consent, handoff, receipt are real | **Proven** | Assertions + artifacts |
| Extension works on live pages | **Validated on specific sites** | Books to Scrape, Le Monde, Google Forms |
| Google Form submission is real | **Proven** | Confirmation screenshot |
| Works on every website | **Not claimed** | Fallback ladder, honest scope |
| Production-ready security | **Not claimed** | Hackathon-complete, not certified |
| Blocks all trackers | **Not claimed** | Matching rules + declared-node count |
| Handles every consent banner | **Not claimed** | Common selectors + fuzzy pass |
| Scales to many users | **Designed for, not deployed** | Optional AWS path |

---

## 12. Security, privacy, and limitations

### 12.1 Extension permissions

| Permission | Reason |
| --- | --- |
| `sidePanel` | Host the agent UI |
| `storage` | Session state and local settings |
| `tabs` | Find the active product page and target form tab |
| `scripting` | Inject the content script into tabs opened before install |
| `activeTab` | Act on the current tab after a user action |
| `declarativeNetRequest` | Apply static tracker rules |
| `<all_urls>` | Run the sentinel on live product pages and attach to the target form |

The content script declares `all_frames` so consent forms rendered inside CMP iframes can dismiss themselves. Only the top frame answers agent commands.

### 12.2 Data boundary

| Data | Default location | Leaves machine? |
| --- | --- | --- |
| Page content | Browser tab | No |
| Captured price/product | `chrome.storage.session` / local memory | No, unless cloud sync is enabled |
| Form values | Target page | No |
| Settings / API keys | `chrome.storage.local` | No |
| Run summary | Local artifacts | Only if AWS sync is enabled |
| Screenshots | Local artifacts | Not uploaded by the agent |
| Voice audio | ElevenLabs request if key configured | Only when the operator records with ElevenLabs |

**Key sentence:** “Local-first means local by default. Cloud is opt-in, compact, and fail-soft.”

### 12.3 Threat model

| Threat | Mitigation | Residual risk |
| --- | --- | --- |
| Agent clicks “Accept all” | Reject scoring; verified consent state | Unusual CMPs may need a selector |
| Tracker loads before consent | Network-layer abort; DNR rules | Dynamically injected trackers may evade counts |
| Clipboard leakage | Explicit memory handoff | Local storage is still local data |
| Form claims success falsely | Read-back + receipt + `/formResponse` | A site could render misleading confirmation text |
| Malicious page sends control messages | Origin checks: control only from side panel | Compromised extension context is out of scope |
| Cloud endpoint leak | Optional token; compact payload | Endpoint security is deployment-specific |
| API key exposure | Keys stored locally; never sent to content scripts or logs | Extension profile compromise is out of scope |
| Runaway automation | Single-run lock; bounded phases; no purchases/auth | Human approval gates are roadmap |

### 12.4 Limitations and non-goals

**Explicit non-goals for the recorded demo:**

- Arbitrary shopping.
- Logins and authentication.
- Payments.
- CAPTCHA solving.
- Fully autonomous planning.
- General-purpose web navigation.

**Technical limits:**

- Consent: common selectors, CMP frames, fuzzy text; shadow-DOM-only CMPs may need a selector addition.
- Price: layered extractors; pages with no visible or structured price fail honestly.
- Forms: standard inputs/textareas + Google Forms short-answer; no canvas forms or cross-origin form iframes.
- Trackers: matching rules, not a full content blocker.
- Google Forms: the extension fills the first short-answer field; it is not a general form-structure parser.
- Cloud: optional and best-effort; not a multi-tenant production service.

**Scope sentence for the deck:**

> “Webx is deliberately narrow. It does five things, and it proves all five. That is the point.”

### 12.5 Failure behavior

| Failure | Behavior |
| --- | --- |
| No price found | Mission stops with a clear error; no fake success |
| Consent banner won’t close | Local hide + blocker recorded |
| Target form doesn’t load | Error with the target URL and a retry path |
| Field rejects the value | Fill fails; no submit |
| No confirmation | Verify fails; mission is not complete |
| Cloud sync fails | Mission remains complete; `Cloud offline — local memory kept` |
| ElevenLabs fails | Falls back to browser voice or text |
| Vision model missing | DOM ladder continues; happy path never depends on it |

---

## 13. Performance and metrics

### 13.1 Measured numbers

| Metric | Value | Context |
| --- | ---: | --- |
| Headless local run | **7.3s** | Fresh run, pacing disabled |
| Headless range | **7–10s** | Documented on a laptop |
| Headed dashboard run | **~20–30s** | Intentional `slow_mo` + narration pauses |
| Dashboard screenshot run | **17.4s** | Headed/recorded run shown in `dashboard.png` |
| Trackers blocked | **3** | Local demo |
| Tabs orchestrated | **2** | Storefront + form |
| Screenshots per run | **6** | Evidence package |
| Events in fresh run | **14** | Trace + report |
| Tests | **10/10** | 7 parsing + 2 dashboard + 1 e2e |
| Live price check | **£51.77** | Books to Scrape |
| Core API keys required | **0** | Local demo |

**Do not mix the 7.3s and 17.4s numbers without context.** One is a headless run with pacing disabled; the other is the recorded dashboard run with human-paced motion. Both are honest; they measure different modes.

### 13.2 Fresh run timing breakdown

| Time | Event |
| ---: | --- |
| +0.0s | Webx online |
| +0.0s | Mission brief accepted |
| +1.7s | Opening the storefront |
| +3.2s | Storefront loaded |
| +3.2s | Scanning for consent overlays |
| +4.1s | Consent rejected; 3 trackers blocked |
| +4.1s | Locating the first product |
| +5.2s | Captured `$149.00` |
| +5.2s | Opening the research form |
| +5.9s | Cross-tab handoff complete |
| +5.9s | Typing the captured price |
| +6.7s | Form populated from memory |
| +7.3s | Form submitted and verified |
| +7.3s | Evidence package written |

### 13.3 Cost

- **Local demo:** zero marginal API cost.
- **Voice:** optional ElevenLabs usage; browser speech is free.
- **Vision:** optional OpenAI/Anthropic usage; not on the critical path.
- **AWS:** pay-per-request; DynamoDB on-demand; Lambda 256 MB / 10s; optional.
- **Tests:** local Chrome/Chromium; no cloud required.

### 13.4 What to show

**Show:** 7.3s, 3 trackers, 2 tabs, `$149.00`, 10/10 tests, 6 screenshots, 0 API keys.

**Avoid:** “instant”, “real-time at scale”, “production latency”, or any benchmark we did not run.

---

## 14. Competitive landscape and why Webx wins

### 14.1 The comparison that matters

| Dimension | Typical agent demo | Webx |
| --- | --- | --- |
| **Success claim** | Chat transcript says “done” | Browser action + receipt + trace |
| **Consent** | Ignores or accepts the banner | Rejects it, verifies state, blocks matching trackers |
| **Context** | Copies values between tabs | Explicit cross-tab memory + handoff record |
| **Dependency** | Cloud LLM on the critical path | Deterministic local runbook; vision optional |
| **Evidence** | Screenshot or nothing | Report, run.json, trace.jsonl, memory.json, six screenshots |
| **Resilience** | One selector, one chance | Layered fallbacks + last-resort intervention |
| **Privacy** | Policy page | Network-layer enforcement |
| **Scope** | “Anything” | Five verified phases, honestly bounded |
| **Live proof** | Local only | Chrome extension + live Google Form response |
| **Stage reliability** | Conference Wi-Fi | Offline local demo + optional cloud |

### 14.2 Judging map

| Criterion | Where to point |
| --- | --- |
| **Technical execution** | Real Playwright actions, network interception, layered selectors, verification, 10 tests |
| **Demo quality** | One-click mission, live SSE trace, voice, visible browser, six screenshots, receipt |
| **Originality** | Privacy-first agent behavior + explicit cross-tab handoffs + audit evidence |
| **Real-world impact** | Consent fatigue, repeated research entry, multi-tab workflows, auditable automation |
| **Completeness** | CLI, dashboard, extension, tests, docs, optional voice, optional AWS, honest scope |
| **Feasibility** | Runs offline on a laptop; no paid API required; clear extension path |

### 14.3 Why this wins

**1. It solves the unglamorous part.**  
Everyone wants to demo the magic moment. Webx demos the part before the magic: refusing the dark pattern, finding the real value, carrying it across tabs, and proving the submit.

**2. It makes trust visible.**  
The receipt, trace, and screenshots are not a reporting afterthought. They are the product’s answer to the category’s biggest weakness.

**3. It is honest about autonomy.**  
A bounded runbook is more credible than a fake general agent. The deck should wear that constraint as a badge.

**4. It has two real surfaces.**  
The Python Mission Control is the inspectable reference. The Chrome extension is the product you can load today. That combination is rare in a hackathon.

**5. It survives the stage.**  
Offline demo, deterministic selectors, fallback ladders, pre-recorded evidence, and a headless mode. The demo is engineered, not hoped for.

### 14.4 The bold positioning

> **“The best project in the world at the part everyone skips.”**

Use it on the comparison slide, then immediately show the receipt. The line is strongest when it is followed by evidence, not adjectives.

### 14.5 The moat

The moat is not a single selector or a prompt. It is the **verification layer**:

- A shared event contract.
- A habit of reading back every value.
- A privacy sentinel that acts before the task.
- An evidence package that makes the run auditable.
- A bounded runbook that can swap in a smarter planner without losing trust.

That is the foundation that gets stronger as models get better.

<!-- WEBX_APPEND -->

