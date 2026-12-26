#!/bin/bash
# ECC stable id: post:bash:worktree-ledger
#
# Purpose: record who created a scratchpad worktree, AFTER git created it, so that
# pre:bash:cross-agent-blast can let its creator (and the main thread of the same
# session) remove it later while a sibling agent stays refused.
#
# Why a PostToolUse companion (backlog 227, 228, 234, 300, 322): the pre hook used to
# record when it SAW a literal `git worktree add`, before git ran. A failed add left a
# line for a tree never created; an add through a variable or behind `cd X &&` left no
# line, so its maker could not clean up; the main thread has no agent_id, so nothing it
# or its stranded children made was removable. Scratch checkouts accumulated.
#
# How: pre:bash:cross-agent-blast snapshots the worktree list into
# <scratch root>/.cross-agent-pending/<tool_use_id> for a command holding a worktree
# add. This hook lists the worktrees again and appends one ledger line per tree that is
# new, below this caller's scratch root, freshly created, and named by (or counted
# against) an add of this command. Rules and stated gaps: lib/worktree_ledger.py.
#
# Registered on PostToolUse AND PostToolUseFailure (matcher Bash): a non-zero exit of
# the whole command (`git worktree add ... && false`) routes the call to the failure
# event (Claude Code BashTool throws ShellError), yet the tree may exist.
#
# Not verified (CR-L-1 of #1658): with `run_in_background: true` this hook may fire
# before git has created the tree. Then the snapshot is consumed and nothing is recorded,
# so the creator cannot remove its own tree. That fails closed (it only refuses more);
# run a `git worktree add` in the foreground.
#
# Contract: observation only. Reads the payload on stdin, always exits 0, prints
# nothing; every bookkeeping error is swallowed (a hook that fails over a ledger write
# would break the tool call it only observes). Advisory by construction: it has no
# refusal path. Test: scripts/devops/tests/test-post-bash-worktree-ledger.sh
set -u

INPUT=$(cat)

# Hot path: almost no Bash call mentions a worktree, and those skip python entirely.
# `[!s]`: the payload also holds the cwd, and that of most agents has `/worktrees/` in it.
# A letter of the word can be a JSON \u00xx. A split spelling (`work""tree`) is missed: its
# tree is not recorded, so its creator cannot remove it later (stricter, never wider).
case "$INPUT" in
*worktree[!s]* | *\\u00[67]*) ;;
*) exit 0 ;;
esac

SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
printf '%s' "$INPUT" | PYTHONDONTWRITEBYTECODE=1 CMDSCAN_LIB="$SELF_DIR/lib" \
  python3 -I -B "$SELF_DIR/lib/worktree_ledger.py" post >/dev/null 2>&1
exit 0
