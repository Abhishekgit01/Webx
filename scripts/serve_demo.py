"""Serve demo/ and verify.html locally on http://127.0.0.1:8767 for Airplane-Mode stage demos."""

from __future__ import annotations

import argparse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent.parent
DEMO_DIR = ROOT / "demo"


class DemoHandler(SimpleHTTPRequestHandler):
    def translate_path(self, path: str) -> str:
        clean = path.split("?", 1)[0].split("#", 1)[0]
        if clean in ("/", "/gauntlet.html"):
            return str(DEMO_DIR / "gauntlet.html")
        if clean == "/verify.html":
            return str(ROOT / "verify.html")
        rel = clean.lstrip("/")
        candidate = DEMO_DIR / rel
        if candidate.exists():
            return str(candidate)
        return str(ROOT / rel)

    def log_message(self, format: str, *args) -> None:
        return


def main() -> int:
    parser = argparse.ArgumentParser(description="Serve Webx Hostile Web Arena & verify.html locally.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8767)
    args = parser.parse_args()

    server = ThreadingHTTPServer((args.host, args.port), DemoHandler)
    print(f"Webx Stage Arena running at http://{args.host}:{args.port}/gauntlet.html (verify: /verify.html)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down Stage Arena server.")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
