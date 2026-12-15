#!/usr/bin/env bash
# test-with-heartbeat.sh — proves scripts/devops/with-heartbeat.sh keeps a wait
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

echo "== test-with-heartbeat.sh =="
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

# ── HEARTBEAT_SECONDS validation: integer >= 1, else exit 2 ──────────────────
for bad in 0 00 '' abc 1.5 -1; do
  assert_green "HEARTBEAT_SECONDS='$bad' is refused with exit 2" --contains "HEARTBEAT_SECONDS must be" \
    -- bash -c 'HEARTBEAT_SECONDS="$2" bash "$1" true; [ "$?" -eq 2 ]' _ "$SUBJECT" "$bad"
done
assert_green "HEARTBEAT_SECONDS=01 is accepted" \
  -- env HEARTBEAT_SECONDS=01 bash "$SUBJECT" true

# ── TERM / INT to the wrapper stop the wrapped command ─────────────────────────
# The wrapped command is found by PID (the wrapper's direct `sleep <N>` child) before
# the signal; after it, that PID must be gone. Never by pattern: a parallel run's
# sleep would match. set -m gives the background wrapper its own process group, so
# SIGINT is not ignored-at-entry (a non-job-control background job cannot trap INT).
sig_case() { # $1 = signal, $2 = expected status, $3 = sleep seconds of the command
  bash -c 'set -m
    bash "$1" sleep "$4" & w=$!
    sleep 1
    c=$(pgrep -P "$w" -f "^sleep $4\$")
    [ -n "$c" ] || { kill -KILL "$w"; echo "wrapped command not found"; exit 1; }
    kill -"$2" "$w"
    i=0; while kill -0 "$w" 2>/dev/null && [ "$i" -lt 30 ]; do sleep 0.1; i=$((i + 1)); done
    if kill -0 "$w" 2>/dev/null; then
      kill -KILL "$c"; wait "$w"; echo "wrapper still running 3 s after $2"; exit 1
    fi
    wait "$w"; rc=$?
    sleep 0.3
    if kill -0 "$c" 2>/dev/null; then kill -KILL "$c"; echo "child survived"; exit 1; fi
    echo "rc=$rc"; [ "$rc" -eq "$3" ]' _ "$SUBJECT" "$1" "$2" "$3"
}
assert_green "TERM to the wrapper stops the command, exit 143" --contains "rc=143" -- sig_case TERM 143 4711
assert_green "INT to the wrapper stops the command, exit 130" --contains "rc=130" -- sig_case INT 130 4712

guard_test_summary "test-with-heartbeat.sh"
