#!/usr/bin/env python3
"""Sync Consent-O-Matic CMP rules into webx-extension/rules/consent/.

Fetches rules from https://github.com/cavi-au/Consent-O-Matic, pins the
commit SHA in metadata.json, and writes a compact bundled rules.json for
zero-build-step MV3 extension + Python/Playwright reuse.
"""

from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import httpx

REPO = "cavi-au/Consent-O-Matic"
BRANCH = "master"
ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "webx-extension" / "rules" / "consent"


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    headers = {"User-Agent": "Webx-RuleSync/0.1 (+https://github.com/Abhishekgit01/Webx)"}

    with httpx.Client(headers=headers, timeout=30.0, follow_redirects=True) as client:
        commit_resp = client.get(f"https://api.github.com/repos/{REPO}/commits/{BRANCH}")
        commit_resp.raise_for_status()
        sha = commit_resp.json()["sha"]

        tree_resp = client.get(
            f"https://api.github.com/repos/{REPO}/git/trees/{sha}",
            params={"recursive": "1"},
        )
        tree_resp.raise_for_status()
        tree = tree_resp.json().get("tree", [])

        rule_paths = [
            item["path"]
            for item in tree
            if item.get("type") == "blob"
            and item.get("path", "").startswith("rules/")
            and item.get("path", "").endswith(".json")
        ]
        print(f"Pinned {REPO} @ {sha[:12]} — found {len(rule_paths)} rule files")

        # Fetch the rules-list.json if present, or individual rule files via raw.githubusercontent
        bundled: dict[str, dict] = {}
        raw_base = f"https://raw.githubusercontent.com/{REPO}/{sha}"
        # Prefer rules/rules-list.json if it exists in the repo, else fetch individual files
        list_resp = client.get(f"{raw_base}/rules/rules-list.json")
        if list_resp.status_code == 200:
            data = list_resp.json()
            if isinstance(data, dict):
                bundled = data
        if not bundled:
            for rel_path in rule_paths:
                name = Path(rel_path).stem
                if name == "rules-list":
                    continue
                r = client.get(f"{raw_base}/{rel_path}")
                if r.status_code == 200:
                    try:
                        parsed = r.json()
                        if isinstance(parsed, dict):
                            for k, v in parsed.items():
                                if k != "$schema" and isinstance(v, dict):
                                    bundled[k] = v
                    except Exception:
                        continue

        # Normalize: keep only entries that have detectors and methods
        cleaned = {
            cmp_name: rule
            for cmp_name, rule in bundled.items()
            if isinstance(rule, dict) and ("detectors" in rule or "methods" in rule)
        }

        (OUT_DIR / "rules.json").write_text(json.dumps(cleaned, separators=(",", ":")), encoding="utf-8")
        meta = {
            "source": f"https://github.com/{REPO}",
            "commit_sha": sha,
            "license": "MIT",
            "rule_count": len(cleaned),
            "synced_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        }
        (OUT_DIR / "metadata.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
        print(f"Wrote {len(cleaned)} CMP rules to {OUT_DIR / 'rules.json'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
