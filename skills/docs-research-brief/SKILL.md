---
name: docs-research-brief
description: Search Wikipedia, MDN, or Python docs for a topic and open the matching reference article with deterministic heading and body-length verification.
---

# Docs & Wiki Deep-Dive

## Steps
1. `search(topic)` — submit `topic` in the documentation search box.
2. `open_article(topic)` — open the matching article (or accept direct redirect) and verify `h1` matches `topic` tokens with body > 200 characters.

## Deterministic Verification & PolicyGate
- Read-only research across `en.wikipedia.org`, `developer.mozilla.org`, and `docs.python.org`.
- Blocks `edit`, `delete`, `login`, `submit`, `pay`; signs chained Ed25519 receipts.
