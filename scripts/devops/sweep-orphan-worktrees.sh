#!/usr/bin/env bash
# sweep-orphan-worktrees.sh — the OWNER's sweep of stranded agent scratch checkouts
# (backlog 277). Lists, and with --yes removes, worktrees of this repository that sit in a
# Claude session scratch directory (/tmp/claude-*/) whose directory is missing or older
# than N days.
#
# WHY THE OWNER. An agent cannot judge whether a sibling's checkout is abandoned
# (agent-isolation.md rule 6), and pre:bash:cross-agent-blast refuses it. The session main
# thread can remove its own session's subagent checkouts (ledger v2). Everything else —
# checkouts of sessions that ended — accumulates until a human runs this. It refuses to run
# inside an agent (any marker in AGENT_MARKERS set), and pre:bash:cross-agent-blast refuses
# running it from an agent's Bash tool (OWNER-SWEEP), since `env -i` clears every marker.
#
# Usage: scripts/devops/sweep-orphan-worktrees.sh [--days N] [--yes]
#   default   dry run: print one line per candidate, remove nothing
#   --days N  age threshold in days (default 3), by the directory's mtime
#   --yes     remove each candidate by its literal path (`git worktree remove --force`),
#             one at a time, then `git worktree prune` once (it drops the records of
#             missing directories)
# Locked worktrees are listed and skipped: a lock is someone's explicit "keep".
# Test: scripts/devops/tests/test-sweep-orphan-worktrees.sh
set -euo pipefail

# Agent shells never carry AGENT_ID (it exists only in a hook payload); they carry these.
# Any one set non-empty refuses. The same list, in the same order, is pinned in TS for
# #1673 and in test-sweep-orphan-worktrees.sh: change all three together.
AGENT_MARKERS="CLAUDECODE CLAUDE_CODE_SESSION_ID CLAUDE_CODE_CHILD_SESSION AGENT_ID OPENCODE GEMINI_CLI CODEX_THREAD_ID CODEX_SANDBOX"
for marker in $AGENT_MARKERS; do
  if [ -n "${!marker:-}" ]; then
    echo "sweep-orphan-worktrees: refused — $marker is set, so this runs inside an agent." >&2
    echo "This sweep is the owner's, from a plain terminal; an agent reports a stranded" >&2
    echo "checkout to its session main thread instead." >&2
    exit 2
  fi
done

days=3 yes=0
while [ $# -gt 0 ]; do
  case "$1" in
    --days)
      days="${2:-}"
      shift 2
      ;;
    --yes)
      yes=1
      shift
      ;;
    -h | --help)
      sed -n '2,20p' "$0"
      exit 0
      ;;
    *)
      echo "sweep-orphan-worktrees: unknown argument: $1" >&2
      exit 64
      ;;
  esac
done
case "$days" in
  '' | *[!0-9]*)
    echo "sweep-orphan-worktrees: --days needs a whole number, got '$days'" >&2
    exit 64
    ;;
esac

listing="$(git worktree list --porcelain)"
[ -n "$listing" ] || {
  echo "sweep-orphan-worktrees: git worktree list printed nothing" >&2
  exit 1
}

n_cand=0 n_removed=0 n_failed=0
path="" locked=0
flush() {
  [ -n "$path" ] || return 0
  case "$path" in
    /tmp/claude-*/* | /private/tmp/claude-*/*) ;;
    *) return 0 ;;
  esac
  local why=""
  if [ ! -d "$path" ]; then
    why="missing"
  elif [ -n "$(find "$path" -maxdepth 0 -mtime "+$days")" ]; then
    why="older than ${days}d"
  else
    return 0
  fi
  if [ "$locked" = 1 ]; then
    echo "SKIP    $path ($why, locked)"
    return 0
  fi
  n_cand=$((n_cand + 1))
  if [ "$yes" = 0 ]; then
    echo "ORPHAN  $path ($why)"
  elif [ "$why" = "missing" ]; then
    echo "PRUNE   $path (missing: dropped by the prune below)"
  elif git worktree remove --force "$path"; then
    echo "REMOVED $path ($why)"
    n_removed=$((n_removed + 1))
  else
    echo "FAILED  $path ($why)" >&2
    n_failed=$((n_failed + 1))
  fi
}

while IFS= read -r line; do
  case "$line" in
    "worktree "*)
      flush
      path="${line#worktree }" locked=0
      ;;
    locked | "locked "*) locked=1 ;;
  esac
done <<<"$listing"
flush

if [ "$yes" = 1 ]; then
  git worktree prune
  echo "sweep: $n_cand candidate(s), $n_removed removed, $n_failed failed, prune done"
else
  echo "sweep (dry run): $n_cand candidate(s); re-run with --yes to remove them"
fi
[ "$n_failed" = 0 ]
