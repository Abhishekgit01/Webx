# Third-Party Notices and Licenses

Webx bundles and converts the following third-party rule sets. Commit SHAs are pinned by the sync scripts in `scripts/`.

---

## 1. Consent-O-Matic CMP Rules
- **Source:** https://github.com/cavi-au/Consent-O-Matic
- **Pinned Commit SHA:** `8ca8500d2643` (see `webx-extension/rules/consent/metadata.json`)
- **License:** **MIT License**
- **Copyright:** Copyright (c) 2019–2022 Janus Bager Kristensen and Rolf Bagge, CAVI - Center for Advanced Visualization and Interaction, Aarhus University
- **Files:** `webx-extension/rules/consent/rules.json`, `webx-extension/rules/consent/metadata.json`
- **Usage:** Used as Tier 1 CMP detection and privacy-preserving consent rejection in both `webx-extension/content.js` and `webx/skills.py`.

---

## 2. DuckDuckGo Tracker Radar Blocklist
- **Source:** https://github.com/duckduckgo/tracker-blocklists (`web/v6/extension-mv3-tds.json`)
- **Pinned Commit SHA:** `0114ce9bb23b` (see `webx-extension/rules/tracker_entities.json`)
- **License:** **Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International (`CC BY-NC-SA 4.0`)**
- **⚠️ Commercial & Share-Alike Notice:**
  - **NonCommercial (`NC`):** The DuckDuckGo Tracker Radar blocklist data (`webx-extension/rules/trackers.json` and `webx-extension/rules/tracker_entities.json`) may **not** be used for commercial purposes without separate permission from DuckDuckGo.
  - **ShareAlike (`SA`):** Adaptations or derivative blocklists generated from this data must be distributed under `CC BY-NC-SA 4.0`.
- **Files:** `webx-extension/rules/trackers.json`, `webx-extension/rules/tracker_entities.json`
- **Usage:** Converted into Chrome MV3 `declarativeNetRequest` static block rules (filtered to `default == "block"`, ordered by prevalence, capped within Chrome's static-rule limits) and domain-to-owner entity mapping for both the extension and Python Playwright route blocking (`webx/browser.py`).

---

## 3. Local CPU TTS (`woof_local` & `piper_local`)
- **Underdog Woof (`woof_local`):** https://huggingface.co/ConwayResearch/Underdog-Woof
  - **License:** **`Underdog Non-Commercial License 1.0`** (non-commercial with attribution).
  - **Attribution:** Side panel displays `"Voice by Underdog Woof"` whenever `woof_local` is active.
  - **Commercial Alternative:** For commercial deployments, disable `woof_local` in `providers.yaml` and switch to `kokoro_local` (Apache-2.0) or `elevenlabs` (cloud opt-in).
- **Piper (`piper_local` / `espeak-ng`):** https://github.com/rhasspy/piper (optional CLI fallback in `webx/providers/tts_adapters.py`)
  - **License Note:** Piper bundles/invokes **`espeak-ng`** (`GPL-3.0`). Piper is **not** bundled in this repository and is invoked only as an optional external CLI if installed by the user. `kokoro-onnx` (Apache-2.0 / MIT weights) is the preferred commercial-safe local CPU TTS fallback.

---

## 4. Tier E Extraction & Parsing Libraries
| Library | Version | License | What It Does and Why |
| :--- | :---: | :---: | :--- |
| `selectolax` | `1.0.2` | **MIT** | Fast C-backed (Modest/Lexbor) HTML parser for `extract_product_with_selectolax()` and fallback main-content extraction without full DOM overhead. |
| `price-parser` | `0.5.1` | **BSD-3-Clause** | Normalizes messy multi-currency strings (`£51.77`, `$1,249.50`, `USD 29.99`) into clean numeric values and currency symbols inside `webx/extraction.py`. |
| `trafilatura` | `2.4.0` | **Apache-2.0** | Extracts clean main-article markdown for Task Mode (`extract_main_content()`), stripping nav/footer boilerplate. |

### Honest Limitations (Tier E)
- **No stealth / anti-bot:** Scrapling's `StealthyFetcher` and Crawl4AI stealth modes are intentionally excluded. Sites returning `403`/CAPTCHA or disallowing via `robots.txt` are reported as blocked.
- **WCXB benchmark:** Not cloned locally in this 24-hour sprint; content extraction was verified on local article/HTML fixtures and live-site benchmarks (`benchmarks/results.md`).
- **Accessibility healer:** Infers `aria-label` from `title`, `placeholder`, `name`, `<svg><title>`, `img[alt]`, and adjacent text; icon-only buttons with zero metadata remain unlabeled.
