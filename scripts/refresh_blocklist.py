#!/usr/bin/env python3
"""User-run-only phishing blocklist refresher for Scam Shield.

Fetches the free OpenPhish community feed (https://openphish.com/feed.txt)
and caches it locally at webx/data/phish_blocklist.txt with a timestamp.
"""

from __future__ import annotations

import json
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BLOCKLIST_PATH = ROOT / "webx" / "data" / "phish_blocklist.txt"
META_PATH = ROOT / "webx" / "data" / "phish_blocklist.meta.json"
OPENPHISH_FEED_URL = "https://openphish.com/feed.txt"


def main() -> int:
    print("OpenPhish Community Feed Usage Terms:")
    print("  - Free community feed is for non-commercial / research / personal protection use.")
    print("  - Do not redistribute or exceed reasonable polling intervals.")
    print(f"Fetching {OPENPHISH_FEED_URL} ...")

    req = urllib.request.Request(
        OPENPHISH_FEED_URL,
        headers={"User-Agent": "Webx-ScamShield/1.0 (local-first research)"},
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        text = resp.read().decode("utf-8", errors="replace")

    urls = [line.strip() for line in text.splitlines() if line.strip().startswith(("http://", "https://"))]
    BLOCKLIST_PATH.parent.mkdir(parents=True, exist_ok=True)
    BLOCKLIST_PATH.write_text("\n".join(urls) + "\n", encoding="utf-8")

    ts = datetime.now(timezone.utc).isoformat()
    META_PATH.write_text(
        json.dumps({"source": OPENPHISH_FEED_URL, "fetched_at": ts, "count": len(urls)}, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"Saved {len(urls)} entries to {BLOCKLIST_PATH} (fetched_at={ts})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
