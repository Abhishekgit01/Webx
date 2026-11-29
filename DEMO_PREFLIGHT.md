# Webx Demo Preflight & Stage Runbook

## 1. Exact Terminal Startup Commands
```bash
# Terminal 1: Start unified local bridge (Ollama + Underdog Woof Juno/Mira + Whisper)
cd /home/abhi/Projects/webx
python3 scripts/start_bridge.py

# Terminal 2: Run 1-command stage warmup & readiness check
python3 scripts/warmup_demo.py
```

Reload the unpacked extension in `brave://extensions` (`webx-extension/`) before stepping on stage.

## 2. Keyboard Shortcuts (Brave)
| Shortcut | Action |
|---|---|
| `Ctrl+Shift+Y` (`Cmd+Shift+Y` on Mac) | Open Webx Side Panel |
| `Alt+Shift+V` | Toggle Voice Mic (Local Whisper STT) |
| `Alt+Shift+E` | Toggle Cursor Explain / X-Ray |
| `Alt+Shift+S` | Toggle Circle-to-Search Lasso |

## 3. Core Stage Flow
1. **Circle-to-Search:** Press `Alt+Shift+S` (or click Circle-to-Search), circle an item/label, ask a follow-up, or click **Visual Explain** to hand off to Juno & Mira.
2. **Live Visual Explainer ("Show & Tell"):** Type `"What is a black hole?"` or `"Explain binary trees"` in the command dock -> drag the interactive slider, click numbered hotspot pins, and play Juno & Mira's walkthrough.
3. **Smart Tab Organizer & 2-Voice Briefing:** Click **Organize tabs** (native Chrome Tab Groups + duplicate cleaner) or **Brief open tabs** (Juno + Mira podcast summary with clickable tab sync).
4. **Webx Canvas (Declarative Generative UI):** Click **Generate mini-app** or type `"build a calculator"` -> live slider + persistent checklist + **Expand** to `workspace.html`.
5. **Zero-Trust Vault, Skills & Signed Receipt:** Fill forms via Vault, replay self-healing Skills, and export `receipt.json` to verify green in `verify.html` (and red on 1-byte tamper).

## 4. Fallback Moves if Venue Wi-Fi Drops
- **Local Bridge & Voice:** `gemma3:4b` (Ollama), `Underdog Woof` (`Juno` & `Mira`), and `Whisper` (`whisper.cpp`) all run **100% locally**—zero cloud APIs required.
- **Visual Explainer offline:** Built-in deterministic presets (`black_hole`, `tree_graph`, `cycle_flow`, `layers`) render full animated SVG diagrams, interactive sliders, hotspots, and Juno/Mira audio even without Wikipedia/NASA image fetch.
- **Canvas & Briefing offline:** Deterministic client & bridge fallbacks build working mini-apps and 4-turn Juno/Mira briefings from open tab text immediately.
