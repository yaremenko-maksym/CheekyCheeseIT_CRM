#!/usr/bin/env bash
# test-reap-zombie-devservers.sh — proves rule (c) of
# scripts/devops/reap-zombie-devservers.sh: a dev-server-shaped process naming a
# path under a FINISHED scratchpad session is reaped, and one under a live
# session, a young process, a path outside the scratchpad root, a session dir
# without the harness marker, a file at session depth, an unreadable session or
# a non-allowlisted program is not. Rule (c) is dry-run unless
# REAPER_SCRATCH_ENFORCE=1. The last block covers rule (a), the orphan check.
#
# Backlog 149 (16 `zsh -c` busy-loops outliving a reviewer by 22 h) motivated
# rule (c); after review round 1 shells are NOT candidates (allowlist). Cases run against a scratch
# root under $TMP with rules (a)/(b) switched off (REAPER_MARKER matches
# nothing, or only $TMP/rule-a/), so no real process on this machine is a candidate.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

REAPER="$GUARD_DIR/reap-zombie-devservers.sh"

echo "== test-reap-zombie-devservers.sh =="
echo

if ! bash -n "$REAPER" 2>/dev/null; then
  echo "FATAL: syntax error in $REAPER"
  bash -n "$REAPER"
  exit 1
fi

TMP=$(mktemp -d "${TMPDIR:-/tmp}/reaper-test.XXXXXX")
PIDS=()
cleanup() {
  local p
  # Children first (the sleeps), by parent PID; then the shells themselves.
  for p in ${PIDS[@]+"${PIDS[@]}"}; do
    pgrep -P "$p" | xargs kill -KILL 2>/dev/null
    kill -KILL "$p" 2>/dev/null
  done
  chmod -R u+rwx "$TMP" 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT

# A symlink to bash named `node`: its comm is "node", a dev-server shape rule (c) may kill.
# (A copy of /bin/bash is SIGKILLed by macOS code signing.)
mkdir -p "$TMP/bin"
ln -s "$(command -v bash)" "$TMP/bin/node"

ROOT="$TMP/claude-root"
P="$ROOT/proj"
STALE="$P/11111111-1111-4111-8111-111111111111"
LIVE="$P/22222222-2222-4222-8222-222222222222"
GONE="$P/33333333-3333-4333-8333-333333333333"
NOMARK="$P/44444444-4444-4444-8444-444444444444"
UNREAD="$P/55555555-5555-4555-8555-555555555555"
LOCKED="$ROOT/proj-locked/77777777-7777-4777-8777-777777777777"
OUTSIDE="$TMP/elsewhere/proj/66666666-6666-4666-8666-666666666666"
for d in "$STALE" "$LIVE" "$GONE" "$UNREAD" "$LOCKED"; do mkdir -p "$d/tasks" "$d/scratchpad"; done
mkdir -p "$NOMARK/scratchpad" "$OUTSIDE"
touch "$STALE/scratchpad/hog.sh" "$LIVE/scratchpad/hog.sh" "$GONE/scratchpad/hog.sh" \
  "$NOMARK/scratchpad/api.log" "$UNREAD/scratchpad/hog.sh" "$P/api.log"

# A process whose argv carries the path: <shell> -c '<loop>' <path> sets $0 = path.
# '; :' stops the shell exec-ing sleep (argv would lose the path).
spawn() { # $1 = path, $2 = program (default: the node-named copy)
  "${2:-$TMP/bin/node}" -c 'sleep 300; :' "$1" >/dev/null 2>&1 &
  PIDS+=("$!")
}
spawn "$STALE/scratchpad/hog.sh"
P_STALE=$!
spawn "$LIVE/scratchpad/hog.sh"
P_LIVE=$!
spawn "$GONE/scratchpad/hog.sh"
P_GONE=$!
spawn "$OUTSIDE/hog.sh"
P_OUTSIDE=$!
spawn "$NOMARK/scratchpad/api.log"
P_NOMARK=$!
spawn "$P/api.log"
P_LOGFILE=$!
spawn "$UNREAD/scratchpad/hog.sh"
P_UNREAD=$!
spawn "$STALE/scratchpad/hog.sh" "$(command -v bash)"
P_SHELL=$!
spawn "$LOCKED/scratchpad/hog.sh"
P_LOCKED=$!

# Age every process past the threshold (3 s), then set the session mtimes.
sleep 5
# Stale sessions: every entry well before the cutoff.
find "$STALE" "$NOMARK" "$UNREAD" "$P/api.log" -exec touch -t 202001010000 {} +
# Unreadable subdir: find cannot list it (exits non-zero), marker still visible.
chmod 000 "$UNREAD/scratchpad"
# Unsearchable project dir: the session looks absent to -e, but that is a permission error.
chmod 000 "$ROOT/proj-locked"
# Live session: one file written just now.
touch "$LIVE/scratchpad/hog.sh"
rm -rf "$GONE"

reaper_env() {
  env REAPER_LOG="$TMP/reaper.log" REAPER_SCRATCH_ROOT="$ROOT" REAPER_MARKER="$TMP/no-such-marker" \
    REAPER_SCRATCH_MAX_AGE_SECONDS=3 "$@"
}
run_reaper() { reaper_env REAPER_DRY_RUN=1 REAPER_SCRATCH_ENFORCE=1 bash "$REAPER"; }

# The reaper's red signal is a stdout contract: a victim line `pid=<N> ...`
# (exit 0 in dry run), hence assert_red_signal.
assert_red_signal "finished session (marker, stale mtimes, old process) is reaped" \
  --contains "pid=$P_STALE finished scratchpad" -- run_reaper
assert_red_signal "session dir gone, old process is reaped" \
  --contains "pid=$P_GONE finished scratchpad" -- run_reaper
assert_green "session dir without the harness marker (only a log file) is NOT reaped" \
  --not-contains "pid=$P_NOMARK " -- run_reaper
assert_green "a log file at session depth is NOT a session, NOT reaped" \
  --not-contains "pid=$P_LOGFILE " -- run_reaper
assert_green "unreadable session (find error) is NOT reaped" \
  --not-contains "pid=$P_UNREAD " -- run_reaper
assert_green "session behind an unsearchable project dir is NOT treated as gone" \
  --not-contains "pid=$P_LOCKED " -- run_reaper
assert_green "non-allowlisted program (bash) in a finished session is NOT reaped" \
  --not-contains "pid=$P_SHELL " -- run_reaper
# Timing-sensitive cases: refresh the live file and spawn the young process
# right before their run, so earlier runs cannot age them past 3 s.
touch "$LIVE/scratchpad/hog.sh"
assert_green "live session (file written now) is NOT reaped" \
  --not-contains "pid=$P_LIVE " -- run_reaper
spawn "$STALE/scratchpad/young.sh"
P_YOUNG=$!
assert_green "young process in a finished session is NOT reaped" \
  --not-contains "pid=$P_YOUNG " -- run_reaper
assert_green "process outside the scratchpad root is NOT reaped" \
  --not-contains "pid=$P_OUTSIDE " -- run_reaper

# Default (no REAPER_SCRATCH_ENFORCE, no REAPER_DRY_RUN): rule (c) only logs.
assert_green "default rule (c) is a dry run: prints WOULD-REAP" \
  --contains "WOULD-REAP pid=$P_STALE finished scratchpad" -- reaper_env bash "$REAPER"
assert_green "default rule (c) dry run kills nothing" -- kill -0 "$P_STALE"
assert_green "default rule (c) dry run is logged" --contains "WOULD-REAP (rule c dry-run" -- cat "$TMP/reaper.log"

# SEC LOW 2: the WOULD-REAP early-exit path (rule c dry-run, no VICTIMS)
# must apply the same 1000-line log cap as the normal path, keeping newest.
log_at_most_1000_lines() { [ "$(wc -l <"$TMP/reaper.log" | tr -d ' ')" -le 1000 ]; }
seq 1 1005 | sed 's/^/filler line /' >"$TMP/reaper.log"
assert_green "early-exit WOULD-REAP path runs on an over-cap log" \
  --contains "WOULD-REAP pid=$P_STALE finished scratchpad" -- reaper_env bash "$REAPER"
assert_green "early-exit path caps log at 1000 lines" -- log_at_most_1000_lines
assert_green "early-exit cap keeps the newest WOULD-REAP line" \
  --contains "WOULD-REAP (rule c dry-run" -- cat "$TMP/reaper.log"

# Rule (a): `node <dir>/dist/main` runs main.js, so the path in argv does not exist by itself.
# The marker is a directory of this test, and every run is a dry run.
APPS="$TMP/rule-a"
mkdir -p "$APPS/live/dist" "$APPS/gone/dist"
touch "$APPS/live/dist/main.js" "$APPS/gone/dist/main.js"
spawn "$APPS/live/dist/main"
P_API_LIVE=$!
spawn "$APPS/gone/dist/main"
P_API_GONE=$!
rm -rf "$APPS/gone"
run_rule_a() { reaper_env REAPER_DRY_RUN=1 REAPER_MARKER="$APPS/" "$@" bash "$REAPER"; }
assert_red_signal "rule (a): a server whose script is really gone is reaped" \
  --contains "pid=$P_API_GONE orphan (path gone: $APPS/gone/dist/main)" -- run_rule_a
assert_green "rule (a): a live server started without the .js extension is NOT an orphan" \
  --not-contains "pid=$P_API_LIVE " -- run_rule_a
sleep 2
assert_red_signal "rule (b): the same live server is still reaped by age" \
  --contains "pid=$P_API_LIVE age " -- run_rule_a REAPER_MAX_AGE_SECONDS=1

guard_test_summary "test-reap-zombie-devservers.sh"
