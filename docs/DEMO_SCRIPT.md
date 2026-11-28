# Webx — Live Demo Script & Pitch Guide

> **wHACKiest 2026 · Track 02: Beyond the Browser**  
> *Webx is the trust layer for browser agents: it rejects dark patterns, blocks trackers, moves values across tabs through explicit memory, and proves the result with a verified receipt.*

---

## 30-Second Pitch
> “Every AI agent demo shows a chatbot claiming it booked your flight. The hard part isn't the chat—it's the web itself: cookie banners built to trick you, trackers loading behind your back, and values stranded across tabs. **Webx** is a local-first browser worker that rejects non-essential tracking with Consent-O-Matic & DuckDuckGo Tracker Radar rules, compares prices across tabs through explicit agent memory instead of the clipboard, and proves form submission with a verified receipt—plus spoken receipts for accessibility.”

---

## 3-Minute Live Demo Flow
1. **0:00–0:25 | The Hook & Chrome Extension:**
   - Press `Ctrl + Shift + Y` to open the Webx side panel.
   - Show that zero API keys are required for the core flow; ElevenLabs and AWS run history are optional and fail-soft.
2. **0:25–1:15 | Real-Site Privacy & Price Comparison:**
   - Click **Compare prices** (or open two Books to Scrape tabs: `£51.77` vs `£53.74`).
   - Point out the Privacy Sentinel: Consent-O-Matic rules + generic fallback reject banners, while DuckDuckGo Tracker Radar DNR rules block trackers and group them by owner (e.g., Google).
   - Highlight the lowest price (`£51.77`) automatically selected as `BEST`.
3. **1:15–1:55 | Cross-Tab Handoff & Verified Google Form Submission:**
   - Click **Fill form** (or **Run mission** on a live product page like IKEA FADO `$29.99`).
   - Webx transfers the captured price via `chrome.storage.session`, fills the target Google Form (`price 1 *`), submits it, and verifies confirmation.
   - Click **Play receipt** or **Read summary** to demonstrate the spoken accessibility summary.
4. **1:55–2:35 | Python Mission Control & Benchmark Proof:**
   - Switch to Mission Control (`./run_demo.sh --no-open --port 8010`) and show the 7.3s deterministic local run, live SSE trace, `report.md`, and 6 screenshots.
   - Cite our honest 20-site benchmark (`benchmarks/results.md`): **7/8 (88%)** product extraction (7/7 excluding `robots.txt`-disallowed), **5/5** control pages clean.
5. **2:35–3:00 | Close:**
   - *"Webx isn't pretending a prompt is a product. It's the verifiable trust layer—refusing dark patterns, proving its own work, and leaving evidence behind."*

---

## Judge Q&A Cheat Sheet
- **Is this AI or a script?**  
  It's a bounded agent with mission parsing, tiered deterministic rules (Consent-O-Matic + JSON-LD/microdata/DOM ladders), state verification, and an optional compact-snapshot LLM fallback (OpenAI/Anthropic/Ollama). Keeping the LLM off the critical path makes runs fast, auditable, and reliable.
- **What about logins, payments, and CAPTCHAs?**  
  Explicitly out of scope. Webx stays on cooperative public sites, respects `robots.txt`, and avoids stealth evasion—human approval gates and secret isolation are the roadmap built on top of this verification layer.
- **Why DuckDuckGo Tracker Radar & Consent-O-Matic?**  
  Instead of inventing 5 brittle selectors, we bundled 203 Consent-O-Matic CMP rules (MIT) and DuckDuckGo's MV3 Tracker Radar blocklist (CC BY-NC-SA 4.0) with owner attribution, documented in `THIRD_PARTY.md`.
