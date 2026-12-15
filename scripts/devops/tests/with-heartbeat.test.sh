#!/usr/bin/env bash
# with-heartbeat.test.sh — proves scripts/devops/with-heartbeat.sh keeps a wait
# from being silent while preserving the wrapped command's contract.
#
# THE CLAIM UNDER TEST is two-sided: a ticker that printed nothing would leave
# the stream watchdog free to cut the agent (backlog #239), and a wrapper that
# swallowed or rewrote the command's exit status would turn a failed long step
# into a green one. Both halves are asserted here, including a real 3 s wait
# with HEARTBEAT_SECONDS=1 so the heartbeat line is observed rather than assumed.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

SUBJECT="$GUARD_DIR/with-heartbeat.sh"

if ! bash -n "$SUBJECT" 2>/dev/null; then
  echo "FATAL: syntax error in $SUBJECT"
  bash -n "$SUBJECT"
  exit 1
fi

echo "== with-heartbeat.test.sh =="
echo

# ── exit status pass-through ────────────────────────────────────────────────
assert_green "a command exiting 0 -> wrapper exits 0" \
  -- bash "$SUBJECT" bash -c 'exit 0'

assert_red "a command exiting non-zero -> wrapper exits non-zero" \
  -- bash "$SUBJECT" bash -c 'exit 7'

assert_green "the wrapped command's exact non-zero status (7) passes through" \
  -- bash -c 'bash "$1" bash -c "exit 7"; [ "$?" -eq 7 ]' _ "$SUBJECT"

# ── argv is executed directly, never through eval ───────────────────────────
assert_green "arguments with spaces and shell syntax arrive literally (no eval)" \
  --contains 'a b;$(echo pwned)' \
  -- bash "$SUBJECT" printf '%s\n' 'a b;$(echo pwned)'

# ── heartbeat while a 3 s command runs ──────────────────────────────────────
assert_green "HEARTBEAT_SECONDS=1 + a 3 s command -> a heartbeat line appears, command output is intact" \
  --contains "with-heartbeat: still running" \
  --contains "child-output" \
  -- bash -c 'HEARTBEAT_SECONDS=1 bash "$1" bash -c "echo child-output; sleep 3" 2>&1' _ "$SUBJECT"

guard_test_summary "with-heartbeat.test.sh"
