#!/bin/bash
# scripts/coder/coder-intent.sh — explicit intent marker for the Coder activity log.
#
# BACKGROUND
# ──────────
# The runtime can cut a Coder off mid-task. The hook `post-edit-write-coder-progress.sh`
# writes Edit/Write activity to `.claude/coder-activity.log`, which shows what the Coder
# wrote but not what it was about to do.
#
# An intent marker fills that gap (`.claude/agents/coder.md`, section 8.1.1): before a long operation the
# Coder records its intent in the same log. If it is cut off, Master sees the INTENT row
# and the last EDIT rows before the stop, without reading git log and the diff on disk.
#
# USAGE
# ─────
#   bash scripts/coder/coder-intent.sh "starting test run for auth module"
#   bash scripts/coder/coder-intent.sh "AC #3: implementing form validation"
#   bash scripts/coder/coder-intent.sh "rebasing onto main"
#
# LOG FORMAT
# ──────────
# Tab-separated, compatible with post-edit-write-coder-progress.sh:
#   <ISO timestamp>\tINTENT\t<branch>\t<cwd>\tintent: <text>
#
# Field $2 = "INTENT" is the discriminator for recovery:
#   awk -F'\t' '$2=="INTENT"' .claude/coder-activity.log
#
# WHERE THE LOG LIVES
# ───────────────────
# `<main-repo>/.claude/coder-activity.log` (shared between worktrees, gitignored,
# rotated at 1 MB), found through `git rev-parse --git-common-dir`.
#
# CONSTRAINTS
# ───────────
# - Records only from a subagent worktree (`.claude/worktrees/...`). Anywhere else it
#   exits 0 silently, so the main checkout does not pollute the log.
# - The intent text must be non-empty (exit 2 otherwise).
# - Newlines in the text become " | " and tabs become 4 spaces (TSV integrity).
#
# EXIT CODES
# ──────────
#   0 — intent recorded (or silently skipped outside a subagent worktree)
#   2 — empty intent text

set -euo pipefail

INTENT_TEXT="${1:-}"

# Validation
if [ -z "$INTENT_TEXT" ]; then
  echo "[coder-intent] ERROR: intent text required" >&2
  echo "Usage: bash scripts/coder/coder-intent.sh \"<intent description>\"" >&2
  exit 2
fi

# Sanitize: newlines → " | ", tabs → 4 spaces (preserve TSV integrity)
INTENT_TEXT=$(echo "$INTENT_TEXT" | tr '\n' '|' | sed 's/|/ | /g; s/\t/    /g')

# Only fire from subagent worktrees: main-checkout activity is not tracked
echo "$PWD" | grep -q '/\.claude/worktrees/' || exit 0

# Find the main repo (parent of the git common dir): the log is shared
COMMON_DIR=$(git rev-parse --git-common-dir 2>/dev/null || echo "")
[ -z "$COMMON_DIR" ] && exit 0
MAIN_REPO=$(cd "$COMMON_DIR/.." 2>/dev/null && pwd)
[ -z "$MAIN_REPO" ] && exit 0

LOG_DIR="$MAIN_REPO/.claude"
LOG_FILE="$LOG_DIR/coder-activity.log"
mkdir -p "$LOG_DIR" 2>/dev/null || exit 0

# Rotation: > 1 MB → .log.old (same as post-edit-write-coder-progress.sh)
if [ -f "$LOG_FILE" ]; then
  SIZE=$(wc -c < "$LOG_FILE" 2>/dev/null || echo 0)
  if [ "$SIZE" -gt 1048576 ]; then
    mv -f "$LOG_FILE" "$LOG_FILE.old" 2>/dev/null || true
  fi
fi

BRANCH=$(git branch --show-current 2>/dev/null || echo "<detached>")
TS=$(date -u +%Y-%m-%dT%H:%M:%SZ)

# Append one line (POSIX keeps writes under PIPE_BUF atomic).
# Record type in field $2: INTENT (the hook writes Edit/Write/MultiEdit/NotebookEdit).
printf '%s\t%s\t%s\t%s\tintent: %s\n' "$TS" "INTENT" "$BRANCH" "$PWD" "$INTENT_TEXT" >> "$LOG_FILE" 2>/dev/null || true

# Echo to stdout, so the transcript shows the recorded intent
echo "[coder-intent] ✓ recorded: $INTENT_TEXT"

exit 0
