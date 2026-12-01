#!/usr/bin/env python3
"""Sync webx/data/scam_rules.json into webx-extension/data/scam_rules.json and scam_rules_data.js."""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "webx" / "data" / "scam_rules.json"
DST_JSON = ROOT / "webx-extension" / "data" / "scam_rules.json"
DST_JS = ROOT / "webx-extension" / "scam_rules_data.js"


def sync() -> None:
    raw = SRC.read_text(encoding="utf-8")
    data = json.loads(raw)
    DST_JSON.parent.mkdir(parents=True, exist_ok=True)
    DST_JSON.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    DST_JS.write_text(
        "// Auto-generated from webx/data/scam_rules.json by scripts/sync_scam_rules.py\n"
        f"(function (root) {{ root.__webxScamRules = {json.dumps(data, ensure_ascii=False)}; }})(typeof window !== 'undefined' ? window : globalThis);\n",
        encoding="utf-8",
    )
    print(f"Synced {SRC} -> {DST_JSON} and {DST_JS}")


if __name__ == "__main__":
    sync()
