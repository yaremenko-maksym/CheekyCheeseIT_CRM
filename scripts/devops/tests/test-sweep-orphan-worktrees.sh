#!/usr/bin/env bash
# test-sweep-orphan-worktrees.sh — the owner's orphan sweep (backlog 277), on a real repo:
# a dry run lists and removes nothing, --yes removes only old/missing checkouts under
# /tmp/claude-*/, and the script refuses to run inside an agent.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"
SWEEP="$REPO_ROOT/scripts/devops/sweep-orphan-worktrees.sh"

echo "== test-sweep-orphan-worktrees.sh =="
echo

BASE="/tmp/claude-sweep-$$"
SCR="$BASE/proj/sess/scratchpad"
REPOBASE="$(mktemp -d "${TMPDIR:-/tmp}/sweep-repo.XXXXXX")"
REPO="$REPOBASE/repo"
trap 'rm -rf "$BASE" "$REPOBASE"' EXIT
mkdir -p "$SCR" "$REPO"
git -C "$REPO" init -q
git -C "$REPO" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
for w in co-old co-fresh co-gone co-locked; do
  git -C "$REPO" worktree add -q --detach "$SCR/$w" HEAD
done
git -C "$REPO" worktree add -q --detach "$REPOBASE/outside-old" HEAD
git -C "$REPO" worktree lock "$SCR/co-locked"
touch -t 202001010000 "$SCR/co-old" "$SCR/co-locked" "$REPOBASE/outside-old"
rm -rf "$SCR/co-gone"

# Fixture asserted: without the four worktrees every "not listed" case passes for nothing.
n_wt=$(git -C "$REPO" worktree list --porcelain | grep -c '^worktree ' || true)
if [ "$n_wt" != 6 ] || [ ! -d "$SCR/co-old" ]; then
  echo "FATAL: fixture has $n_wt worktrees, expected 6"
  exit 1
fi

# The agent markers, in this order (SR-M-1 of #1658). The same list is pinned in the
# script and in TS for #1673; the row below fails when the script's copy drifts.
MARKERS="CLAUDECODE CLAUDE_CODE_SESSION_ID CLAUDE_CODE_CHILD_SESSION AGENT_ID OPENCODE GEMINI_CLI CODEX_THREAD_ID CODEX_SANDBOX"
assert_green "the script pins the agent-marker list verbatim, in order" \
  -- grep -qxF "AGENT_MARKERS=\"$MARKERS\"" "$SWEEP"

# This test itself runs inside an agent shell, so every marker is cleared for the owner runs.
UNSET=()
for m in $MARKERS; do UNSET+=(-u "$m"); done
sweep() { (cd "$REPO" && env "${UNSET[@]}" bash "$SWEEP" "$@"); }

assert_green "control: with every marker cleared the dry run runs" --contains 'dry run' -- sweep
for m in $MARKERS; do
  assert_red "refuses inside an agent ($m set, every other marker cleared)" --contains "refused — $m is set" \
    -- bash -c "cd '$REPO' && env ${UNSET[*]} $m=1 bash '$SWEEP' --days 0 --yes"
done
assert_green "an empty marker is not a marker (the owner's shell may export one empty)" --contains 'dry run' \
  -- bash -c "cd '$REPO' && env ${UNSET[*]} CLAUDECODE= bash '$SWEEP'"
assert_green "...and the refusals removed nothing" -- test -d "$SCR/co-old"

assert_red "a non-numeric --days is refused" --contains 'whole number' -- sweep --days abc

assert_contract "dry run lists the old scratch checkout" --contains "co-old (older than 3d)" -- sweep
assert_contract "dry run lists the missing scratch checkout" --contains "co-gone (missing)" -- sweep
assert_contract "dry run skips a locked one" --contains "co-locked (older than 3d, locked)" -- sweep
assert_contract "dry run does not list a fresh scratch checkout" --not-contains "co-fresh" -- sweep
assert_contract "dry run does not list an old checkout outside /tmp/claude-*" --not-contains "outside-old" -- sweep
assert_green "dry run removed nothing" -- test -d "$SCR/co-old"

assert_green "--yes runs clean" --contains "1 removed, 0 failed" -- sweep --yes
assert_red "--yes removed the old scratch checkout" -- test -d "$SCR/co-old"
assert_green "--yes kept the fresh one" -- test -d "$SCR/co-fresh"
assert_green "--yes kept the locked one" -- test -d "$SCR/co-locked"
assert_green "--yes kept the old one outside /tmp/claude-*" -- test -d "$REPOBASE/outside-old"
assert_contract "the missing one's record is pruned" --not-contains "co-gone" \
  -- git -C "$REPO" worktree list --porcelain

guard_test_summary "test-sweep-orphan-worktrees.sh"
