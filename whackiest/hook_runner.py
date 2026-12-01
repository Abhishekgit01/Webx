#!/usr/bin/env python3
"""wHACKiest Git Hook Runner.

Handles pre-commit, prepare-commit-msg, and commit-msg hooks with interactive
/dev/tty review and non-interactive CI fallback.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from whackiest.commit_classifier import (
    PREFIX_DESCRIPTIONS,
    classify_diff,
    get_staged_diff,
    validate_commit_message,
)


def _open_tty():
    """Open /dev/tty for interactive user input, or return None if unavailable."""
    try:
        return open("/dev/tty", "r+", encoding="utf-8", errors="replace")
    except OSError:
        return None


def _prompt_interactive(result: dict, stat_text: str) -> str | None:
    """Prompt user via /dev/tty to approve, edit, pick alternative, or cancel.

    Returns the chosen commit message string, or None if cancelled.
    """
    primary = result["primary"]
    alternatives = result.get("alternatives", [])
    is_ambiguous = bool(result.get("is_ambiguous", False))

    primary_msg = f"{primary['prefix']}: {primary['description']}"

    tty = _open_tty()
    if tty is None:
        # Non-interactive environment without /dev/tty: auto-apply primary suggestion
        return primary_msg

    with tty:
        out = sys.stderr
        out.write("\n" + "=" * 60 + "\n")
        out.write("[wHACKiest] Staged Changes Summary:\n")
        if stat_text:
            for line in stat_text.splitlines():
                out.write(f"  {line}\n")
        out.write("-" * 60 + "\n")
        out.write(
            f"Suggested ({primary['confidence']:.0%}, {result.get('engine', 'heuristic')}): "
            f"{primary_msg}\n"
        )
        if primary.get("reason"):
            out.write(f"Reason: {primary['reason']}\n")

        options: list[str] = [primary_msg]
        for alt in alternatives[:2]:
            options.append(f"{alt['prefix']}: {alt['description']}")

        if is_ambiguous:
            out.write(
                "\n[!] Ambiguous / multi-category diff detected.\n"
                "    Tip: Consider splitting unrelated changes into separate commits.\n"
            )
            out.write("Ranked options:\n")
            for idx, opt in enumerate(options, start=1):
                conf = (
                    primary["confidence"]
                    if idx == 1
                    else alternatives[idx - 2]["confidence"]
                )
                out.write(f"  [{idx}] {opt} ({conf:.0%})\n")
            edit_idx = len(options) + 1
            if edit_idx <= 3:
                out.write(f"  [{edit_idx}] Edit manually\n")
        else:
            if alternatives:
                out.write("\nAlternatives:\n")
                for idx, alt in enumerate(alternatives[:2], start=1):
                    out.write(
                        f"  [{idx}] {alt['prefix']}: {alt['description']} "
                        f"({alt['confidence']:.0%})\n"
                    )

        out.write("\n[A]pprove / [E]dit / [1-3] Pick alternative / [C]ancel commit: ")
        out.flush()

        choice = tty.readline().strip()
        if not choice or choice.lower() in ("a", "approve", "y", "yes"):
            return primary_msg

        if choice.lower() in ("c", "cancel", "q", "quit"):
            return None

        if choice.lower() in ("e", "edit"):
            return _prompt_manual_edit(tty, out, primary_msg)

        if choice in ("1", "2", "3"):
            idx = int(choice)
            if is_ambiguous:
                if 1 <= idx <= len(options):
                    return options[idx - 1]
                return _prompt_manual_edit(tty, out, primary_msg)
            else:
                if 1 <= idx <= len(alternatives):
                    alt = alternatives[idx - 1]
                    return f"{alt['prefix']}: {alt['description']}"
                return _prompt_manual_edit(tty, out, primary_msg)

        return primary_msg


def _prompt_manual_edit(tty, out, default_msg: str) -> str | None:
    """Prompt the user to enter a custom wHACKiest commit message."""
    prefixes = ", ".join(PREFIX_DESCRIPTIONS.keys())
    out.write(f"Valid prefixes: {prefixes}\n")
    out.write(f"Enter commit message (default: {default_msg}): ")
    out.flush()
    custom = tty.readline().strip()
    return custom if custom else default_msg


def run_pre_commit(repo_dir: str = ".") -> int:
    """Verify staged files exist and print a dry-run classification preview."""
    staged = get_staged_diff(repo_dir=repo_dir)
    if not staged["files"] and not staged["diff"].strip():
        print("[wHACKiest] No staged changes detected. Stage files with `git add` first.", file=sys.stderr)
        return 1

    result = classify_diff(
        diff_text=staged["diff"],
        stat_text=staged["stat"],
        files=staged["files"],
        added_files=staged["added_files"],
    )
    primary = result["primary"]
    print(
        f"[wHACKiest pre-commit] Preview: {primary['prefix']}: {primary['description']} "
        f"({primary['confidence']:.0%}, {result.get('engine', 'heuristic')})"
    )
    if result.get("is_ambiguous"):
        print("[wHACKiest pre-commit] Tip: Staged diff spans multiple categories; consider splitting.")
    return 0


def run_prepare_commit_msg(
    msg_file: str,
    commit_source: str = "",
    repo_dir: str = ".",
    non_interactive: bool = False,
) -> int:
    """Generate and optionally review the commit message for prepare-commit-msg."""
    if commit_source in ("merge", "squash"):
        return 0

    msg_path = Path(msg_file)
    existing = msg_path.read_text(encoding="utf-8", errors="replace") if msg_path.exists() else ""

    if commit_source == "message":
        ok, _ = validate_commit_message(existing)
        if ok:
            return 0
        if non_interactive:
            return 0

    staged = get_staged_diff(repo_dir=repo_dir)
    if not staged["files"] and not staged["diff"].strip():
        return 0

    result = classify_diff(
        diff_text=staged["diff"],
        stat_text=staged["stat"],
        files=staged["files"],
        added_files=staged["added_files"],
    )
    primary = result["primary"]
    suggested = f"{primary['prefix']}: {primary['description']}"

    if non_interactive:
        final_msg = suggested
    else:
        final_msg = _prompt_interactive(result, staged["stat"])
        if final_msg is None:
            print("[wHACKiest] Commit cancelled by user.", file=sys.stderr)
            return 1

    # Preserve git's `#` comment lines if present
    comment_lines = [line for line in existing.splitlines() if line.lstrip().startswith("#")]
    new_content = final_msg.strip() + "\n"
    if comment_lines:
        new_content += "\n" + "\n".join(comment_lines) + "\n"

    msg_path.write_text(new_content, encoding="utf-8")
    return 0


def run_commit_msg(msg_file: str) -> int:
    """Validate commit message in commit-msg hook."""
    msg_path = Path(msg_file)
    if not msg_path.exists():
        print(f"[wHACKiest] Commit message file not found: {msg_file}", file=sys.stderr)
        return 1

    content = msg_path.read_text(encoding="utf-8", errors="replace")
    ok, reason = validate_commit_message(content)
    if not ok:
        print(f"[wHACKiest] {reason}", file=sys.stderr)
        return 1
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="wHACKiest Git Hook Runner")
    parser.add_argument(
        "--mode",
        required=True,
        choices=["pre-commit", "prepare-commit-msg", "commit-msg"],
        help="Git hook mode",
    )
    parser.add_argument("msg_file", nargs="?", help="Path to commit message file")
    parser.add_argument("commit_source", nargs="?", default="", help="Git commit source")
    parser.add_argument("sha1", nargs="?", default="", help="Git commit SHA1")
    parser.add_argument("--repo-dir", default=".", help="Path to git repository")
    parser.add_argument(
        "--non-interactive",
        action="store_true",
        help="Auto-apply suggested commit message without prompting /dev/tty",
    )
    args = parser.parse_args(argv)

    if args.mode == "pre-commit":
        return run_pre_commit(repo_dir=args.repo_dir)
    if args.mode == "prepare-commit-msg":
        if not args.msg_file:
            print("[wHACKiest] msg_file is required for prepare-commit-msg", file=sys.stderr)
            return 1
        return run_prepare_commit_msg(
            msg_file=args.msg_file,
            commit_source=args.commit_source,
            repo_dir=args.repo_dir,
            non_interactive=args.non_interactive,
        )
    if args.mode == "commit-msg":
        if not args.msg_file:
            print("[wHACKiest] msg_file is required for commit-msg", file=sys.stderr)
            return 1
        return run_commit_msg(msg_file=args.msg_file)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
