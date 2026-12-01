---
name: video-search-play
description: Search YouTube for a query, skip sponsored/ad video slots, and open the top organic video result with deterministic watch/player verification.
---

# Video Search & Play

## Steps
1. `search(query)` — locate search box, submit `query`, verify video result cards loaded.
2. `open_video(query)` — skip `ytd-ad-slot-renderer` and `"Sponsored"` badges; open top organic video (`a#video-title` / `/watch` / `/shorts`).

## Deterministic Verification & PolicyGate
- Confirms URL matches `/watch` or `/shorts` and `<video>` / player element is present.
- Scoped to `youtube.com` (`read_snapshot`, `search`, `open_video`), `piiFields: []`, Ed25519-signed receipts.
