#!/usr/bin/env bash
# test-reap-zombie-devservers.sh — proves rule (c) of
# scripts/devops/reap-zombie-devservers.sh: a process naming a path under a
# FINISHED scratchpad session is reaped, and one under a live session, a young
# process, or a path outside the scratchpad root is not.
#
# WHY (backlog 149): a reviewer's 16 `zsh -c` busy-loops outlived it by 22 h at
# LA 200; the reaper only looked at node/esbuild. Every case runs in
# REAPER_DRY_RUN=1 against a scratch root under $TMP, so nothing real is killed.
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
  rm -rf "$TMP"
}
trap cleanup EXIT

ROOT="$TMP/claude-root"
STALE="$ROOT/proj/sess-stale"
LIVE="$ROOT/proj/sess-live"
GONE="$ROOT/proj/sess-gone"
OUTSIDE="$TMP/elsewhere/proj/sess"
mkdir -p "$STALE/scratchpad" "$LIVE/scratchpad" "$GONE/scratchpad" "$OUTSIDE"
touch "$STALE/scratchpad/hog.sh" "$LIVE/scratchpad/hog.sh" "$GONE/scratchpad/hog.sh"

# A process whose argv carries the path: bash -c '<loop>' <path> sets $0 = path.
spawn() {
  bash -c 'sleep 300; :' "$1" >/dev/null 2>&1 &  # '; :' stops bash exec-ing sleep (argv would lose the path)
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

# Age every process past the threshold (3 s), then set the session mtimes.
sleep 5
# Stale session: every entry well before the cutoff.
find "$STALE" -exec touch -t 202001010000 {} +
# Live session: one file written just now.
touch "$LIVE/scratchpad/hog.sh"
rm -rf "$GONE"

run_reaper() {
  REAPER_DRY_RUN=1 REAPER_LOG="$TMP/reaper.log" REAPER_SCRATCH_ROOT="$ROOT" \
    REAPER_SCRATCH_MAX_AGE_SECONDS=3 bash "$REAPER"
}

# The reaper's red signal is a stdout contract: a victim line `pid=<N> ...`
# (exit 0 in dry run), hence assert_red_signal.
assert_red_signal "finished session (stale mtimes, old process) is reaped" \
  --contains "pid=$P_STALE finished scratchpad" -- run_reaper
assert_red_signal "session dir gone, old process is reaped" \
  --contains "pid=$P_GONE finished scratchpad" -- run_reaper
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
assert_green "dry run kills nothing" -- kill -0 "$P_STALE"

guard_test_summary "test-reap-zombie-devservers.sh"
