#!/usr/bin/env python3
"""Generate MV3 declarativeNetRequest rules from DuckDuckGo Tracker Radar.

Source: https://github.com/duckduckgo/tracker-blocklists (web/tds.json)
License: CC BY-NC-SA 4.0 (non-commercial, share-alike).

Filters for domains whose default action is "block", orders by prevalence
descending, and caps well within Chrome's MAX_NUMBER_OF_STATIC_RULES (30,000)
so extension load remains instant. Preserves the local demo /shop/track/ rule.
"""

from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import httpx

REPO = "duckduckgo/tracker-blocklists"
BRANCH = "main"
MAX_DNR_RULES = 5000  # Well below Chrome MV3 MAX_NUMBER_OF_STATIC_RULES (30,000)
RESOURCE_TYPES = ["script", "image", "xmlhttprequest", "sub_frame", "ping", "other"]

ROOT = Path(__file__).resolve().parent.parent
RULES_PATH = ROOT / "webx-extension" / "rules" / "trackers.json"
ENTITIES_PATH = ROOT / "webx-extension" / "rules" / "tracker_entities.json"


def main() -> int:
    headers = {"User-Agent": "Webx-TrackerSync/0.1 (+https://github.com/Abhishekgit01/Webx)"}
    with httpx.Client(headers=headers, timeout=45.0, follow_redirects=True) as client:
        commit_resp = client.get(f"https://api.github.com/repos/{REPO}/commits/{BRANCH}")
        commit_resp.raise_for_status()
        sha = commit_resp.json()["sha"]

        tds_url = f"https://raw.githubusercontent.com/{REPO}/{sha}/web/v6/extension-mv3-tds.json"
        tds_resp = client.get(tds_url)
        tds_resp.raise_for_status()
        tds = tds_resp.json()

    trackers = tds.get("trackers", {})
    block_entries: list[tuple[float, str, str, list[str]]] = []
    for domain, info in trackers.items():
        if not isinstance(info, dict):
            continue
        if info.get("default") != "block":
            continue
        prevalence = float(info.get("prevalence") or 0.0)
        owner = (info.get("owner") or {}).get("displayName") or (info.get("owner") or {}).get("name") or "Unknown"
        categories = info.get("categories") or []
        block_entries.append((prevalence, domain.lower().strip("."), owner, categories))

    # Highest prevalence first
    block_entries.sort(key=lambda item: (-item[0], item[1]))
    capped = block_entries[: MAX_DNR_RULES - 1]  # reserve id=1 for local /shop/track/

    dnr_rules = [
        {
            "id": 1,
            "priority": 1,
            "action": {"type": "block"},
            "condition": {
                "urlFilter": "/shop/track/",
                "resourceTypes": RESOURCE_TYPES,
            },
        }
    ]
    domain_entities: dict[str, dict] = {}
    for idx, (prevalence, domain, owner, categories) in enumerate(capped, start=2):
        dnr_rules.append(
            {
                "id": idx,
                "priority": 1,
                "action": {"type": "block"},
                "condition": {
                    "urlFilter": f"||{domain}^",
                    "resourceTypes": RESOURCE_TYPES,
                },
            }
        )
        domain_entities[domain] = {
            "owner": owner,
            "prevalence": round(prevalence, 6),
            "categories": categories,
        }

    RULES_PATH.parent.mkdir(parents=True, exist_ok=True)
    RULES_PATH.write_text(json.dumps(dnr_rules, separators=(",", ":")), encoding="utf-8")

    entities_doc = {
        "source": f"https://github.com/{REPO}",
        "commit_sha": sha,
        "license": "CC-BY-NC-SA-4.0",
        "rule_count": len(dnr_rules),
        "total_block_domains_in_tds": len(block_entries),
        "synced_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "domains": domain_entities,
    }
    ENTITIES_PATH.write_text(json.dumps(entities_doc, separators=(",", ":")), encoding="utf-8")
    print(f"Pinned {REPO} @ {sha[:12]} — wrote {len(dnr_rules)} DNR rules (of {len(block_entries)} block domains)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
