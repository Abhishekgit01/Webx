#!/usr/bin/env bash
set -euo pipefail

# wHACKiest One-Command Git Hook Installer
# Works in any Git repository by resolving both the target repo's git dir
# and the directory containing this whackiest/ toolkit.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TOOLKIT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

if ! GIT_DIR="$(git rev-parse --git-dir 2>/dev/null)"; then
  echo "[wHACKiest] Error: not inside a Git repository." >&2
  exit 1
fi

HOOKS_DIR="${GIT_DIR}/hooks"
mkdir -p "${HOOKS_DIR}"

cat > "${HOOKS_DIR}/pre-commit" <<EOF
#!/usr/bin/env bash
set -euo pipefail
PYTHONPATH="${TOOLKIT_ROOT}\${PYTHONPATH:+:\${PYTHONPATH}}" exec python3 -m whackiest.hook_runner --mode pre-commit
EOF

cat > "${HOOKS_DIR}/prepare-commit-msg" <<EOF
#!/usr/bin/env bash
set -euo pipefail
PYTHONPATH="${TOOLKIT_ROOT}\${PYTHONPATH:+:\${PYTHONPATH}}" exec python3 -m whackiest.hook_runner --mode prepare-commit-msg "\$@"
EOF

cat > "${HOOKS_DIR}/commit-msg" <<EOF
#!/usr/bin/env bash
set -euo pipefail
PYTHONPATH="${TOOLKIT_ROOT}\${PYTHONPATH:+:\${PYTHONPATH}}" exec python3 -m whackiest.hook_runner --mode commit-msg "\$1"
EOF

chmod +x "${HOOKS_DIR}/pre-commit" "${HOOKS_DIR}/prepare-commit-msg" "${HOOKS_DIR}/commit-msg"

echo "[wHACKiest] Installed hooks into ${HOOKS_DIR}:"
echo "  - pre-commit"
echo "  - prepare-commit-msg"
echo "  - commit-msg"
