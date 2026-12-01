#!/usr/bin/env python3
"""wHACKiest Intelligent Commit Classifier.

Classifies staged Git changes into one of the 9 wHACKiest commit prefixes
using local Ollama (primary) with a deterministic heuristic fallback.
Reusable across any Git repository.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

PREFIX_DESCRIPTIONS: dict[str, str] = {
    "whack": "New features",
    "unbreak": "Bug fixes",
    "polish": "UI/UX improvements",
    "brainwave": "AI/ML implementations",
    "experiment": "Experiments and prototypes",
    "blueprint": "Architecture and refactoring",
    "scribble": "Documentation",
    "tune": "Performance improvements",
    "checkpoint": "Testing and validation",
}

VALID_PREFIXES: tuple[str, ...] = tuple(PREFIX_DESCRIPTIONS.keys())

VALID_COMMIT_RE = re.compile(
    r"^(whack|unbreak|polish|brainwave|experiment|blueprint|scribble|tune|checkpoint): .+"
)
MERGE_OR_REVERT_RE = re.compile(r"^(Merge |Revert \"|Revert |fixup! |squash! )")

DEFAULT_BRIDGE_URL = "http://127.0.0.1:8766/whackiest/classify"
DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434/api/chat"
DEFAULT_OLLAMA_MODEL = "bonsai-2:4b"
MAX_DIFF_BYTES = 8192


def _run_git(args: list[str], repo_dir: str = ".") -> str:
    """Run a git command in repo_dir and return stdout."""
    proc = subprocess.run(
        ["git", *args],
        cwd=repo_dir,
        capture_output=True,
        text=True,
        check=False,
    )
    return proc.stdout or ""


def get_staged_diff(repo_dir: str = ".", max_bytes: int = MAX_DIFF_BYTES) -> dict[str, Any]:
    """Collect staged stat, name-status, file list, and truncated diff."""
    stat = _run_git(["diff", "--cached", "--stat"], repo_dir=repo_dir).strip()
    name_status = _run_git(["diff", "--cached", "--name-status"], repo_dir=repo_dir).strip()
    raw_diff = _run_git(["diff", "--cached"], repo_dir=repo_dir)

    files: list[str] = []
    added_files: list[str] = []
    for line in name_status.splitlines():
        parts = line.split("\t")
        if len(parts) >= 2:
            status = parts[0].strip()
            path = parts[-1].strip()
            files.append(path)
            if status.startswith("A"):
                added_files.append(path)

    diff_bytes = raw_diff.encode("utf-8", errors="replace")
    truncated = len(diff_bytes) > max_bytes
    if truncated:
        diff_text = diff_bytes[:max_bytes].decode("utf-8", errors="ignore") + "\n... [truncated]"
    else:
        diff_text = raw_diff

    return {
        "stat": stat,
        "name_status": name_status,
        "files": files,
        "added_files": added_files,
        "diff": diff_text,
        "truncated": truncated,
    }


def _extract_added_lines(diff_text: str) -> str:
    """Extract added/modified lines from unified diff, excluding file headers."""
    lines: list[str] = []
    for line in diff_text.splitlines():
        if line.startswith(("+++", "---", "diff --git", "index ")):
            continue
        if line.startswith("+"):
            lines.append(line[1:])
    return "\n".join(lines)


def _detect_file_domain(filepath: str) -> str | None:
    """Map a file path to its most likely wHACKiest domain."""
    p = filepath.lower()
    name = Path(p).name

    if (
        "/tests/" in f"/{p}"
        or p.startswith("tests/")
        or p.startswith("test/")
        or name.startswith(("test_", "verify_"))
        or name.endswith(("_test.py", ".test.js", ".test.ts", ".spec.js", ".spec.ts"))
    ):
        return "checkpoint"

    if p.endswith((".md", ".rst", ".adoc")) or "/docs/" in f"/{p}" or p.startswith("docs/"):
        return "scribble"

    if (
        p.endswith((".css", ".scss", ".less", ".html", ".svg"))
        or "overlay.js" in p
        or "sidepanel" in p
        or "/ui/" in f"/{p}"
        or "/components/" in f"/{p}"
        or "/styles/" in f"/{p}"
        or "i18n" in p
    ):
        return "polish"

    if (
        "/providers/" in f"/{p}"
        or p.startswith("providers/")
        or any(tok in p for tok in ("ollama", "model", "llm", "ml/", "/ml", "ai/", "embed", "rag"))
    ):
        return "brainwave"

    if any(tok in p for tok in ("proto", "spike", "experiment", "poc", "sandbox", "scratch")):
        return "experiment"

    if any(tok in p for tok in ("policy", "schema", "arch", "router", "middleware", "refactor")):
        return "blueprint"

    if any(tok in p for tok in ("cache", "perf", "benchmark", "stream", "pool")):
        return "tune"

    return None


def _build_description(prefix: str, files: list[str], added_lines: str, added_files: list[str]) -> str:
    """Generate a concise, lowercase commit description from staged files and diff."""
    action_verbs = {
        "whack": "add",
        "unbreak": "fix",
        "polish": "refine",
        "brainwave": "implement",
        "experiment": "prototype",
        "blueprint": "refactor",
        "scribble": "update",
        "tune": "optimize",
        "checkpoint": "add tests for",
    }
    verb = action_verbs.get(prefix, "update")

    # Try to find a newly added function or class name
    symbol_match = re.search(
        r"^(?:async\s+)?(?:def|class|function)\s+([A-Za-z_][A-Za-z0-9_]*)",
        added_lines,
        re.MULTILINE,
    )
    target = ""
    if files:
        if len(files) == 1:
            target = Path(files[0]).name
        else:
            stems = [Path(f).stem for f in files[:2]]
            target = " and ".join(stems)
            if len(files) > 2:
                target += f" (+{len(files) - 2} files)"
    elif symbol_match:
        target = symbol_match.group(1)
    else:
        target = "staged changes"

    if prefix == "whack" and added_files:
        verb = "add"
    elif prefix == "scribble" and files and all(f.lower().endswith(".md") for f in files):
        verb = "update docs in"

    desc = f"{verb} {target}".strip()
    if len(desc) > 72:
        desc = desc[:69].rstrip() + "..."
    return desc


def heuristic_classify(
    diff_text: str,
    stat_text: str = "",
    files: list[str] | None = None,
    added_files: list[str] | None = None,
) -> dict[str, Any]:
    """Deterministic heuristic classifier for staged diffs."""
    if files is None:
        files = re.findall(r"^diff --git a/.+? b/(.+)$", diff_text, re.MULTILINE)
    if added_files is None:
        added_files = []
        for block in diff_text.split("diff --git "):
            if "new file mode" in block:
                m = re.match(r"a/.+? b/(.+)", block)
                if m:
                    added_files.append(m.group(1).strip())

    added_lines = _extract_added_lines(diff_text)
    lower_added = added_lines.lower()
    lower_diff = diff_text.lower()

    scores: dict[str, float] = {p: 0.05 for p in VALID_PREFIXES}
    reasons: dict[str, list[str]] = {p: [] for p in VALID_PREFIXES}
    file_domains: set[str] = set()

    # 1. File path scoring
    for f in files:
        dom = _detect_file_domain(f)
        if dom:
            file_domains.add(dom)
            scores[dom] += 3.0
            reasons[dom].append(f"file path '{f}'")

    # 2. New file / new symbol signals -> whack
    if added_files or "new file mode" in lower_diff:
        scores["whack"] += 2.2
        reasons["whack"].append("new file(s) added")
    if re.search(r"^\+\s*(?:async\s+)?(?:def|class|function|export\s+(?:default\s+)?(?:function|class|const))\b", diff_text, re.MULTILINE):
        scores["whack"] += 1.6
        reasons["whack"].append("new function/class definitions")

    # 3. Diff hunk keyword scoring
    keyword_rules: list[tuple[str, tuple[str, ...], float, str]] = [
        ("checkpoint", ("assert ", "pytest", "unittest", "describe(", "expect(", "mock", "verify_"), 2.4, "test assertions/fixtures"),
        ("scribble", ("readme", "docstring", "documentation", "changelog", "guide", "usage:"), 1.8, "documentation updates"),
        ("polish", ("css", "color:", "padding:", "margin:", "hover", "aria-", "tooltip", "modal", "button", "animation", "ux", "layout", "theme"), 2.2, "UI/UX styling & controls"),
        ("brainwave", ("ollama", "openai", "anthropic", "gemini", "llm", "embedding", "inference", "prompt", "neural", "classifier", "cosine", "vector"), 2.5, "AI/ML model or inference logic"),
        ("unbreak", ("fix", "bug", "error", "except ", "traceback", "crash", "fallback", "regression", "null", "undefined", "guard", "raise "), 2.4, "bug-fix / error-handling patterns"),
        ("tune", ("cache", "latency", "stream", "debounce", "throttle", "memo", "batch", "async", "timeout", "optimi", "fast", "index", "lru_cache"), 2.3, "performance/caching optimizations"),
        ("blueprint", ("refactor", "architecture", "policy", "interface", "abstract", "decouple", "schema", "middleware", "router", "extract", "cleanup"), 2.3, "refactoring/architecture changes"),
        ("experiment", ("prototype", "spike", "experiment", "poc", "sandbox", "wip", "scratch", "ab_test", "trial"), 2.6, "experimental/prototype markers"),
        ("whack", ("feature", "implement", "support", "endpoint", "command", "handler"), 1.2, "feature implementation keywords"),
    ]

    for prefix, keywords, weight, label in keyword_rules:
        hits = sum(1 for kw in keywords if kw in lower_added)
        if hits > 0:
            boost = min(weight * 1.6, weight * (0.65 + 0.35 * hits))
            scores[prefix] += boost
            reasons[prefix].append(label)

    # Sort candidates descending
    ranked = sorted(scores.items(), key=lambda item: item[1], reverse=True)
    total_score = sum(s for _, s in ranked) or 1.0

    # Normalize to intuitive confidence in [0.0, 0.99]
    top_prefix, top_score = ranked[0]
    second_prefix, second_score = ranked[1]

    def _to_conf(val: float) -> float:
        return round(min(0.98, max(0.05, val / (val + 2.5))), 2)

    top_conf = _to_conf(top_score)
    second_conf = _to_conf(second_score)

    score_gap = top_conf - second_conf
    multi_domain = len(file_domains) >= 2
    is_ambiguous = bool(score_gap < 0.2 or multi_domain)

    # If multi-domain, ensure the secondary domain is surfaced prominently in alternatives
    alternatives: list[dict[str, Any]] = []
    for p, s in ranked[1:4]:
        alternatives.append(
            {
                "prefix": p,
                "description": _build_description(p, files, added_lines, added_files),
                "confidence": _to_conf(s),
            }
        )

    reason_list = reasons[top_prefix] or [f"matched {PREFIX_DESCRIPTIONS[top_prefix].lower()} heuristics"]
    reason_text = "; ".join(dict.fromkeys(reason_list))
    if multi_domain:
        reason_text += f" (touches multiple domains: {', '.join(sorted(file_domains))})"

    return {
        "primary": {
            "prefix": top_prefix,
            "description": _build_description(top_prefix, files, added_lines, added_files),
            "confidence": top_conf,
            "reason": reason_text,
        },
        "alternatives": alternatives,
        "is_ambiguous": is_ambiguous,
        "engine": "heuristic",
    }


def _parse_ollama_json(raw_text: str) -> dict[str, Any] | None:
    """Validate and normalize JSON returned by Ollama."""
    text = raw_text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.DOTALL).strip()

    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        return None

    if not isinstance(data, dict):
        return None

    primary = data.get("primary")
    if not isinstance(primary, dict):
        return None

    prefix = str(primary.get("prefix", "")).strip().lower()
    if prefix not in PREFIX_DESCRIPTIONS:
        return None

    description = str(primary.get("description", "")).strip()
    if not description:
        return None

    try:
        confidence = float(primary.get("confidence", 0.75))
    except (TypeError, ValueError):
        confidence = 0.75
    confidence = round(max(0.0, min(1.0, confidence)), 2)

    reason = str(primary.get("reason", "classified by Ollama")).strip()

    raw_alts = data.get("alternatives", [])
    alternatives: list[dict[str, Any]] = []
    if isinstance(raw_alts, list):
        for alt in raw_alts[:3]:
            if not isinstance(alt, dict):
                continue
            ap = str(alt.get("prefix", "")).strip().lower()
            ad = str(alt.get("description", "")).strip()
            if ap in PREFIX_DESCRIPTIONS and ad and ap != prefix:
                try:
                    ac = float(alt.get("confidence", 0.4))
                except (TypeError, ValueError):
                    ac = 0.4
                alternatives.append(
                    {
                        "prefix": ap,
                        "description": ad,
                        "confidence": round(max(0.0, min(1.0, ac)), 2),
                    }
                )

    is_ambiguous = bool(data.get("is_ambiguous", False))
    if alternatives and abs(confidence - alternatives[0]["confidence"]) < 0.2:
        is_ambiguous = True

    return {
        "primary": {
            "prefix": prefix,
            "description": description,
            "confidence": confidence,
            "reason": reason,
        },
        "alternatives": alternatives,
        "is_ambiguous": is_ambiguous,
        "engine": "ollama",
    }


def ollama_classify(
    stat_text: str,
    diff_text: str,
    ollama_url: str | None = None,
    model: str | None = None,
    timeout: float = 6.0,
) -> dict[str, Any] | None:
    """Classify staged diff using local Ollama /api/chat."""
    url = ollama_url or os.environ.get("OLLAMA_URL", DEFAULT_OLLAMA_URL)
    mdl = model or os.environ.get("WHACKIEST_OLLAMA_MODEL", DEFAULT_OLLAMA_MODEL)

    prefix_guide = "\n".join(f"- {k}: {v}" for k, v in PREFIX_DESCRIPTIONS.items())
    system_prompt = (
        "You are a Git commit classifier for the wHACKiest convention. "
        "Classify the staged diff into exactly one primary prefix from:\n"
        f"{prefix_guide}\n\n"
        "Return STRICT JSON only with keys:\n"
        '{"primary": {"prefix": "...", "description": "concise imperative summary", '
        '"confidence": 0.0-1.0, "reason": "short reason"}, '
        '"alternatives": [{"prefix": "...", "description": "...", "confidence": 0.0-1.0}], '
        '"is_ambiguous": true|false}'
    )
    user_prompt = f"Staged stat:\n{stat_text}\n\nStaged diff:\n{diff_text}"

    payload = {
        "model": mdl,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        "stream": False,
        "think": False,
        "format": "json",
    }

    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = json.loads(resp.read().decode("utf-8", errors="replace"))
        content = body.get("message", {}).get("content", "")
        return _parse_ollama_json(content)
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError, ValueError):
        return None


def bridge_classify(
    stat_text: str,
    diff_text: str,
    files: list[str] | None = None,
    bridge_url: str | None = None,
    timeout: float = 6.0,
) -> dict[str, Any] | None:
    """Classify staged diff via local Webx bridge if it is running."""
    url = bridge_url or os.environ.get("WHACKIEST_BRIDGE_URL", DEFAULT_BRIDGE_URL)
    payload = {
        "stat": stat_text,
        "diff": diff_text,
        "files": files or [],
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
        if not isinstance(data, dict) or not isinstance(data.get("primary"), dict):
            return None
        prefix = str(data["primary"].get("prefix", "")).strip().lower()
        if prefix not in PREFIX_DESCRIPTIONS:
            return None
        return {
            "primary": data["primary"],
            "alternatives": data.get("alternatives", []),
            "is_ambiguous": bool(data.get("is_ambiguous", False)),
            "engine": data.get("engine", "webx-bridge"),
        }
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError, ValueError):
        return None


def classify_diff(
    diff_text: str,
    stat_text: str = "",
    files: list[str] | None = None,
    added_files: list[str] | None = None,
    use_ollama: bool = True,
    use_bridge: bool | None = None,
) -> dict[str, Any]:
    """Classify a diff via Webx bridge (if running), else Ollama, else heuristics."""
    offline = os.environ.get("WHACKIEST_OFFLINE", "").lower() in ("1", "true", "yes")
    if use_bridge is None:
        use_bridge = use_ollama
    if use_bridge and not offline:
        bridge_res = bridge_classify(stat_text, diff_text, files=files)
        if bridge_res is not None:
            return bridge_res

    if use_ollama and not offline:
        ollama_res = ollama_classify(stat_text, diff_text)
        if ollama_res is not None:
            return ollama_res

    return heuristic_classify(
        diff_text=diff_text,
        stat_text=stat_text,
        files=files,
        added_files=added_files,
    )


def validate_commit_message(message: str) -> tuple[bool, str]:
    """Validate that a commit message follows the wHACKiest prefix format."""
    cleaned_lines = [
        line for line in message.splitlines() if not line.lstrip().startswith("#")
    ]
    cleaned = "\n".join(cleaned_lines).strip()
    if not cleaned:
        return False, "Commit message is empty."

    first_line = cleaned.splitlines()[0].strip()
    if MERGE_OR_REVERT_RE.match(first_line):
        return True, "Merge/revert commit allowed."

    if VALID_COMMIT_RE.match(first_line):
        return True, "Valid wHACKiest commit message."

    prefixes_str = ", ".join(VALID_PREFIXES)
    return (
        False,
        f"Invalid commit message '{first_line}'. Must match '<prefix>: <description>' "
        f"where <prefix> is one of: {prefixes_str}.",
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="wHACKiest Commit Classifier")
    parser.add_argument("--repo-dir", default=".", help="Path to git repository")
    parser.add_argument("--dry-run", action="store_true", help="Classify staged changes without modifying hooks")
    parser.add_argument("--json", action="store_true", help="Output classification as JSON")
    parser.add_argument("--offline", action="store_true", help="Skip Ollama and use heuristic engine")
    parser.add_argument("--validate", metavar="MSG_FILE", help="Validate commit message file")
    args = parser.parse_args(argv)

    if args.validate:
        msg = Path(args.validate).read_text(encoding="utf-8", errors="replace")
        ok, reason = validate_commit_message(msg)
        if not ok:
            print(f"[wHACKiest] {reason}", file=sys.stderr)
            return 1
        return 0

    staged = get_staged_diff(repo_dir=args.repo_dir)
    if not staged["files"] and not staged["diff"].strip():
        if args.json:
            print(json.dumps({"error": "no staged changes"}))
        else:
            print("[wHACKiest] No staged changes found.")
        return 0

    result = classify_diff(
        diff_text=staged["diff"],
        stat_text=staged["stat"],
        files=staged["files"],
        added_files=staged["added_files"],
        use_ollama=not args.offline,
    )

    if args.json:
        print(json.dumps(result, indent=2))
    else:
        primary = result["primary"]
        print(
            f"[wHACKiest] Suggested: {primary['prefix']}: {primary['description']} "
            f"(confidence: {primary['confidence']:.2f}, engine: {result.get('engine', 'unknown')})"
        )
        if result.get("is_ambiguous"):
            print("[wHACKiest] Ambiguous multi-category diff detected. Consider splitting this commit.")
            for idx, alt in enumerate(result.get("alternatives", [])[:2], start=1):
                print(f"  alt [{idx}] {alt['prefix']}: {alt['description']} ({alt['confidence']:.2f})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
