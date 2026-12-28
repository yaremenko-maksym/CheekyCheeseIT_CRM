#!/usr/bin/env bash
# hook-harness.sh — the three lines every .claude/hooks test needs, so they are
# not copy-pasted three times (task-guards-narrow-to-actual-launch, 2026-08-18).
#
# The subjects here are PreToolUse hooks, not scripts/devops/check-* guards:
# they read a tool-call JSON on stdin and answer with an exit code —
#   0  allow
#   2  BLOCK, and stdout carries {"decision":"block","reason":...}
#   2  with INTERNAL ERROR on stderr and no decision body: the hook's own analyzer
#      failed. NOT a verdict, but the command is refused, because nobody read it.
#
# That last distinction is the whole reason this file exposes the raw exit code
# instead of hiding it: a hook that dies on a bash syntax error also exits 2, so
# "non-zero" alone cannot tell a refusal from a crash. The tests therefore
# assert on the CONTRACT (the decision body, the `BLOCK` / `INTERNAL ERROR`
# markers), never on rc≠0 alone.
#
# Source AFTER lib/harness.sh (it uses $REPO_ROOT from there).
set -u

# A cwd that looks like an agent worktree — the launcher hooks only enforce
# inside .claude/worktrees/** and claude scratchpads, and the directory never
# has to exist for that check.
HOOK_TEST_WORKTREE="$REPO_ROOT/.claude/worktrees/agent-guard-test"

# $1 = hook path, $2 = command line, $3 = cwd (default: fake worktree)
hook_at() {
  local hook="$1" cmd="$2" cwd="${3:-$HOOK_TEST_WORKTREE}"
  CMD="$cmd" CWD="$cwd" python3 -I -B -c '
import json, os, sys
sys.stdout.write(json.dumps({
    "session_id": "guard-test",
    "tool_name": "Bash",
    "cwd": os.environ["CWD"],
    "tool_input": {"command": os.environ["CMD"]},
}))
' | bash "$hook"
}

# The exit code exactly: `assert_red` alone also accepts an exit 1, which does not block.
exits_2() {
  "$@"
  [ "$?" -eq 2 ]
}

# Feeds $2 (a JSON payload) to hook $1 with a python3 that cannot run first on PATH,
# which is a machine without python3 or with the Windows Store stub.
hook_without_python() {
  local hook="$1" json="$2" dir rc
  dir="$(mktemp -d)"
  printf '#!/bin/sh\nexit 127\n' >"$dir/python3"
  chmod +x "$dir/python3"
  printf '%s' "$json" | PATH="$dir:$PATH" bash "$hook"
  rc=$?
  rm -rf "$dir"
  return "$rc"
}

# Feeds hook $1 the bytes of printf FORMAT $2 under a UTF-8 locale, so a payload can
# carry a raw invalid byte (\xff) or a lone-surrogate JSON escape (\\ud800).
hook_raw() {
  printf "$2" | LC_ALL=C.UTF-8 bash "$1"
}

# Copies a hook into a scratch dir next to a DELIBERATELY BROKEN lib/cmdscan.py,
# so the "my analyzer died" branch can be exercised for real instead of read.
# Echoes the path of the copy.
hook_with_broken_lib() {
  local ws="$1" hook_name="$2"
  mkdir -p "$ws/broken/lib"
  cp "$REPO_ROOT/.claude/hooks/$hook_name" "$ws/broken/$hook_name"
  cp "$REPO_ROOT/.claude/hooks/lib/"*.py "$ws/broken/lib/"
  printf 'def scan(:\n    this is not python\n' >"$ws/broken/lib/cmdscan.py"
  printf '%s' "$ws/broken/$hook_name"
}

# Copies a hook and its whole lib/ into $ws/<tag>/, then breaks ONE lib file: $4 =
# "broken" overwrites it with code that does not parse, "missing" deletes it. Breaking
# the named analyzer itself is the point: a copy without lib/ also fails, so a case
# built that way passes for a reason it does not name. Echoes the path of the copy.
hook_with_lib_file() {
  local ws="$1" hook_name="$2" lib_file="$3" how="$4" dir="$1/$4-${3%.py}"
  [ -f "$REPO_ROOT/.claude/hooks/lib/$lib_file" ] || {
    echo "hook_with_lib_file: no lib/$lib_file in the repo" >&2
    return 1
  }
  mkdir -p "$dir/lib"
  cp "$REPO_ROOT/.claude/hooks/$hook_name" "$dir/$hook_name"
  cp "$REPO_ROOT/.claude/hooks/lib/"*.py "$dir/lib/"
  case "$how" in
    broken) printf 'def broken(:\n    this is not python\n' >"$dir/lib/$lib_file" ;;
    missing) rm -f "$dir/lib/$lib_file" ;;
    *) echo "hook_with_lib_file: unknown mode $how" >&2; return 1 ;;
  esac
  printf '%s' "$dir/$hook_name"
}

# A hook whose BASH is broken — the trap this class of guard already fell into:
# bash exits 2 on a syntax error, exactly like a block. Echoes its path.
hook_with_broken_bash() {
  local ws="$1"
  mkdir -p "$ws/brokenbash"
  printf '%s\n' '#!/bin/bash' 'set -u' 'if [ 1 = 1 ]; then' >"$ws/brokenbash/hook.sh"
  printf '%s' "$ws/brokenbash/hook.sh"
}

# Fix round 6 (#1659 SR-M-1 / CR-M-1): a glob that STARTS the command word after a wrapper
# (`command (r)m`) was split as a subshell and passed all three hooks. This table runs every
# wrapper cmdscan knows (read from WRAPPER_SPEC, so a new wrapper joins by itself) against
# every glob spelling a test passes. Oracle: where the LITERAL verb after the wrapper is
# refused, each glob spelling of it must be refused too; a cell whose literal form is allowed
# (`dev-ttl.sh vite` in the TTL gate) has nothing to keep. The caller pins how many cells are
# kept, so a wrapper whose literal form stops refusing cannot shrink the table unseen.
#   glob_wrapper_table <fn> <block marker> <literal verb> <argument tail> <kept> <spelling>...
glob_wrapper_table() {
  local fn="$1" marker="$2" literal="$3" tail="$4" want="$5"
  shift 5
  local wrappers w p g out nw cells=0 kept=0
  wrappers="$(CMDSCAN="$REPO_ROOT/.claude/hooks/lib/cmdscan.py" python3 -I -B -c '
import importlib.util, os
spec = importlib.util.spec_from_file_location("cmdscan", os.environ["CMDSCAN"])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
print("\n".join(sorted(m.WRAPPER_SPEC)))')"
  nw="$(printf '%s\n' "$wrappers" | grep -c . || true)"
  while IFS= read -r w; do
    case "$w" in
      chroot) p="chroot /" ;;
      flock) p="flock /tmp/l" ;;
      runuser | su) p="$w root" ;;
      script) p="script /dev/null" ;;
      timeout | gtimeout) p="$w 5" ;;
      *) p="$w" ;;
    esac
    out="$("$fn" "$p $literal$tail" 2>&1)"
    for g in "$@"; do
      cells=$((cells + 1))
      case "$out" in
        *"$marker"*)
          kept=$((kept + 1))
          assert_red "glob table: $p $g$tail" --contains "$marker" -- "$fn" "$p $g$tail"
          ;;
      esac
    done
  done <<<"$wrappers"
  assert_green "glob table: $nw wrappers read from cmdscan" -- test "$nw" -gt 0
  assert_green "glob table: $cells cells == $nw wrappers x $# spellings" \
    -- test "$cells" -eq $((nw * $#))
  assert_green "glob table: $kept cells refused literally (pinned $want)" -- test "$kept" -eq "$want"
}
