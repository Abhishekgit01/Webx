#!/usr/bin/env python3
"""Download ConwayResearch/Underdog-Woof (40.6 MB pure-NumPy CPU TTS) into models/underdog-woof."""

from __future__ import annotations

import os
from pathlib import Path

from huggingface_hub import snapshot_download

ROOT = Path(__file__).resolve().parent.parent
TARGET_DIR = Path(os.getenv("WEBX_WOOF_DIR") or (ROOT / "models" / "underdog-woof"))


def main() -> int:
    TARGET_DIR.mkdir(parents=True, exist_ok=True)
    path = snapshot_download("ConwayResearch/Underdog-Woof", local_dir=str(TARGET_DIR))
    print(f"Downloaded Underdog-Woof to: {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
