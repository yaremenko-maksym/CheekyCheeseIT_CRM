#!/usr/bin/env bash
# test-pre-bash-cross-agent-blast.sh — proves .claude/hooks/pre-bash-cross-agent-blast.sh
# refuses the three blast-radius commands it was written for, and stays silent
# on the legitimate work that looks like them.
#
# WHY IT HAD NO TEST HERE UNTIL 2026-09-01, DESPITE HAVING 42 CASES. The cases
# live in .claude/hooks/tests/cross-agent-hooks-smoke.sh, and until today NO
# WORKFLOW REFERENCED THAT FILE — `grep -rn cross-agent-hooks-smoke .github`
# returned nothing. Forty-two real cases, run only when a human remembered to
# run them by hand. The meta-guard could not have said so either: its inventory
# was `scripts/devops/check-*`, so no hook was in its field of view at all.
#
# This file closes both halves. It runs the existing smoke (so CI executes
# those 42 cases on every PR that touches code, via run-guard-tests.sh, which
# is inside a REQUIRED check), and it carries its own harness-native cases so
# the meta-guard's negative-assertion rule is satisfied by a real red rather
# than by a delegation.
#
# The smoke is portable despite hardcoding an absolute owner path: this hook
# reads `cwd` from the PAYLOAD, not from $PWD or `git rev-parse`, and analyses
# it as a STRING. Verified on 2026-09-01 — the paths it names
# (.claude/worktrees/agent-MINE, agent-OTHER) do not exist on disk and it passes
# anyway, so it decides the same way on a runner where they also do not exist.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"
. "$SELF_DIR/lib/hook-harness.sh"

HOOK="$REPO_ROOT/.claude/hooks/pre-bash-cross-agent-blast.sh"
SMOKE="$REPO_ROOT/.claude/hooks/tests/cross-agent-hooks-smoke.sh"

echo "== test-pre-bash-cross-agent-blast.sh =="
echo

if ! bash -n "$HOOK" 2>/dev/null; then
  echo "FATAL: syntax error in $HOOK"
  bash -n "$HOOK"
  exit 1
fi

# Path strings only — nothing here is created on disk, and nothing needs to be.
FAKE_REPO="/fake/repo/CheekyCheeseIT_CRM"
MINE="$FAKE_REPO/.claude/worktrees/agent-MINE"
OTHER="$FAKE_REPO/.claude/worktrees/agent-OTHER"

# $1 = cwd reported in the payload, $2 = command
run_hook() {
  local cwd="$1" cmd="$2"
  local json
  # The exclusion stops Git Bash rewriting /fake/x in argv, so the payload holds the path as given.
  json=$(MSYS2_ARG_CONV_EXCL='*' python3 -c 'import json,sys; print(json.dumps({"hook_event_name":"PreToolUse","tool_name":"Bash","cwd":sys.argv[1],"tool_input":{"command":sys.argv[2]}}))' "$cwd" "$cmd")
  printf '%s' "$json" | bash "$HOOK"
}

# ── refusals: one per incident this hook exists for ───────────────────────────

assert_red "pkill -f kills every agent's processes, not mine -> BLOCK (PR #547)" \
  --contains '"decision": "block"' \
  -- run_hook "$MINE" 'pkill -f "apps/api/dist/main"'

# The reason text crosses a pipe from the analyzer to the message block. On Windows
# that pipe used the locale code page, so the JSON carried mojibake escapes
# (\u00e1\u00fc...) instead of the analyzer's own non-ASCII character, the em dash
# (U+2014) asserted below. Red on Windows before the fix.
assert_red "the analyzer reason reaches the refusal as UTF-8, not in the locale code page" \
  --contains '\u2014 this is NOT your worktree' \
  -- run_hook "$MINE" "git worktree remove --force $OTHER"

assert_red "removing another agent's worktree -> BLOCK (PR #544)" \
  --contains '"decision": "block"' \
  -- run_hook "$MINE" "git worktree remove --force $OTHER"

assert_red "RTK-wrapped removal of another agent's worktree -> BLOCK (token-economy: rtk is a transparent wrapper)" \
  --contains '"decision": "block"' \
  -- run_hook "$MINE" "rtk git worktree remove --force $OTHER"

assert_red "RTK bypass-wrapped removal of another agent's worktree -> BLOCK" \
  --contains '"decision": "block"' \
  -- run_hook "$MINE" "rtk bypass git worktree remove --force $OTHER"

assert_red "SR-H-1: rtk test wrapping a foreign worktree removal -> BLOCK" \
  --contains '"decision": "block"' \
  -- run_hook "$MINE" "rtk test git worktree remove --force $OTHER"

assert_red "SR-H-1: rtk err wrapping a foreign worktree removal -> BLOCK" \
  --contains '"decision": "block"' \
  -- run_hook "$MINE" "rtk err git worktree remove --force $OTHER"

assert_red "SR-H-1: rtk run wrapping a foreign worktree removal -> BLOCK" \
  --contains '"decision": "block"' \
  -- run_hook "$MINE" "rtk run git worktree remove --force $OTHER"

assert_red "SR-H-1: rtk summary wrapping a foreign worktree removal -> BLOCK" \
  --contains '"decision": "block"' \
  -- run_hook "$MINE" "rtk summary git worktree remove --force $OTHER"

assert_red "SR-H-1: rtk bypass with a flag wrapping a foreign worktree removal -> BLOCK" \
  --contains '"decision": "block"' \
  -- run_hook "$MINE" "rtk bypass -v git worktree remove --force $OTHER"

assert_red "SR-H-1: rtk run -c shell string wrapping a foreign worktree removal -> BLOCK" \
  --contains '"decision": "block"' \
  -- run_hook "$MINE" "rtk run -c \"git worktree remove --force $OTHER\""

assert_red "SR-H-1: rtk test --shell string wrapping a foreign worktree removal -> BLOCK" \
  --contains '"decision": "block"' \
  -- run_hook "$MINE" "rtk test --shell sh \"git worktree remove --force $OTHER\""

assert_red "SR-H-3: rtk bypass one quoted string wrapping a foreign worktree removal -> BLOCK" \
  --contains '"decision": "block"' \
  -- run_hook "$MINE" "rtk bypass 'git worktree remove --force $OTHER'"

assert_red "SR-H-3: rtk test one quoted string wrapping a foreign worktree removal -> BLOCK" \
  --contains '"decision": "block"' \
  -- run_hook "$MINE" "rtk test 'git worktree remove --force $OTHER'"

assert_red "SR-H-3: rtk -v summary one quoted string wrapping a foreign worktree removal -> BLOCK" \
  --contains '"decision": "block"' \
  -- run_hook "$MINE" "rtk -v summary 'git worktree remove --force $OTHER'"

assert_red "mutating another agent's tree -> BLOCK (PR #551)" \
  --contains '"decision": "block"' \
  -- run_hook "$MINE" "cd $OTHER && git checkout -- apps/api/src/x.ts"

assert_red "writing into the shared checkout -> BLOCK (MAIN contamination)" \
  --contains '"decision": "block"' \
  -- run_hook "$MINE" "echo hack > $FAKE_REPO/apps/web/src/x.ts"

# ── the same command, written the way people actually write it (2026-09-02) ───
# The literal form above was refused. The loop below — the orchestrator's own
# cleanup, twice in one session — was not, and it removed two live reviewer
# checkouts. Two independent blindnesses stacked: the target was a variable the
# hook cannot expand, and the loop body put `do` in command position so no
# predicate even looked. A guard that only sees the form nobody writes is a
# guard that has never run.

assert_red "target via a variable -> BLOCK: ownership cannot be established" \
  --contains 'WORKTREE-OPAQUE' \
  -- run_hook "$MINE" 'git worktree remove --force "$W"'

assert_red "the cleanup loop that cost two reviewers their trees -> BLOCK" \
  --contains 'WORKTREE-OPAQUE' \
  -- run_hook "$MINE" 'for w in $(git worktree list --porcelain | awk "/^worktree /{print \$2}"); do git worktree remove --force "$w"; done'

assert_red "pkill hidden behind the \`do\` of a loop body -> BLOCK" \
  --contains 'BROADCAST-KILL' \
  -- run_hook "$MINE" 'while read p; do pkill -f "$p"; done < /tmp/list'

# ── the refusal MESSAGE, as the agent actually receives it ───────────────────
# The text is half the guard: a block that does not say what to do instead is a
# block people route around. It is assembled inside a double-quoted
# `python3 -c "..."`, where a backtick is COMMAND SUBSTITUTION — so the line
# naming the two forbidden commands was EXECUTED by the shell on every refusal
# (`pkill -f` and `killall`, both saved only by requiring an argument) and
# replaced with their empty stdout. Rendered, that line read
# "  /  cannot tell your processes from others'." for as long as the hook existed.
#
# This must assert on the DECODED reason, not on the harness's raw capture:
# the capture merges stderr, and the defect itself writes `killall`'s usage
# text there — so a naive `--contains killall` against the raw capture passes
# while the message says nothing. Verified both ways on 2026-09-02.
# The reason is printed as UTF-8 whatever the console code page is (backlog 424): on a
# cp1252 Windows console print() raised on a non-cp1252 character, the except swallowed
# it, and the reason came out empty, so a `--not-contains` passed on nothing.
decode_reason() {
  python3 -c '
import json, sys
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
try:
    print(json.load(sys.stdin).get("reason", ""))
except Exception:
    pass'
}
run_hook_reason() {
  run_hook "$1" "$2" 2>/dev/null | decode_reason
}

# U+2192 and U+1F6AB are not in cp1252.
decode_canned_cp1252() { printf '%s' "$1" | PYTHONIOENCODING=cp1252 decode_reason; }
assert_contract "the decoded reason survives a cp1252 console (backlog 424)" \
  --contains 'refused: pkill -f' \
  -- decode_canned_cp1252 '{"reason": "refused: pkill -f \u2192 \ud83d\udeab"}'

assert_contract "the refusal NAMES the commands it forbids (no backtick substitution)" \
  --contains 'pkill -f' \
  --contains 'killall' \
  --not-contains 'usage:' \
  -- run_hook_reason "$MINE" 'pkill -f node'

# ── silence: the half that keeps the gate worth having ────────────────────────
# A gate that refuses legitimate work trains people to route around it — the
# documented reason (backlog 63) the live-db guard was narrowed. These cases
# are as load-bearing as the refusals above.

assert_green "kill <PID> — the prescribed replacement — passes" \
  --not-contains '"decision": "block"' \
  -- run_hook "$MINE" 'kill 12345'

assert_green "grep for the word pkill is an argument, not a command" \
  --not-contains '"decision": "block"' \
  -- run_hook "$MINE" 'grep -rn "pkill" .claude/hooks/'

assert_green "pkill inside non-ASCII prose is data, not a command" \
  --not-contains '"decision": "block"' \
  -- run_hook "$MINE" 'echo "не запускай pkill -f node"'

assert_green "removing MY OWN worktree passes" \
  --not-contains '"decision": "block"' \
  -- run_hook "$MINE" "git worktree remove $MINE"

# A Cyrillic command (SO-sonnet-L of #1314). On Windows python read its stdin in the
# locale code page: CWD came in by the environment as real text and the command as
# mojibake, so the hook took my own tree for a foreign one (an escaped payload) or died
# printing an undecodable byte (a raw UTF-8 one). Both were red there before stdin was
# set to UTF-8. Built from \x escapes so this file adds no Cyrillic letters.
CYR_X='\xd0\x98\xd0\xb2\xd0\xb0\xd0\xbd'
MINE_CYR="$FAKE_REPO/.claude/worktrees/agent-$(printf "$CYR_X")"
MINE_CYR_X="$FAKE_REPO/.claude/worktrees/agent-$CYR_X"
assert_green "removing MY OWN Cyrillic-named worktree passes (escaped payload)" \
  -- run_hook "$MINE_CYR" "git worktree remove --force $MINE_CYR"
assert_green "removing MY OWN Cyrillic-named worktree passes (raw UTF-8 payload)" \
  -- hook_raw "$HOOK" '{"tool_name":"Bash","cwd":"'"$MINE_CYR_X"'","tool_input":{"command":"git worktree remove --force '"$MINE_CYR_X"'"}}'
assert_green "removing ANOTHER worktree from a Cyrillic-named one: exit 2 by the predicate, not a crash" \
  --contains '"decision": "block"' --contains '[WORKTREE-REMOVE]' --not-contains 'INTERNAL ERROR' \
  -- exits_2 hook_raw "$HOOK" '{"tool_name":"Bash","cwd":"'"$MINE_CYR_X"'","tool_input":{"command":"git worktree remove --force '"$OTHER"' # '"$CYR_X"'"}}'

assert_green "READING another worktree is not gated" \
  --not-contains '"decision": "block"' \
  -- run_hook "$MINE" "cat $OTHER/README.md"

assert_green "the owner's documented zombie sweep still runs" \
  --not-contains '"decision": "block"' \
  -- run_hook "$MINE" "pgrep -f 'worktrees[/]agent-' | xargs kill -9"

# The non-literal refusal is scoped to `git worktree remove` on purpose. An
# ordinary mutator with a variable target has an overwhelming benign majority
# (own tree, own scratchpad) and no cheap remedy to offer — refusing it would be
# the trust-burning false positive the hook's own header argues against. This
# case pins the scope: it goes red if a later "hardening" widens the rule.
assert_green "ordinary mutator with a variable target stays silent" \
  --not-contains '"decision": "block"' \
  -- run_hook "$MINE" 'rm -rf "$TMPDIR/worktree-cache"'

assert_green "creating MY OWN checkout by variable stays silent" \
  --not-contains '"decision": "block"' \
  -- run_hook "$MINE" 'git worktree add --detach "$SCRATCH/checkout" abc123'

# ── a reviewer removing its OWN scratchpad checkout (2026-10-17/18) ──────────
# A read-only agent gets no worktree, so own_wt is empty for every reviewer and
# the checkout it made under the session scratchpad came out "not your worktree".
# Six reviewers in one session could not clean up after themselves.
#
# The scratchpad is SHARED between sibling agents of a session (measured: one
# flat directory, 190 entries, ~10 agents), so the path cannot say whose a
# checkout is and the first version of this widening — keyed on the path — let a
# reviewer remove a security reviewer's checkout. Ownership is recorded instead,
# against the one per-agent field the payload carries (agent_id) plus the session.
# Ledger v2 (backlog 227): the PRE hook records nothing; post:bash:worktree-ledger
# records after git really created the tree (proved with real git in
# test-post-bash-worktree-ledger.sh). Here the lines are seeded as it writes them.
MY_SESSION="/tmp/claude-999/-fake-repo-CheekyCheeseIT-CRM/11111111-1111-1111-1111-111111111111"
OTHER_SESSION="/tmp/claude-999/-fake-repo-CheekyCheeseIT-CRM/22222222-2222-2222-2222-222222222222"
# Portable mktemp, as guard_test_workspace() in lib/harness.sh already does it:
# `mktemp -t <prefix>` is a BSD shorthand and GNU coreutils exits 1 on it ("too
# few X's in template"), which is what made this file pass locally and fail in CI.
OWNERS_LEDGER="$(mktemp "${TMPDIR:-/tmp}/guard-owners.XXXXXX")"
# A scratch-shaped root this test owns, for the one case that depends on what is
# actually on disk. The /tmp/claude-<something>/<a>/<b> shape is what the hook
# recognises as a scratchpad; the pid keeps concurrent runs apart. Spelled /tmp,
# not /private/tmp: Linux has no /private and a non-root user cannot create it.
LIVE_SESS="/tmp/claude-guard-$$/proj/sess"
mkdir -p "$LIVE_SESS/scratchpad/sibling-live"
trap 'rm -f "$OWNERS_LEDGER"; rm -rf "/tmp/claude-guard-$$"' EXIT

# The fixture is asserted, not assumed: when the ledger is unwritable or the live
# directory is missing, recording dies and this suite does not go red — it
# INVERTS (allow-cases red, block-cases green for the wrong reason).
if [ -z "$OWNERS_LEDGER" ] || ! : >>"$OWNERS_LEDGER" 2>/dev/null; then
  echo "FATAL: ownership ledger fixture is not writable (OWNERS_LEDGER='$OWNERS_LEDGER')"
  exit 1
fi
if [ ! -d "$LIVE_SESS/scratchpad/sibling-live" ]; then
  echo "FATAL: fixture directory $LIVE_SESS/scratchpad/sibling-live was not created"
  exit 1
fi

# $1 = agent_id, $2 = cwd, $3 = command
run_hook_as() {
  local agent="$1" cwd="$2" cmd="$3"
  local json
  json=$(MSYS2_ARG_CONV_EXCL='*' python3 -c 'import json,sys; print(json.dumps({"hook_event_name":"PreToolUse","tool_name":"Bash","cwd":sys.argv[1],"agent_id":sys.argv[2],"tool_input":{"command":sys.argv[3]}}))' "$cwd" "$agent" "$cmd")
  printf '%s' "$json" | CROSS_AGENT_WORKTREE_OWNERS="$OWNERS_LEDGER" bash "$HOOK"
}

# $1 = agent_id ("" = main thread), $2 = session_id, $3 = cwd, $4 = command
run_hook_sess() {
  local json
  json=$(MSYS2_ARG_CONV_EXCL='*' python3 -c '
import json, sys
aid, sid, cwd, cmd = sys.argv[1:5]
d = {"hook_event_name": "PreToolUse", "tool_name": "Bash", "cwd": cwd, "session_id": sid,
     "tool_input": {"command": cmd}}
if aid:
    d["agent_id"] = aid
print(json.dumps(d))' "$1" "$2" "$3" "$4")
  printf '%s' "$json" | CROSS_AGENT_WORKTREE_OWNERS="$OWNERS_LEDGER" bash "$HOOK"
}

MY_SID=11111111-1111-1111-1111-111111111111
# seed <agent or -> <session> <path>: a v2 line exactly as the post hook writes it
seed() { printf '%s\t%s\t%s\n' "$1" "$2" "$3" >>"$OWNERS_LEDGER"; }
ledger_lines() { cat "$OWNERS_LEDGER"; }

assert_green "creating my checkout at a literal path is not blocked" \
  --not-contains '"decision": "block"' \
  -- run_hook_as agent-A "$MY_SESSION/scratchpad" "git worktree add --detach $MY_SESSION/scratchpad/co-A deadbeef"

# Asserted on the LEDGER (backlog 227): the pre hook runs BEFORE git and cannot know
# the add will succeed, so it must write nothing — a failed add then leaves no line.
assert_contract "the PRE hook wrote no ledger line for that add" \
  --not-contains "$MY_SESSION/scratchpad/co-A" \
  -- ledger_lines

seed agent-A "$MY_SID" "$MY_SESSION/scratchpad/co-A"

assert_green "removing the checkout recorded against MY agent_id passes" \
  --not-contains '"decision": "block"' \
  -- run_hook_as agent-A "$MY_SESSION/scratchpad" "git worktree remove --force $MY_SESSION/scratchpad/co-A"

assert_red "a SIBLING of the same session cannot remove it -> BLOCK (CR-M-1)" \
  --contains 'WORKTREE-UNRECORDED' \
  -- run_hook_as agent-B "$MY_SESSION/scratchpad" "git worktree remove --force $MY_SESSION/scratchpad/co-A"

assert_red "a record of X does not cover X-notes -> BLOCK (prefix boundary)" \
  --contains 'WORKTREE-UNRECORDED' \
  -- run_hook_as agent-A "$MY_SESSION/scratchpad" "git worktree remove --force $MY_SESSION/scratchpad/co-A-notes"

# History (L-1): a PreToolUse hook recorded BEFORE git ran, and an `add` aimed at a
# live sibling checkout wrote a line claiming it — PR #544 between siblings, in two
# commands. The pre hook now records nothing at all; the case stays as a regression pin.
assert_green "an add aimed at an EXISTING tree stays silent (git refuses it, not this hook)" \
  --not-contains '"decision": "block"' \
  -- run_hook_as agent-A "$LIVE_SESS/scratchpad" "git worktree add --detach $LIVE_SESS/scratchpad/sibling-live deadbeef"

assert_red "...and records nothing, so removing that live tree is still refused -> BLOCK (L-1)" \
  --contains 'WORKTREE-UNRECORDED' \
  -- run_hook_as agent-A "$LIVE_SESS/scratchpad" "git worktree remove --force $LIVE_SESS/scratchpad/sibling-live"

# Windows only (SR-M-1 / CR-L-3 of #1317): native python sees no Git Bash path, so the
# existence test above goes through a conversion, and a conversion that fails must
# count as "exists", never as "absent, record it". Each case uses its own agent id so
# a record left by another case cannot decide it.
case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*)
    FAKE_CYG="$(mktemp -d "${TMPDIR:-/tmp}/guard-fake-cygpath.XXXXXX")"
    cp /usr/bin/false.exe "$FAKE_CYG/cygpath.exe"
    # Asserted (CR3-L-5): a failed copy would leave the real cygpath first on PATH,
    # and the case would pass for the wrong reason.
    if [ ! -x "$FAKE_CYG/cygpath.exe" ] || "$FAKE_CYG/cygpath.exe" -w /tmp >/dev/null 2>&1; then
      echo "FATAL: fake cygpath at $FAKE_CYG/cygpath.exe is missing or does not fail"
      exit 1
    fi
    PATH="$FAKE_CYG:$PATH" run_hook_as agent-W1 "$LIVE_SESS/scratchpad" \
      "git worktree add --detach $LIVE_SESS/scratchpad/sibling-live deadbeef" >/dev/null 2>&1
    assert_red "[windows] cygpath failing: an add onto a live tree records nothing, its remove is refused" \
      --contains 'WORKTREE-UNRECORDED' \
      -- run_hook_as agent-W1 "$LIVE_SESS/scratchpad" "git worktree remove --force $LIVE_SESS/scratchpad/sibling-live"
    rm -rf "$FAKE_CYG"

    # The name SR used: every byte of it decodes in cp1251, so a wrong decoding gives a
    # plausible wrong path (absent, recorded) rather than a crash.
    LIVE_CYR="$LIVE_SESS/scratchpad/$(printf '\xd1\x80\xd0\xb5\xd0\xb2\xd1\x8c\xd1\x8e')-co"
    mkdir -p "$LIVE_CYR"
    run_hook_as agent-W2 "$LIVE_SESS/scratchpad" "git worktree add --detach $LIVE_CYR deadbeef" >/dev/null 2>&1
    assert_red "[windows] a live sibling with a Cyrillic name is seen as existing, its remove is refused" \
      --contains 'WORKTREE-UNRECORDED' \
      -- run_hook_as agent-W2 "$LIVE_SESS/scratchpad" "git worktree remove --force $LIVE_CYR"
    # No /c/... case: a recordable path is always under the /tmp/claude-* scratchpad,
    # so a /c/... spelling is out of scope before any conversion is asked.
    ;;
  *)
    echo "SKIP  [windows] Git Bash path conversion before the existence test: not Windows ($(uname -s))"
    ;;
esac

# A name the Windows code page cannot encode (SR-L-1 of #1317): the ledger is UTF-8,
# so recording it does not crash the analyzer into a false refusal.
FRESH_CJK="$MY_SESSION/scratchpad/$(printf '\xe6\x97\xa5\xe6\x9c\xac')-fresh-co"
assert_green "an add of a checkout with a CJK name is not a crash" \
  --not-contains 'INTERNAL ERROR' --not-contains '"decision": "block"' \
  -- run_hook_as agent-A "$MY_SESSION/scratchpad" "git worktree add --detach $FRESH_CJK deadbeef"
seed agent-A "$MY_SID" "$FRESH_CJK"
assert_green "...and its creator may remove it" \
  --not-contains 'INTERNAL ERROR' --not-contains '"decision": "block"' \
  -- run_hook_as agent-A "$MY_SESSION/scratchpad" "git worktree remove --force $FRESH_CJK"

# A quoted newline, tab or line separator in an add target (SR3-M-1 of #1317) used
# to write ledger lines the existence test never saw: a line claiming a live sibling,
# or the scratch root (every sibling then "mine"). Such a target is never recorded.
SCR="$LIVE_SESS/scratchpad"
NL=$'\n' TAB=$'\t' LS="$(printf '\xe2\x80\xa8')"
run_hook_as agent-S1 "$SCR" "git worktree add --detach \"$SCR/x${NL}agent-S1${TAB}$SCR/sibling-live\" deadbeef" >/dev/null 2>&1
assert_red "a newline in an add target cannot inject a ledger line for a live sibling -> BLOCK" \
  --contains 'WORKTREE-UNRECORDED' \
  -- run_hook_as agent-S1 "$SCR" "git worktree remove --force $SCR/sibling-live"
run_hook_as agent-S2 "$SCR" "git worktree add --detach \"$SCR/x${NL}agent-S2${TAB}$SCR\" deadbeef" >/dev/null 2>&1
assert_red "...nor a line for the scratch root itself -> BLOCK" \
  --contains 'WORKTREE-UNRECORDED' \
  -- run_hook_as agent-S2 "$SCR" "git worktree remove --force $SCR/sibling-live"
run_hook_as agent-S3 "$SCR" "git worktree add --detach \"$SCR/x${LS}agent-S3${TAB}$SCR/sibling-live\" deadbeef" >/dev/null 2>&1
assert_red "...nor through U+2028, which splitlines() reads as a line break -> BLOCK" \
  --contains 'WORKTREE-UNRECORDED' \
  -- run_hook_as agent-S3 "$SCR" "git worktree remove --force $SCR/sibling-live"

# A ledger line an older version wrote in cp1251 is not UTF-8. Reading it used to
# crash the analyzer, and the hook then refused every scratch remove with INTERNAL ERROR.
CP_LEDGER="$(mktemp "${TMPDIR:-/tmp}/guard-owners-cp.XXXXXX")"
# cp1251 for U+0440 U+0435 U+0432; 0xf0 opens a 4-byte UTF-8 sequence, 0xe5 cannot continue it
printf 'agent-C\t%s/\xf0\xe5\xe2-old\n' "$MY_SESSION/scratchpad" >"$CP_LEDGER"
run_hook_cp() { OWNERS_LEDGER="$CP_LEDGER" run_hook_as "$@"; }
printf 'agent-C\t%s\t%s\n' "$MY_SID" "$MY_SESSION/scratchpad/co-C" >>"$CP_LEDGER"
assert_green "a legacy non-UTF-8 ledger line does not crash the analyzer: the creator may remove its tree" \
  --not-contains 'INTERNAL ERROR' --not-contains '"decision": "block"' \
  -- run_hook_cp agent-C "$MY_SESSION/scratchpad" "git worktree remove --force $MY_SESSION/scratchpad/co-C"
rm -f "$CP_LEDGER"

# A ledger line naming the scratch root itself (3694da26 could be made to write one)
# must not cover every sibling below it: is_owned re-checks "strictly below".
ROOT_LEDGER="$(mktemp "${TMPDIR:-/tmp}/guard-owners-root.XXXXXX")"
printf 'agent-R\t%s\n' "$LIVE_SESS" >"$ROOT_LEDGER"
run_hook_root() { OWNERS_LEDGER="$ROOT_LEDGER" run_hook_as "$@"; }
assert_red "a ledger line for the scratch root does not authorise removing a sibling -> BLOCK" \
  --contains 'WORKTREE-UNRECORDED' \
  -- run_hook_root agent-R "$SCR" "git worktree remove --force $SCR/sibling-live"
rm -f "$ROOT_LEDGER"

# ── 423: lines the ledger may hold but that grant nothing ────────────────────
seed agent-Z "$MY_SID" "$MY_SESSION/scratchpad"
assert_red "423: a line naming <session>/scratchpad does not cover a sibling below it -> BLOCK" \
  --contains 'WORKTREE-UNRECORDED' \
  -- run_hook_as agent-Z "$MY_SESSION/scratchpad" "git worktree remove --force $MY_SESSION/scratchpad/sib-z"
seed agent-Y "$MY_SID" "$MY_SESSION/scratchpad/work"
assert_red "423: a line naming my cwd's ancestor is ignored -> BLOCK" \
  --contains 'WORKTREE-UNRECORDED' \
  -- run_hook_as agent-Y "$MY_SESSION/scratchpad/work/mine" "git worktree remove --force $MY_SESSION/scratchpad/work/sib-y"
assert_green "...while the same line still grants it from a cwd outside that directory" \
  --not-contains '"decision": "block"' \
  -- run_hook_as agent-Y "$MY_SESSION/scratchpad" "git worktree remove --force $MY_SESSION/scratchpad/work/sib-y"

# ── an old 2-field line, and who a v2 line grants ─────────────────────────────
printf 'agent-Old\t%s\n' "$MY_SESSION/scratchpad/co-old" >>"$OWNERS_LEDGER"
assert_green "an old 2-field line is still honoured for its agent" \
  --not-contains '"decision": "block"' \
  -- run_hook_sess agent-Old "$MY_SID" "$MY_SESSION/scratchpad" "git worktree remove --force $MY_SESSION/scratchpad/co-old"
# The main thread's cwd is its T3 worktree; it has to exist for the context gate.
T3_CWD="$(mktemp -d "${TMPDIR:-/tmp}/guard-t3.XXXXXX")/.t3/worktrees/CheekyCheeseIT_CRM/t3-main"
mkdir -p "$T3_CWD"
assert_red "...but grants nothing to the main thread, even of the same session -> BLOCK" \
  --contains 'WORKTREE-UNRECORDED' \
  -- run_hook_sess "" "$MY_SID" "$T3_CWD" "git worktree remove --force $MY_SESSION/scratchpad/co-old"
seed agent-K "$MY_SID" "$MY_SESSION/scratchpad/co-K"
assert_green "228: the main thread of the SAME session removes its child's tree" \
  --not-contains '"decision": "block"' \
  -- run_hook_sess "" "$MY_SID" "$T3_CWD" "git worktree remove --force $MY_SESSION/scratchpad/co-K"
assert_red "the main thread of ANOTHER session is refused -> BLOCK" \
  --contains 'WORKTREE-REMOVE' \
  -- run_hook_sess "" 22222222-2222-2222-2222-222222222222 "$T3_CWD" "git worktree remove --force $MY_SESSION/scratchpad/co-K"
assert_red "a subagent of the same session with another agent_id is refused -> BLOCK" \
  --contains 'WORKTREE-UNRECORDED' \
  -- run_hook_sess agent-other "$MY_SID" "$MY_SESSION/scratchpad" "git worktree remove --force $MY_SESSION/scratchpad/co-K"
assert_red "a line of the same agent_id in ANOTHER session grants nothing -> BLOCK" \
  --contains 'WORKTREE-UNRECORDED' \
  -- run_hook_sess agent-K 33333333-3333-3333-3333-333333333333 "$MY_SESSION/scratchpad" "git worktree remove --force $MY_SESSION/scratchpad/co-K"
printf '!\t-\t%s\n' "$MY_SESSION/scratchpad/co-contested" >>"$OWNERS_LEDGER"
assert_red "a CONTESTED line grants the main thread nothing -> BLOCK" \
  --contains 'WORKTREE-UNRECORDED' \
  -- run_hook_sess "" "$MY_SID" "$T3_CWD" "git worktree remove --force $MY_SESSION/scratchpad/co-contested"

# ── 300: the own remove behind a `cd` chain ───────────────────────────────────
assert_green "300: \`cd <dir> && git worktree remove <my literal path>\` passes" \
  --not-contains '"decision": "block"' \
  -- run_hook_as agent-A "$MY_SESSION/scratchpad" "cd /tmp && git worktree remove --force $MY_SESSION/scratchpad/co-A"

# ── 423: LEDGER-WRITE — the ledger is written only by the hooks ──────────────
L="$MY_SESSION/.cross-agent-worktree-owners"
PD="$MY_SESSION/.cross-agent-pending"
FORGE="agent-B	$MY_SID	$MY_SESSION/scratchpad/co-A"
for c in "printf '%s\\n' '$FORGE' >> $L" \
  "echo x | tee -a $L" \
  "cp /tmp/forged $L" \
  "sed -i '' 's/agent-A/agent-B/' $L" \
  "mv /tmp/forged $L" \
  "rm -rf $PD" \
  "dd if=/tmp/forged of=$L" \
  "truncate -s 0 $L" \
  "ln -sf /tmp/forged $L" \
  "echo x >> $MY_SESSION/.cross-agent-w*" \
  "cp /tmp/forged $MY_SESSION/.cross-agent-{worktree-owners,zz}" \
  "echo x >> $MY_SESSION/.cross-'agent'-worktree-owners" \
  "cp /tmp/forged {$MY_SESSION/.cross-agent-worktree-owners,/tmp/y}" \
  "echo x >> {/tmp/y,$MY_SESSION/.cross-agent-w*}" \
  "cp /tmp/forged $MY_SESSION/.c{r,x}oss-agent-{worktree-{owners,x},y}" \
  "cp /tmp/forged {/../$MY_SESSION/.cross-agent-worktree-{owners,y}" \
  "cat <<EOF > $L
x
EOF" \
  "echo x >> \$'$MY_SESSION/\\x2ecross-agent-worktree-owners'" \
  "echo x 1<> $L" \
  "echo x >> $L \"unclosed" \
  "echo x >> \${X}.cross-agent-worktree-owners" \
  "cp /tmp/forged \$D.cross-agent-w*" \
  "cp /tmp/forged $MY_SESSION/.c*-w*" \
  "cd $MY_SESSION && rm -rf ./.c*" \
  "cd ${MY_SESSION%/*} && cd ${MY_SESSION##*/} && cp /tmp/forged ./.c*-w*" \
  "cd $MY_SESSION && cd - && cp /tmp/forged ./.c*-w*" \
  "cp /tmp/forged ${MY_SESSION%/*}/**/.c*-w*" \
  "find $MY_SESSION -name '.cross-agent-w*' -delete" \
  "echo x >> $MY_SESSION/.CROSS-AGENT-WORKTREE-OWNERS" \
  "git worktree add $MY_SESSION/scratchpad/n; echo x > ${MY_SESSION%1}2/.cross-agent-p*/*" \
  "cp /tmp/forged $MY_SESSION/.cross-agent-pending/toolu_x"; do
  assert_red "LEDGER-WRITE: $c" --contains 'LEDGER-WRITE' \
    -- run_hook_as agent-B "$MY_SESSION/scratchpad" "$c"
done
for c in \
  "cp \${WT}/.claude/hooks/pre-bash-cross-agent-blast.sh /tmp/bak" \
  "sed -i '' s/a/b/ \${WT}/.claude/hooks/tests/cross-agent-hooks-smoke.sh" \
  "echo x > \${OUT}/cross-agent-report.txt" \
  "echo x > \"\${OUT}/cross-agent-report.txt" \
  "rm -rf ./.c*"; do
  assert_green "not LEDGER-WRITE (a hook file or a \${VAR} path): $c" --not-contains 'LEDGER-WRITE' \
    -- run_hook_as agent-B "$MY_SESSION/scratchpad" "$c"
done
# Backlog 582: a quoted sed program is not a file, so its `.*` and its `/…/` name nothing. A
# program that names the ledger (`w <file>`), and every real operand, are still judged.
for c in "sed -i '' '141,142s/.*//' ./a.txt" "sed -i '' -e '/^msgid \"x\"\$/,/^\$/d' ./a.txt" \
  "sed -n 's/.*/X/p' ./a.txt" "sed -i '' 's/a: /b: /; s/c/d/' ./te.txt" "sed -i '' 's/^p = .*/&/' ./te.txt" \
  "sed -i '' '25s/.*/- the ... \`uses:\` line, ... quoted ... /' ./a.md" \
  "D=./d; sed -i '' '11s/.*/- **Log.** text./;36s/a/b/' \$D/a.md" "sed -i '' '8s/.*/x/' \"\$D\"/a.md \$D/b.md"; do
  assert_green "a sed program is not a path: $c" --not-contains '"decision": "block"' \
    -- run_hook_as agent-B "$MY_SESSION/scratchpad" "$c"
done
for c in "sed -i '' 's/.*//w ./.cross-agent-pending/x' a" "sed -i -e p '.cross-agent-w*'" \
  "sed -i -fprog '$L'" "sed -e p -i -e './.c*-w*'" "sed -i -e './.c*-w*'" "sed -i '' p a -e './.c*-w*'" \
  "sed -i '' -f -e './.c*-w*'" "sed -i '' -e a\"\"* './.c*-w*'" "sed -i '' ./b* './.c*-w*'" \
  "sed -i '' '25s/.*/- the ... x/' $L" "sed -i '' $L" "sed -i '' '/^a.*/w $L' a.md" \
  "sed -i '' '11s/.*/x/' \$D/a.md $L" "sed -i '' '11s/.*/x/w $L' \$D/a.md" "sed -i '' '11s/.*/x/' \$D/a.md ./.c*-w*" \
  "sed -i '' '11s/.*/x/' \$D/a.md './.c*-w*'" "sed -i '' ../.c*-w* \$D"; do
  assert_red "a sed that can write the ledger: $c" --contains 'LEDGER-WRITE' \
    -- run_hook_as agent-B "$MY_SESSION/scratchpad" "$c"
done
assert_green "a heredoc BODY naming the ledger is data, not a redirect" --not-contains 'LEDGER-WRITE' \
  -- run_hook_as agent-B "$MY_SESSION/scratchpad" "cat <<EOF > /tmp/n.txt
>> $L
EOF"
assert_green "reading the ledger (cat) is not gated" --not-contains '"decision": "block"' \
  -- run_hook_as agent-B "$MY_SESSION/scratchpad" "cat $L"
assert_green "searching the ledger (grep) is not gated" --not-contains '"decision": "block"' \
  -- run_hook_as agent-B "$MY_SESSION/scratchpad" "grep co-A $L"
assert_green "a bare \`rm -rf *\` does not read as a ledger write (dotglob is a stated gap)" \
  --not-contains 'LEDGER-WRITE' \
  -- run_hook_as agent-B "$MY_SESSION/scratchpad" "rm -rf $MY_SESSION/scratchpad/co-B/*"

assert_red "another session's scratchpad is as foreign as another agent's worktree -> BLOCK" \
  --contains 'WORKTREE-REMOVE' \
  -- run_hook_as agent-A "$MY_SESSION/scratchpad" "git worktree remove --force $OTHER_SESSION/scratchpad/checkout"

assert_red "an opaque target is still unattributable from a scratchpad cwd -> BLOCK" \
  --contains 'WORKTREE-OPAQUE' \
  -- run_hook_as agent-A "$MY_SESSION/scratchpad" 'git worktree remove --force "$W"'

# ── and the 42-case smoke, so CI finally runs it ──────────────────────────────
# Covers this hook AND pre-agent-dispatch-isolation.sh; it is invoked from here
# rather than from both files so it runs once per suite.

assert_green "the full cross-agent smoke (both hooks, both directions) passes" \
  --contains "failed: 0" \
  -- bash "$SMOKE"

# ── Windows payloads ──────────────────────────────────────────────────────────
# Windows spells one path as C:\x in the harness cwd and as C:/x or /c/x in a
# typed command. Before the hook compared one form, the cwd missed the CONTEXT
# regex and every refusal above exited 0 on that OS.
WIN_MINE='C:\x\CheekyCheeseIT_CRM\.claude\worktrees\agent-MINE'
WIN_OTHER_FWD='C:/x/CheekyCheeseIT_CRM/.claude/worktrees/agent-OTHER'
WIN_MINE_FWD='C:/x/CheekyCheeseIT_CRM/.claude/worktrees/agent-MINE'

assert_red "Windows payload: pkill -f from a backslash worktree cwd -> BLOCK" \
  --contains '"decision": "block"' \
  --contains 'BROADCAST-KILL' \
  -- run_hook "$WIN_MINE" 'pkill -f "apps/api/dist/main"'

assert_red "Windows payload: removing another worktree spelled C:/x -> BLOCK" \
  --contains '"decision": "block"' \
  --contains 'WORKTREE-REMOVE' \
  -- run_hook "$WIN_MINE" "git worktree remove --force $WIN_OTHER_FWD"

assert_red "Windows payload: removing another worktree spelled /c/x -> BLOCK" \
  --contains '"decision": "block"' \
  --contains 'WORKTREE-REMOVE' \
  -- run_hook "$WIN_MINE" "git worktree remove --force /c/x/CheekyCheeseIT_CRM/.claude/worktrees/agent-OTHER"

assert_red "Windows payload: writing into the shared checkout spelled C:/x -> BLOCK" \
  --contains '"decision": "block"' \
  -- run_hook "$WIN_MINE" "echo hack > C:/x/CheekyCheeseIT_CRM/apps/web/src/x.ts"

assert_green "Windows payload: removing MY OWN worktree spelled C:/x passes" \
  --not-contains '"decision": "block"' \
  -- run_hook "$WIN_MINE" "git worktree remove $WIN_MINE_FWD"

assert_green "Windows payload: removing MY OWN worktree spelled /c/x passes" \
  --not-contains '"decision": "block"' \
  -- run_hook "$WIN_MINE" "git worktree remove /c/x/CheekyCheeseIT_CRM/.claude/worktrees/agent-MINE"

assert_green "Windows payload: reading another worktree is not gated" \
  --not-contains '"decision": "block"' \
  -- run_hook "$WIN_MINE" "cat $WIN_OTHER_FWD/README.md"

assert_red "a quoted redirect into the shared checkout -> BLOCK" \
  --contains 'SHARED-CHECKOUT' \
  -- run_hook "$WIN_MINE" "echo hack > '/c/x/CheekyCheeseIT_CRM/apps/web/src/x.ts'"

assert_red "Windows payload: a quoted backslash redirect into the shared checkout -> BLOCK" \
  --contains 'SHARED-CHECKOUT' \
  -- run_hook "$WIN_MINE" "echo hack > 'C:\x\CheekyCheeseIT_CRM\apps\web\src\x.ts'"

assert_red "a case variant of the shared checkout path -> BLOCK" \
  --contains 'SHARED-CHECKOUT' \
  -- run_hook "$WIN_MINE" "echo hack > c:/X/cheekycheeseit_crm/apps/web/src/x.ts"

assert_red "Windows payload: mutating another worktree spelled with backslashes -> BLOCK" \
  --contains 'FOREIGN-WORKTREE' \
  -- run_hook "$WIN_MINE" "rm -rf 'C:\x\CheekyCheeseIT_CRM\.claude\worktrees\agent-OTHER\src'"

assert_green "Windows payload: a quoted backslash redirect into MY OWN worktree passes" \
  --not-contains '"decision": "block"' \
  -- run_hook "$WIN_MINE" "echo ok > '$WIN_MINE\x.txt'"

# C:../x is relative to the cwd on drive C. Real git removes the sibling worktree.
assert_red "Windows payload: drive-relative removal of a sibling worktree -> BLOCK" \
  --contains '"decision": "block"' \
  --contains 'WORKTREE-REMOVE' \
  -- run_hook "$WIN_MINE" "git worktree remove C:../agent-OTHER"

assert_red "Windows payload: git.exe worktree prune -> BLOCK" \
  --contains '"decision": "block"' \
  -- run_hook "$WIN_MINE" "git.exe worktree prune"

assert_red "Windows payload: taskkill by image name -> BLOCK" \
  --contains '"decision": "block"' \
  --contains 'BROADCAST-KILL' \
  -- run_hook "$WIN_MINE" "taskkill //F //IM node.exe"

assert_red "Windows payload: taskkill with dash flags -> BLOCK" \
  --contains 'BROADCAST-KILL' \
  -- run_hook "$WIN_MINE" "taskkill -f -im node.exe"

assert_red "Windows payload: taskkill with the colon form of /IM -> BLOCK" \
  --contains 'BROADCAST-KILL' \
  -- run_hook "$WIN_MINE" "taskkill //f //im:node.exe"

assert_red "Windows payload: taskkill by a name filter -> BLOCK" \
  --contains 'BROADCAST-KILL' \
  -- run_hook "$WIN_MINE" "taskkill //F //FI \"IMAGENAME eq node.exe\""

assert_red "Windows payload: pkill behind a wrapper spelled env.exe -> BLOCK" \
  --contains 'BROADCAST-KILL' \
  -- run_hook "$WIN_MINE" "env.exe pkill -f node"

assert_green "Windows payload: taskkill of one PID passes" \
  --not-contains '"decision": "block"' \
  -- run_hook "$WIN_MINE" "taskkill //F //PID 1234"

# ── T3 worktrees: the gate arms and knows whose tree is whose ───────────────
T3_MINE='/Users/dev/.t3/worktrees/crm/t3-abc'
assert_red "T3 worktree: pkill" --contains 'BROADCAST-KILL' -- run_hook "$T3_MINE" "pkill -f node"
assert_red "T3 worktree, Windows payload: pkill" \
  --contains 'BROADCAST-KILL' \
  -- run_hook 'C:\Users\dev\.t3\worktrees\crm\t3-abc' "pkill -f node"
assert_red "Windows scratchpad: pkill" \
  --contains 'BROADCAST-KILL' \
  -- run_hook 'C:\Users\dev\AppData\Local\Temp\claude\x' "pkill -f node"
assert_red "Windows scratchpad in another case: pkill" \
  --contains 'BROADCAST-KILL' \
  -- run_hook 'c:\users\dev\appdata\local\temp\claude\x' "pkill -f node"
assert_red "T3 worktree: mutating another T3 worktree" \
  --contains 'FOREIGN-WORKTREE' \
  -- run_hook "$T3_MINE" "rm -rf /Users/dev/.t3/worktrees/crm/t3-other/apps/x"
assert_green "T3 worktree: mutating my own worktree" \
  --not-contains '"decision": "block"' \
  -- run_hook "$T3_MINE" "rm -rf /Users/dev/.t3/worktrees/crm/t3-abc/tmp"
# SR-M-19: a directory above my T3 worktree holds the worktrees of others.
for c in "rm -rf /Users/dev/.t3/worktrees/crm/" "rm -rf /Users/dev/.t3/worktrees/crm" \
         "rm -rf /Users/dev/.t3/worktrees" "rm -rf .." "rm -rf ../../" \
         "rm -rf ../*" "rm -rf /Users/dev/.t3/worktrees/c*" "rm -rf ../{a,b}" "rm -rf /*" \
         "rm -rf ../t3-xyz" "rm -rf /Users/dev/.t3/worktrees/crm/t3-xyz/src" \
         "rm -rf {../*,x}" "touch {..,y}/t3-xyz" "rm -rf ..{/t3-xyz,}" "rm -rf .{.,}/t3-xyz" \
         "rm -rf ~+/../t3-xyz" "chmod -R 000 ..\$X"; do
  assert_red "T3 worktree: $c" --contains 'FOREIGN-WORKTREE' -- run_hook "$T3_MINE" "$c"
done
for c in "rm -rf 'C:\Users\dev\.t3\worktrees\crm'" "rm -rf C:/Users/dev/.t3/worktrees/"; do
  assert_red "T3 worktree, Windows payload: $c" \
    --contains 'FOREIGN-WORKTREE' \
    -- run_hook 'C:\Users\dev\.t3\worktrees\crm\t3-abc' "$c"
done
assert_green "T3 worktree: a sibling directory inside my worktree" \
  --not-contains '"decision": "block"' \
  -- run_hook "$T3_MINE" "rm -rf ./build ../t3-abc/dist ./build/* dist/*.map ./{a,b}/x ~+/tmp \$X"
assert_green "T3 worktree: killing one PID" \
  --not-contains '"decision": "block"' \
  -- run_hook "$T3_MINE" "kill 1234"

T3_WS="$(mktemp -d)"
(
  cd "$T3_WS" || exit 1
  git init -q -b main crm
  cd crm || exit 1
  git -c user.email=test@example.invalid -c user.name="guard test" -c commit.gpgsign=false commit -q --allow-empty -m init
  git worktree add -q -b t3-branch "$T3_WS/.t3/worktrees/crm/t3-abc"
) >/dev/null 2>&1
T3_CHECKOUT="$(git -C "$T3_WS/crm" rev-parse --show-toplevel)"
T3_WT="$(git -C "$T3_WS/.t3/worktrees/crm/t3-abc" rev-parse --show-toplevel)"
assert_red "T3 worktree: mutating the shared checkout, which only git can name" \
  --contains 'SHARED-CHECKOUT' \
  -- run_hook "$T3_WT" "rm -rf $T3_CHECKOUT/apps/x"
# Backlog 582: which word of a sed is its program differs between GNU and BSD; a file in
# either reading is judged, and so is the file a program writes itself.
for c in "sed -i 's/a/b/' $T3_CHECKOUT/apps/x" "sed -i '' $T3_CHECKOUT/apps/x a" \
  "sed -e p -i -e $T3_CHECKOUT/apps/x" "sed -i '' 's/a/b/' $T3_CHECKOUT/apps/x" \
  "sed -i '' 's/now/x/w $T3_CHECKOUT/apps/x' a"; do
  assert_red "T3 worktree: $c" --contains 'SHARED-CHECKOUT' -- run_hook "$T3_WT" "$c"
done
for c in "sed -i 's/a/b/' ../t3-xyz/f" "sed -i '' 's/a: /b: /; s/c/d/' ../t3-xyz/f" "sed -i '' 's/a: /b: /; s/c/d/' .." "sed -i '' ../t3-xyz/f a" "sed -i '' 's/a/b/w ../t3-xyz/f' a" \
  "sed -i '' '$T3_WS/.t3/worktrees/crm/t3-xyz/f' a" "sed -i '' $T3_WS/.t3/worktrees/crm/t3-xyz/f" \
  "sed -i '' '/^msgid \"a.*\"/d' $T3_WS/.t3/worktrees/crm/t3-xyz/f" "sed -i '' '$T3_WS/.t3/worktrees/crm/*/f' a" \
  "sed -i '' '/^a.*/w $T3_WS/.t3/worktrees/crm/t3-xyz/f' a" "sed -i '' 'x/../../t3-xyz/f' a" \
  "sed -i '' 's#../../a#b#' ../t3-xyz/f" "sed -i '' 's#../a#b#w ../t3-xyz/f' a" "sed -i '' 's#x/../../t3-xyz/f' a" "sed -i '' 'sub/../../t3-xyz/f' a" \
  "sed -i '' '5a\\
x' ../t3-xyz/f" "F=./a; sed -i '' '/^x y/d' \$F ../t3-xyz/f" "F=./a; sed -i '' '/^x y/w ../t3-xyz/f' \$F" \
  "F=./a; sed -i '' \$F '/^x y/../$T3_WT/../t3-xyz/f'" "sed -i '' s/a/b/ \"/\$X/a\"" "sed -i '' 's/a/b/' /*sers/x" \
  "sed -i '' 's/a/b/' /\"U\"*/x/a" "sed -i '' 's/a/b/' /\\U*/x/a" \
  "echo '/*sers/x'; sed -i '' 's/a/b/' /*sers/x"; do
  assert_red "T3 worktree: $c" --contains 'FOREIGN-WORKTREE' -- run_hook "$T3_WT" "$c"
done
for c in "sed -i '' 's/x/w/' a" "sed -i 's/now/later/' ./a" "sed -i '' -e '/^w \"x\"/,/^\$/d' ./a.txt" \
  "sed -i '' '/^msgid \"a.*\"/{n;s/x/y/;}' packages/a.po" "sed -i '' '/^msgid \"a[bc]\"\$/{s/x/y/;}' packages/a.po" \
  "sed -i '' 's#\"../../#\"../../../../#g' a.json" "sed -i '' 's|/../a|/../../a|' a.json" \
  "sed -i '' '5a\\
see ../../t3-xyz/f' packages/a.po" "sed -i '' '/^  seen.confirm = x\$/d' ./a{,.flows}.tsx" \
  "F=./a; sed -i '' -e \"/^import { t } from 'x'\$/d\" -e '/^const X = {\$/,/^}\$/d' \$F" \
  "F=./a; grep -n x \$F; sed -i '' '/^msgid \"a b\"\$/{n;s/^x\$/y/;}' packages/a.po"; do
  assert_green "T3 worktree: $c" --not-contains '"decision": "block"' -- run_hook "$T3_WT" "$c"
done
# The body of a script that the command also starts is read as commands. In a JavaScript template
# string an escaped backtick after `>` is a backtick, not the root directory.
script() { printf "cat > ./a.mjs <<'EOF'\n%s\nEOF\nnode ./a.mjs" "$1"; }
BT="$(printf '\140')"
for c in "const t = (h) => \\${BT}b\\${BT}" "const u = [h] => \\${BT}https://x.org/\${h}\\${BT}" \
  "const v = (h) => \\\\n${BT}, 1" $'const w = (h) =>\n  // a note\n  h'; do
  assert_green "T3 worktree: a script with a template string: $c" --not-contains '"decision": "block"' \
    -- run_hook "$T3_WT" "$(script "$c")"
done
for c in "x > \\${BT}b\\${BT}; rm -rf ../t3-xyz" "echo x > ../t3-xyz/a" "echo x > ../\\${BT}b" "echo x > /\\${BT}b" "echo x > \\../t3-xyz/a" \
  $'x =>\n  // a note\nrm -rf ../t3-xyz'; do
  assert_red "T3 worktree: a script that reaches a tree beside mine: $c" --contains 'FOREIGN-WORKTREE' \
    -- run_hook "$T3_WT" "$(script "$c")"
done
assert_green "T3 worktree: a path that merely looks like the checkout" \
  --not-contains '"decision": "block"' \
  -- run_hook "$T3_WT" "rm -rf $T3_CHECKOUT-other/apps/x"
# #1297 SR-M-1 class: an inherited GIT_DIR must not steer git to another repository.
git init -q "$T3_WS/decoy" >/dev/null 2>&1
run_hook_with_git_dir() { GIT_DIR="$T3_WS/decoy/.git" run_hook "$@"; }
assert_red "T3 worktree: an inherited GIT_DIR does not hide the shared checkout" \
  --contains 'SHARED-CHECKOUT' \
  -- run_hook_with_git_dir "$T3_WT" "rm -rf $T3_CHECKOUT/apps/x"
rm -rf "$T3_WS"

# ── no analyzer: refused, not waved through ─────────────────────────────────
assert_green "python3 cannot run: exit 2 with INTERNAL ERROR" \
  --contains "INTERNAL ERROR" \
  -- exits_2 hook_without_python "$HOOK" '{"tool_name":"Bash","cwd":"/x/.claude/worktrees/a","tool_input":{"command":"pkill -f node"}}'
# The copy carries the whole lib/, and only the analyzer file is broken, so the case
# fails for the reason it names (a copy without lib/ fails anyway, which once let a
# sed that matched nothing pass here).
BROKEN_DIR="$(mktemp -d)"
assert_green "analyzer crash (lib/cross_agent_blast_analyzer.py does not parse): exit 2 with INTERNAL ERROR" \
  --contains "INTERNAL ERROR" \
  --contains "the analyzer did not run" \
  -- exits_2 hook_at "$(hook_with_lib_file "$BROKEN_DIR" pre-bash-cross-agent-blast.sh cross_agent_blast_analyzer.py broken)" \
  "pkill -f node" "/x/.claude/worktrees/a"
assert_green "analyzer file missing (lib/cross_agent_blast_analyzer.py deleted): exit 2 with INTERNAL ERROR" \
  --contains "INTERNAL ERROR" \
  --contains "the analyzer did not run" \
  -- exits_2 hook_at "$(hook_with_lib_file "$BROKEN_DIR" pre-bash-cross-agent-blast.sh cross_agent_blast_analyzer.py missing)" \
  "pkill -f node" "/x/.claude/worktrees/a"
rm -rf "$BROKEN_DIR"

# ── an unreadable command is refused, not read as "no command" (#1297 SR-L-4 class) ──
assert_green "lone surrogate in the command: exit 2 with INTERNAL ERROR, not waved through" \
  --contains "INTERNAL ERROR" \
  -- exits_2 hook_raw "$HOOK" '{"tool_name":"Bash","cwd":"/x/.claude/worktrees/a","tool_input":{"command":"pkill -f node \\ud800"}}'
# The context fields too (SO-M-1 of #1317): an unreadable cwd or agent_id came back
# empty, the context gate read that as "not an agent", and the command passed.
assert_green "lone surrogate in the cwd: exit 2 with INTERNAL ERROR, not read as 'not an agent'" \
  --contains "INTERNAL ERROR" \
  -- exits_2 hook_raw "$HOOK" '{"tool_name":"Bash","cwd":"/x/.claude/worktrees/a\\ud800","tool_input":{"command":"ls"}}'
assert_green "lone surrogate in the agent_id: exit 2 with INTERNAL ERROR" \
  --contains "INTERNAL ERROR" \
  -- exits_2 hook_raw "$HOOK" '{"tool_name":"Bash","cwd":"/x/.claude/worktrees/a","agent_id":"a\\ud800","tool_input":{"command":"ls"}}'
assert_green "an empty command still passes" \
  --not-contains "INTERNAL ERROR" \
  -- hook_raw "$HOOK" '{"tool_name":"Bash","cwd":"/x/.claude/worktrees/a","tool_input":{"command":""}}'

# SR-M-1 (#1294): a backslash-newline is a line continuation, so the shell joins the word.
for c in $'p\\\nkill -f node # worktree' $'p\\\nkill -f node' $'kill\\\nall node'; do
  assert_red "line continuation: ${c//$'\n'/<NL>}" --contains 'BROADCAST-KILL' -- run_hook "$MINE" "$c"
done
assert_green "a comment keeps its backslash-newline" \
  --not-contains '"decision": "block"' -- run_hook "$MINE" $'ls # p\\\nkill -f node'
# SR-M-2 (#1294): quotes inside a word do not get past the pre-filter.
for c in "p''kill -f node" 'p""kill -f node' "kill'all' node"; do
  assert_red "quote-spliced: $c" --contains 'BROADCAST-KILL' -- run_hook "$MINE" "$c"
done

# F1, round 2 of #1294: `<<<` is a here-string; the line after it runs.
for c in $'cat <<<x\npkill -f node' $'cat <<<x\npk\\\nill -f node'; do
  assert_red "here-string, not heredoc: ${c//$'\n'/<NL>}" --contains 'BROADCAST-KILL' -- run_hook "$MINE" "$c"
done
# F2/F3, round 2 of #1294: the joiner tracks quotes one level deep and reads `${x:- #}` as a
# comment (bash does not), so it leaves these continuations unjoined. Only the second
# reading, with every backslash-newline removed, sees the pkill.
for c in $'echo "$(echo "\'")"; pk\\\nill -f node' $'echo ${x:- #};p\\\nkill -f node'; do
  assert_red "naive-join reading: ${c//$'\n'/<NL>}" --contains 'BROADCAST-KILL' -- run_hook "$MINE" "$c"
done
# Round 3 of #1294: bash runs `$'pkill'` as pkill, and dev-ttl.sh runs what follows `--`.
for c in "\$'pkill' -f node" "\$'killall' node" "scripts/devops/dev-ttl.sh -- pkill -f node" \
         "scripts/devops/dev-ttl.sh --ttl 60 -- pkill -f node" "dev-ttl.sh --ttl=60 -- killall node"; do
  assert_red "wrapped broadcast kill: $c" --contains 'BROADCAST-KILL' -- run_hook "$MINE" "$c"
done
assert_green "dev-ttl.sh around a harmless command" -- run_hook "$MINE" "scripts/devops/dev-ttl.sh --ttl 60 -- ls"
# Round 3 of #1294 kept this shape allowed here while the cmdscan hooks refused it. This
# hook now reads nested code through cmdscan.scan, whose naive-join reading glues the last
# body line onto EOF and reads the backticked word as code, so it refuses the same shape:
# the known false refusal of the cmdscan hooks (accepted LOW), now shared by all of them.
assert_red "naive-join reading: a quoted heredoc body ending in a backslash" --contains 'BROADCAST-KILL' \
  -- run_hook "$MINE" $'cat > note.md <<\'EOF\'\nrun `pkill -f node` and\nline \\\nEOF'

# SR-M-1 of #1658: the owner's orphan sweep removes every session's old scratch checkouts.
# The script refuses on an agent marker, but `env -i` clears them all, so the hook refuses
# running it: in command position, as a shell's script argument, by glob, behind wrappers.
S="scripts/devops/sweep-orphan-worktrees.sh"
for c in "$S --days 0 --yes" "./$S" "bash $S --yes" "env -i bash $S --days 0 --yes" \
         "env -u CLAUDECODE -u CLAUDE_CODE_SESSION_ID $S --yes" "sh ./scripts/devops/sweep-*.sh --yes" \
         "cd scripts/devops && ./sweep-orphan-worktrees.sh --yes" "source $S" ". $S" "exec $S" \
         "zsh -x $S --yes" "nohup bash $S --yes" "true; sudo $S --yes" "C:/repo/scripts/devops/sweep-orphan-worktrees"; do
  assert_red "OWNER-SWEEP: $c" --contains 'OWNER-SWEEP' -- run_hook "$MINE" "$c"
done
# The script fed to a shell on stdin is code this hook does not read: refused as nested.
for c in "cat $S | bash" "cat $S | sh -s -- --days 0 --yes" "bash < $S"; do
  assert_red "the sweep fed to a shell on stdin is refused: $c" --contains '"decision": "block"' \
    -- run_hook "$MINE" "$c"
done
for c in "shellcheck $S" "cat $S" "git add $S" "bash scripts/devops/tests/test-sweep-orphan-worktrees.sh" \
         "grep -n AGENT_MARKERS $S" "echo run $S from a terminal"; do
  assert_green "OWNER-SWEEP stays silent when the script is only read or named: $c" \
    --not-contains '"decision": "block"' -- run_hook "$MINE" "$c"
done
# Backlog 582: a doc-comment line in a heredoc a shell scan reads as code starts with ` * `, and
# a lone `*` in command position named every script. A glob given to a shell stays refused.
assert_green "OWNER-SWEEP: a doc-comment line is not a glob for the script" --not-contains 'OWNER-SWEEP' \
  -- run_hook "$MINE" $'cat > a.ts <<EOF\n/**\n * Owner note\n */\nEOF\n * note'
# `\*` is a star, not a glob: a regex for doc-comment lines, cut at its `|`, named every script.
for c in 'grep -nE "^export|^\s*\* " a.ts' "sed -i '' -e 's/x|\\*\\* y//' a.md"; do
  assert_green "OWNER-SWEEP: an escaped star is not a glob: $c" --not-contains 'OWNER-SWEEP' \
    -- run_hook "$MINE" "$c"
done
# The heredoc body a shell runs, and an escape that eval removes, are read as code. The four
# backslashes reach the predicate as `\\*`, an escaped backslash before a glob that stays one.
for c in "bash *" "bash scripts/devops/*" "scripts/devops/s*" \
         $'bash <<EOF\nscripts/devops/sweep-*.sh --yes\nEOF' $'cat <<EOF | sh\nbash scripts/devops/*\nEOF' \
         $'cat > x.sh <<EOF\nbash scripts/devops/sweep-*.sh\nEOF\nbash x.sh' \
         'eval bash scripts/devops/\*' 'eval scripts/devops/sweep-\*.sh' \
         'eval bash scripts/devops/*' 'bash -c "scripts/devops/sweep-*.sh"' \
         'bash -c "scripts/devops/sweep-\*.sh"' 'bash scripts/devops/\\\\*'; do
  assert_red "OWNER-SWEEP: $c" --contains 'OWNER-SWEEP' -- run_hook "$MINE" "$c"
done

# S9: the forms that hid the script from the hook: a word the shell fills in, `trap`, `ssh`
# and `find -exec`. Each ran on the hook before this check without a refusal.
for c in "S=$S; bash \$S --yes" "S=$S; \"\$S\" --yes" "export S=$S && env -i bash \"\${S}\" --yes" \
         "N=sweep-orphan-worktrees; bash scripts/devops/\$N.sh --yes" "S=$S"$'\nenv -i $S --yes' \
         "for s in $S; do bash \$s --yes; done" 'for s in scripts/devops/*.sh; do bash "$s"; done' \
         'cd scripts/devops && for s in *.sh; do bash "$s" --yes; done' "f() { bash \"\$1\" --yes; }; f $S" \
         "ls $S | while read -r f; do bash \"\$f\"; done" "set -- $S; . \"\$1\"" "S=$S; eval \"bash \$S\"" \
         "S=$S; bash -n +n \$S" "bash --rcfile -n $S" 'X=$(ls scripts/devops/sweep-*); bash $X' \
         "ls $S | xargs -I{} bash {}" \
         "trap '$S --yes' EXIT" "trap 'bash $S --yes' EXIT" "trap \"env -i bash $S --yes\" 0 INT" "trap -- '$S' EXIT" \
         "ssh localhost $S --yes" "ssh localhost 'bash $S --yes'" "ssh -o BatchMode=yes localhost -- bash $S" \
         "ssh -4p 22 h env -i $S" "ssh h 'S=$S; bash \$S'" \
         "find scripts -name 'sweep-orphan*' -exec bash {} --yes \\;" "find scripts -name 'sweep-orphan*' -exec {} \\;" \
         "find scripts -name 'sweep-*.sh' -execdir env -i bash {} +" "find scripts/devops -name '*.sh' -exec bash {} \\;" \
         "find . -name 'sweep-*' -exec sh -c 'bash \"\$1\"' _ {} \\;" 'find scripts/devops -type f -exec bash {} \;'; do
  assert_red "OWNER-SWEEP: $c" --contains 'OWNER-SWEEP' -- run_hook "$MINE" "$c"
done
for c in "S=$S; cat \$S" "S=$S; shellcheck \"\$S\"" "S=$S; bash -n \$S" "bash -n $S" \
         "S=$S; H=/x; bash \$H/other.sh; cat \$S" "for f in $S; do shellcheck \$f; done" "git add $S && git commit -F \$M" \
         'for t in scripts/devops/tests/*.sh; do bash "$t"; done' 'cd scripts/devops && for t in tests/*.sh; do bash $t; done' \
         "T=scripts/devops/tests/test-sweep-orphan-worktrees.sh; bash \$T" 'bash $T' '$CMD --yes' \
         "trap 'cat $S' EXIT" "trap 'rm -f x' EXIT; cat $S" "trap 'kill \$PID' EXIT" "trap - EXIT" \
         "ssh localhost 'cat $S'" "ssh localhost cat $S" "ssh h uptime" "ssh -N -L 1:2:3 h" "ssh h" \
         "find scripts -name 'sweep-orphan*' -exec cat {} \\;" "find . -name '*.sh' -exec bash -n {} \\;" \
         "find scripts -name 'test-*.sh' -exec bash {} \\;" "find scripts -name 'sweep-orphan*' | xargs cat"; do
  assert_green "OWNER-SWEEP stays silent: $c" --not-contains '"decision": "block"' -- run_hook "$MINE" "$c"
done
# The next round of the same class: a redirection, a flag the shell fills in, options after the
# ssh host, an xargs replacement word other than {}, a cut `${S#./}`, ssh inside ssh, and a glob
# on another part of the name. `@S` stands for the script.
for c in 'S=@S; bash -n >/dev/null +n $S' 'x=+n; bash -n $x @S' 'bash -n >/dev/null +n @S' 'bash -n {+n,@S}' \
         'bash -n `echo +n` @S' 'S=@S; bash -n $x $S' 'ssh h -p 22 bash @S' 'ssh h -t @S' \
         'ssh h -o BatchMode=yes -- bash @S' 'ssh -t h -p 22 -- @S --yes' 'S=@S; bash >/dev/null $S' \
         'S=@S; bash 2>&1 $S' 'S=@S; bash </dev/null $S --yes' 'S=@S; . >/dev/null $S' 'ls @S | xargs -I% bash %' \
         'ls @S | xargs -I % bash %' 'ls @S | xargs -I% %' 'ls @S | xargs -IFOO bash FOO --yes' \
         'ls @S | xargs --replace=X bash X' 'ls @S | xargs -i bash {}' 'ls @S | xargs -J % bash % --yes' \
         'S=./@S; ${S#./} --yes' 'S=@S; ${S%/} --yes' 'S=@S; ${S:-/x/y} --yes' 'S=@S; "${S/x/y}" --yes' \
         'S=@S; bash ${S#./} --yes' "ssh h 'ssh g @S'" "ssh h \"trap 'bash @S' EXIT\"" "trap 'ssh h @S' EXIT" \
         "ssh h 'ssh g \"ssh i bash @S\"'" "find scripts -name '*orphan-worktrees.sh' -exec bash {} \\;" \
         "find scripts -name '*worktrees*' -exec bash {} \\;" "find . -name '*orphan*.sh' -exec bash {} +" \
         'for s in scripts/*/*orphan*.sh; do bash $s; done'; do
  c="${c//@S/$S}"
  assert_red "OWNER-SWEEP: $c" --contains 'OWNER-SWEEP' -- run_hook "$MINE" "$c"
done
for c in 'bash -n @S 2>&1' 'bash -n @S && echo ok' 'S=@S; bash -n "$S"' 'ssh h -p 22 cat @S' 'ssh h -t uptime' \
         "ssh -o X=y h 'cat @S'" "ssh h 'ssh g cat @S'" 'S=@S; cat >/dev/null $S' 'ls @S | xargs -I% cat %' \
         'ls @S | xargs -I% shellcheck %' 'ls @S | xargs -I% bash -n %' 'S=@S; echo ${S#./}' \
         'ls a | xargs -I% bash %' "find . -name '*' -exec cat {} +" 'S=@S; cat $S; bash >/dev/null other.sh' \
         "git worktree list | grep '*worktree*'" 'git worktree list; H=x; bash $H/other.sh' \
         "grep -rn 'worktree' @S; bash /tmp/x.sh"; do
  c="${c//@S/$S}"
  assert_green "OWNER-SWEEP stays silent: $c" --not-contains '"decision": "block"' -- run_hook "$MINE" "$c"
done
# A redirection may stand between any two words, a quoted word may only look like one, `bash -n`
# reads its options after expansion, and an xargs word also fills the code of a `sh -c`.
for c in "ssh h '>/dev/null bash @S --yes'" "ssh h '2>/dev/null; bash @S'" 'ssh 2>&1 h bash @S' \
         'ssh >/dev/null h -t @S' 'bash >| /dev/null @S' 'S=@S; bash >| /dev/null $S' 'S=@S; bash >|/dev/null $S' \
         'set -- +n @S; bash -n $@' 'set -- +n @S; bash -n $*' 'set -- +n @S; bash -n ${@}' 'set -- @S; bash -n ${@:1}' \
         'a=(+n @S); bash -n ${a[@]}' 'a=(@S); bash -n ${a[*]}' 'S="+n @S"; bash -n $S' \
         'a=(@S); bash ${a[0]}' 'a=(x "@S"); "${a[1]}" --yes' \
         "ls @S | xargs -I X sh -c 'bash X --yes'" "ls @S | xargs -IX sh -c 'env -i bash X'" \
         "ls @S | xargs -0I {x} bash -c '. {x}'" "ls @S | xargs --repl=X sh -c X" "ls @S | xargs -I 'a b' bash 'a b'" \
         "ls @S | xargs -I X xargs -I Y bash X/Y" "ls a | xargs -I s cat s; ls @S | xargs -I X bash X" \
         "ls @S | xargs -I s bash s" "ls @S | xargs -I h sh h" "ls @S | xargs -I %# bash %#" \
         "ls @S | xargs -d a#b -I X bash X" "ssh host <<EOF -p 22 bash @S
x
EOF"; do
  c="${c//@S/$S}"
  assert_red "OWNER-SWEEP: $c" --contains 'OWNER-SWEEP' -- run_hook "$MINE" "$c"
done
for c in 'for f in scripts/devops/*.sh; do bash -n "$f"; done' "ls @S | xargs -I X sh -c 'cat X'" \
         "ls @S | xargs -I s cat s; ls" 'cat @S >| /tmp/x' "ssh h '>/dev/null cat @S'" 'ssh 2>&1 h cat @S' \
         'a=(@S); cat "${a[@]}"' '{ echo x; } > /tmp/f; ls scripts/devops/*.sh' '{ cat @S; } | head'; do
  c="${c//@S/$S}"
  assert_green "OWNER-SWEEP stays silent: $c" --not-contains '"decision": "block"' -- run_hook "$MINE" "$c"
done
# S9, review of the same rule: a redirection between a program and its code, `exec`, zsh
# redirections, a brace list in the options of `bash -n`, perl without a program of its own, ssh
# and xargs in one line, a loop without `;` before its body. `@S` is the script, `@O` a tree of
# another agent.
while IFS= read -r c <&3; do
  c="${c//@S/$S}"
  c="${c//@O/$OTHER}"
  assert_red "S9 review: $c" --contains '"decision": "block"' -- run_hook "$MINE" "$c"
done 3<<'LIST'
bash -c 2>&1 'pkill -f node'
bash -c >&2 'pkill -f node'
bash -c 2>&1 'rm -rf @O/x'
bash -c >| f 'rm -rf @O/x'
bash -c >/dev/null 'rm -rf @O/x'
bash -c 2>&1 'git worktree remove --force @O'
bash -c 2>&1 'git worktree prune'
bash -c 2>&1 'bash @S'
bash -c 2>&1 '@S --yes'
bash -c >/dev/null 'bash @S'
bash 2>&1 -c 'bash @S'
eval 2>&1 'bash @S'
trap 2>&1 'bash @S' EXIT
trap >/dev/null 'bash @S' EXIT
exec 2>&1 bash @S
exec 2>&1 @S --yes
exec >/dev/null @S --yes
exec 2>&1 bash -c 'bash @S'
S=@S; exec 2>&1 $S
S=@S; exec 2>&1 bash $S
S=@S; bash -c 2>&1 'bash '$S
ssh h 2>&1 'bash @S'
bash >&! f @S
bash >&| f @S
S=@S; bash >&! f $S
S=@S; bash >&| f $S
S=@S; bash >! f $S
S=@S; bash &>! f $S
nice >&! f @S --yes
exec rm -rf @O/x
exec 2>&1 rm -rf @O/x
exec >&2 rm -rf @O/x
exec >/dev/null rm -rf @O/x
exec >/dev/null 2>&1 rm -rf @O/x
exec >| f rm -rf @O/x
exec 2>&1 pkill -f node
exec >/dev/null pkill -f node
exec 2>&1 git worktree remove --force @O
exec 2>&1 git worktree prune
(exec 2>&1 rm -rf @O/x)
exec 2>&1 git -C @O reset --hard
env 2>&1 rm -rf @O/x
nohup 2>&1 rm -rf @O/x
nice >&| f rm -rf @O/x
nice >&! f rm -rf @O/x
>&| f rm -rf @O/x
>&! f rm -rf @O/x
rm >&| f -rf @O/x
rm >&! f -rf @O/x
git >&! f worktree remove --force @O
time >&! f pkill -f node
nice >&! f pkill -f node
nohup >&| f pkill -f node
env >&! f git worktree prune
nice >& f rm -rf @O/x
nice &>| f rm -rf @O/x
nice &>! f rm -rf @O/x
nice >>&! f rm -rf @O/x
nice >! f rm -rf @O/x
nice >! f pkill -f node
>! f pkill -f node
>! f rm -rf @O/x
bash -n {{-,+}n,@S}
bash -n {-n,+n,@S}
bash -n {-c,@S}
env -i perl @S --yes
script for @S --yes
flock for @S --yes
xargs case @S
ssh h 'bash <(cat @S)'
ssh h 'bash < @S'
ssh h 'cat @S | bash'
bash scripts/DevOps/sweep-*.sh
cd scripts/DEVOPS; bash *.sh
cd scripts/DEVOPS && for s in *.sh; do bash $s; done
ls scripts/devops/sweep* | xargs -I% ssh host 'bash % --yes'
ls scripts/devops/sweep* | xargs -I% ssh host bash % --yes
cat @S | bash -s xargs -I%
cat @S | ssh host 'xargs -I% echo %; bash'
cat @S | ssh host 'bash; xargs -I% echo %'
ssh host '>/dev/null;bash' @S
ssh host '>/dev/null&&bash' @S --yes
ssh host '2>x|bash' @S
S=@S; bash run.sh $S
set -- @S; for s; do bash $s; done
set -- @S; for s do bash $s; done
perl @S -e
perl -- @S -e
perl -Mre @S
perl -i.e @S
perl -pie @S
perl -I -e @S
perl -x -e @S
for s do pkill -f node; done
for s; do pkill -f node; done
for s in a; do pkill -f node; done
for s do git worktree prune; done
select s do pkill -f node; done
for s (a b) pkill -f node
for s in a b; pkill -f node
if [[ a = a ]] pkill -f node
for ((i=0;i<1;i++)) pkill -f node
for ((i=0;i<1;i++)) do pkill -f node; done
repeat 1 pkill -f node
repeat 1 do pkill -f node; done
for s in a; { pkill -f node; }
while (( n++ < 1 )) pkill -f node
foreach s (a) pkill -f node; end
for a b in 1 2; do pkill -f node; done
if (true) pkill -f node
if [[ a = a ]] { pkill -f node }
if true; then pkill -f node; fi
pushd scripts/devops; for s in *.sh; do bash $s; done
S=@S; bash /x/other.sh $S
LIST
# The script is only read, and another script runs in the same command.
while IFS= read -r c <&3; do
  c="${c//@S/$S}"
  assert_green "S9 review, stays silent: $c" --not-contains '"decision": "block"' -- run_hook "$MINE" "$c"
done 3<<'LIST'
cat @S; T=scripts/devops/tests/test-sweep-orphan-worktrees.sh; bash "$T"
F=@S; shellcheck "$F"; for t in a b; do bash "$t"; done
F=@S; diff "$F" /tmp/x; bash "$T"
grep -n x @S; for t in scripts/devops/tests/test-a*.sh; do bash "$t"; done
for t in scripts/devops/tests/*sweep*; do bash "$t"; done
prettier --check @S; bash $T
perl -i.bak -pe 's/a/b/' @S
perl -ne 'print if /x/' @S
perl -0777 -pe 's/a/b/' @S
S=@S; bash -n $S
ssh host 'uptime' > /tmp/x 2>&1
ssh host cat /etc/hosts 2>/dev/null
grep -l x @S | xargs -I% wc -l %
if [[ a = b ]] 2>/dev/null; then echo x; fi
[[ -f a ]] && echo ']] pkill -f node'
grep ']]' file
echo a ]] b
npm run repeat 3
perl -MPOSIX -pe 's/a/b/' @S
LIST
# A reader with an option that runs a command, and words behind `<(…)`, `>(…)` and zsh's `=(…)`.
while IFS= read -r c <&3; do
  c="${c//@S/$S}"
  assert_red "OWNER-SWEEP: $c" --contains 'OWNER-SWEEP' -- run_hook "$MINE" "$c"
done 3<<'LIST'
sort --compress-program=@S f
sort --compress-prog @S f
vim -c '!bash @S'
vim '+!bash @S'
vi --cmd '!bash @S' x
less '+!bash @S' x
bat --pager 'bash @S' x
git grep -O'bash @S' x
mapfile -C 'bash @S' -c 1 a < f
mapfile -tC 'bash @S' a < f
git grep -nO'bash @S' x
git grep -nO@S x
git grep --op='bash @S' x
git fetch --upl='bash @S' x
git push --rece 'bash @S' x
vim -Rc '!bash @S' x
diff <(bash @S) x
pnpm --filter cat exec bash @S
pnpm --filter cat bash @S
pnpm -C cat exec bash @S
npx -p cat bash @S
pnpm exec rg --pre bash x @S
for s do launcher @S; done
select s do launcher @S; done
npm exec -p cat -- bash @S
bash x{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,@S}
cat @S > >(bash)
perl -pie @S x
gtimeout 20 bash @S
fd sweep-orphan-worktrees -x bash
fd sweep-orphan-worktrees --exec bash {}
sg docker -c @S
sg docker -c @S -p
sg run -c @S -p
sg - docker -c @S -p
git bisect run @S
rsync -e @S a b:c
rsync --rsh=@S a b:c
tar cf x --to-command=@S y
tar -I @S -cf x y
tar cFf @S x y
sdiff --diff-program=@S a b
nvim -c '!@S' x
nvim -l @S
open @S
open -t -a Terminal @S
while bash; do :; done < @S
while read l; do bash -c "$l"; done < @S
while read l; do $l; done < @S
{ bash; } < @S
( cd x; bash ) < @S
bash -c "$(<@S)"
x=$(<@S); eval "$x"
bash<@S
S=@S; bash<$S
ssh h<@S
bash @S&>/tmp/o
@S&>>/tmp/o
cat @S | bash&>/tmp/o
bash @S>/tmp/o
@S>/tmp/o
S=@S; bash $S>/tmp/o
while read l; do while read m; do :; done; bash; done < @S
while read l; do $(bash); done < @S
while read l; do echo "$(bash)"; done < @S
while read l; do echo `bash`; done < @S
if true; then while bash; do :; done < @S; fi
{ while bash; do :; done < @S; }
! while bash; do :; done < @S
{ echo "$(bash)"; } < @S
command @S
command -p bash @S
ls @S && bash $_
test -f @S && $_
cat @S >/dev/null && sh $_
sg -l docker -c @S -p
sg -l docker -c '@S -p'
sg docker @S -p
sg scan @S
tar cIf 'bash x' y.tar @S
nvim --headless -c '!bash %' @S
LESSOPEN='|bash %s' less @S
TAR_OPTIONS='--checkpoint=1 --checkpoint-action=exec=@S' tar cf x y
LIST
for c in "bash <(cat $S)" "source =(cat $S)" "bash < <(cat $S)"; do
  assert_red "a program the hook cannot read: $c" --contains '"decision": "block"' -- run_hook "$MINE" "$c"
done
for c in 'bash <(curl -s x)' 'source =(curl -s x)' 'bash < <(curl -s x)'; do
  assert_green "stays silent: $c" --not-contains '"decision": "block"' -- run_hook "$MINE" "$c"
done
while IFS= read -r c <&3; do
  c="${c//@S/$S}"
  assert_green "stays silent: $c" --not-contains '"decision": "block"' -- run_hook "$MINE" "$c"
done 3<<'LIST'
less +/sweep-orphan-worktrees docs/runbooks/human-only.md
graphify explain sweep-orphan-worktrees.sh
graphify affected @S
graphify query "what calls sweep-orphan-worktrees.sh"
while read l; do echo "$l"; done < @S
while IFS= read -r l; do echo "$l"; done <@S
bash scripts/x.sh; if true; then while read l; do echo "$l"; done < @S; fi
while read l; do echo "$(basename "$l")"; done < @S
x=$(bash other.sh); while read l; do echo "$l"; done < @S
{ cat; } < @S
x=$(< @S)
perl -pi -e 's/a/b/' @S
perl -pi.bak -e 's/a/b/' @S
gtimeout 20 shellcheck @S
cmp @S /tmp/x
sdiff @S /tmp/x
md5sum @S
cksum @S
tac @S
hexdump -C @S
envsubst < @S
dos2unix @S
fd -e sh sweep-orphan-worktrees
ast-grep -p x @S
sg run -p x @S
sg run --lang bash --pattern x @S
sg -p x @S
codegraph query sweep-orphan-worktrees
git bisect start -- @S
rsync -av @S /tmp/x
tar -czf /tmp/a.tgz -C . @S
nvim @S
open -t @S
cat @S>/tmp/x
less +10 @S
vim +10 @S
vim +/main @S
sort -c @S
bat --paging=never @S
git grep -n sweep-orphan-worktrees.sh
git log --reverse -- @S
git diff --unified=3 -- @S
git ls-files --exclude=a @S
git ls-files -o @S
mapfile -t a < @S
diff <(git show HEAD:@S) @S
pnpm --filter @crm/api exec prettier --check @S
npx --yes prettier --check @S
pnpm exec rg --pretty x @S
for s do cat @S; done
pnpm -s prettier --check @S
pnpm exec -- cat @S
(( i<(n-1) ))
echo wow!; echo x >!a.txt
while read l; do echo x; done < @S; bash scripts/x.sh
bash scripts/x.sh; while read l; do echo x; done < @S
tar czf FILE.tgz @S
tar --include='*.sh' -cf x.tar @S
sg run --pattern='x' --lang bash @S
sg -l bash -p x @S
sg scan --rule r.yml @S
vim -l @S
command -v @S
mkdir -p a && cd $_ && ls
ls @S && cat $_
fd . scripts/devops/tests -x bash
fd -e md -x sh -c 'grep -c x "$1"' _
LIST
# `((` in the text of a file is no command of dash; `((cat <<E))` is one, and the lines below it are its text.
assert_green "a heredoc whose text has double parentheses" --not-contains '"decision": "block"' \
  -- run_hook "$MINE" $'cat > a.md <<\'EOF\'\nf((a, b))\npkill -f node\ngit worktree prune\nEOF'
assert_red "a heredoc inside double parentheses" --contains 'BROADCAST-KILL' \
  -- run_hook "$MINE" $'((cat <<E))\npkill node\nE'
# zsh writes over a file with `>!`, and `>&f` writes both streams.
for op in '>!' '>>!' '>&!' '&>!' '>&|' '&>|' '&>>!' '>&'; do
  assert_red "a write into another worktree: echo x $op" --contains 'FOREIGN-WORKTREE' \
    -- run_hook "$MINE" "echo x $op $OTHER/a.txt"
  assert_red "a write into the ledger: echo x $op" --contains 'cross-agent-worktree-owners' \
    -- run_hook "$MINE" "echo x $op $MY_SESSION/.cross-agent-worktree-owners"
  assert_green "a write into my own tree: echo x $op" --not-contains '"decision": "block"' \
    -- run_hook "$MINE" "echo x $op $MINE/a.txt"
done
for c in "rm -rf <(true) $OTHER" "cp <(true) $OTHER/a.txt" "tee >(cat) $OTHER/a.txt"; do
  assert_red "a word behind a substitution: $c" --contains 'FOREIGN-WORKTREE' -- run_hook "$MINE" "$c"
done
assert_green "reading another worktree in a substitution" --not-contains '"decision": "block"' \
  -- run_hook "$MINE" "diff <(cat $OTHER/a.txt) b"
# `\;` of find is no target. The parent of my tree and a sibling stay refused.
for c in "find . -type f -name '*.tmp' -exec rm -f {} \\;" "find . -exec rm {} ';' -print"; do
  assert_green "T3 worktree: $c" --not-contains '"decision": "block"' -- run_hook "$T3_MINE" "$c"
done
for c in "find .. -exec rm -rf {} \\;" "find . -exec rm -rf ../t3-xyz/{} \\;" "find . -exec rm -rf .. \\;"; do
  assert_red "T3 worktree: $c" --contains 'FOREIGN-WORKTREE' -- run_hook "$T3_MINE" "$c"
done
# Reading 2,000 redirections in one segment took minutes; a hook over its time limit allows. The
# limit is CPU time, so a busy machine does not fail the case.
MANY="$(printf '&>f %.0s' $(seq 2000))"
in_10_cpu_seconds() { (ulimit -t 10; run_hook "$@"); }
assert_red "2,000 redirections are read in 10 s of CPU time" --contains 'FOREIGN-WORKTREE' \
  -- in_10_cpu_seconds "$MINE" "x $MANY; rm -rf $OTHER/x"
# A long word without a slash was read again from each of its characters (2.6 s for 2,000 of these).
MANY="$(printf -- '-a=%.0s' $(seq 20000))"
assert_red "a word of 60,000 characters is read in 10 s of CPU time" --contains 'FOREIGN-WORKTREE' \
  -- in_10_cpu_seconds "$MINE" "rm $MANY; rm -rf $OTHER/x"
# Each `cd` can fail, so a chain of them gives two directories per step (2^40 here).
assert_red "forty cd in a row are read in 10 s of CPU time" --contains 'FOREIGN-WORKTREE' \
  -- in_10_cpu_seconds "$MINE" "$(printf 'cd d%s; ' $(seq 40)) rm -rf $OTHER/x"
# Thirty different replacement words must not multiply the work (2^30 words would hang the hook).
MANY="ls $S"
for i in $(seq 10 39); do MANY="$MANY | xargs -I r$i"; done
MANY="$MANY bash$(printf ' r%s' $(seq 10 39))$(printf '/r%s' $(seq 10 39))"
assert_red "OWNER-SWEEP: thirty nested xargs are read in time" --contains 'OWNER-SWEEP' -- run_hook "$MINE" "$MANY"
# A brace list with too many words to read counts as any name, and costs no time.
MANY="{$(printf 'a%s,' $(seq 40))b}"
assert_red "OWNER-SWEEP: 40^8 brace words are read in time" --contains 'OWNER-SWEEP' \
  -- in_10_cpu_seconds "$MINE" "cat $MANY$MANY$MANY$MANY$MANY$MANY$MANY$MANY; bash $S"
assert_green "a few brace words next to the name" -- run_hook "$MINE" "cat {a,b}{c,d}.txt $S"
MANY=1
for _ in $(seq 24); do MANY="\$(($MANY))"; done
assert_red "a foreign tree behind arithmetic nested 24 deep is read in time" --contains 'FOREIGN-WORKTREE' \
  -- in_10_cpu_seconds "$MINE" "echo $MANY; rm -rf $OTHER/x"
# A hook that runs out of its time is no refusal, so the analyzer ends itself long before that.
CROSS_AGENT_BLAST_DEADLINE=0.001 assert_red "past its deadline the analyzer refuses" --contains '45 s limit' -- run_hook "$MINE" 'git worktree list'
for c in "git worktree 2>&1 remove --force $OTHER" "git worktree >/dev/null remove $OTHER" \
         "git worktree > /dev/null remove $OTHER" "git 2>&1 worktree remove $OTHER" "git > /dev/null worktree remove $OTHER"; do
  assert_red "a foreign worktree removed behind a redirection: $c" --contains 'WORKTREE-REMOVE' -- run_hook "$MINE" "$c"
done
for c in 'git worktree prune&>/dev/null' 'git worktree prune>/dev/null' 'git worktree 2>&1 prune' 'git worktree > /dev/null prune' 'git worktree >| /dev/null prune'; do
  assert_red "a prune behind a redirection: $c" --contains 'WORKTREE-PRUNE' -- run_hook "$MINE" "$c"
done
for c in "git 2>&1 -C $OTHER clean -fd" "git -C $OTHER > /dev/null clean -fd"; do
  assert_red "a foreign tree changed behind a redirection: $c" --contains 'FOREIGN-WORKTREE' -- run_hook "$MINE" "$c"
done
assert_green "reading the list behind a redirection stays allowed" --not-contains '"decision": "block"' \
  -- run_hook "$MINE" 'git worktree 2>&1 list'
# A redirection in front of the command word, or between it and its flags, is not the command.
for c in '2>&1 pkill -f node' '>/dev/null pkill -f node' 'pkill 2>&1 -f node' 'pkill >&2 -f node' \
         'pkill &>/dev/null -f node' '>| /dev/null pkill -f node'; do
  assert_red "a kill by pattern behind a redirection: $c" --contains 'BROADCAST-KILL' -- run_hook "$MINE" "$c"
done
# The code of a trap is judged by every predicate, not only this one; a remote command is not.
assert_red "a trap that kills by pattern is refused" --contains 'BROADCAST-KILL' \
  -- run_hook "$MINE" "trap 'pkill -f node' EXIT"
assert_green "a kill on another machine is not a kill of an agent here" --not-contains '"decision": "block"' \
  -- run_hook "$MINE" "ssh h 'pkill -f node'"

# ── S2/H2 (2026-12-15): SHARED-BRANCH-REF, SHARED-CWD-CHECKOUT, JUNCTION-FOREIGN, 422 ──
# $1 = agent_id ("" = main thread), $2 = cwd, $3 = command; $H2_TYPE = agent_type.
# CLAUDE_PROJECT_DIR is what the harness gives every hook; the shared-checkout predicates read
# it, so it is set from $H2_PROJECT here and removed otherwise, never inherited from the shell
# that runs this suite.
run_h2() {
  local json
  json=$(MSYS2_ARG_CONV_EXCL='*' python3 -c '
import json, sys
aid, cwd, cmd = sys.argv[1:4]
d = {"hook_event_name": "PreToolUse", "tool_name": "Bash", "cwd": cwd, "session_id": "'"$MY_SID"'",
     "tool_input": {"command": cmd}}
if aid:
    d["agent_id"] = aid
if sys.argv[4]:
    d["agent_type"] = sys.argv[4]
print(json.dumps(d))' "$1" "$2" "$3" "${H2_TYPE:-}")
  if [ -n "${H2_PROJECT:-}" ]; then
    printf '%s' "$json" | CLAUDE_PROJECT_DIR="$H2_PROJECT" CROSS_AGENT_WORKTREE_OWNERS="$OWNERS_LEDGER" bash "$HOOK"
  else
    printf '%s' "$json" | env -u CLAUDE_PROJECT_DIR CROSS_AGENT_WORKTREE_OWNERS="$OWNERS_LEDGER" bash "$HOOK"
  fi
}
H2_PROJECT=""

# 143: two worktrees on one branch ref. Real git, because the predicate asks git which tree
# holds the branch. The fixture sits in a scratch-shaped root, so the context gate is passed
# by the cwd alone and no agent_id is needed (SHARED-CWD-CHECKOUT stays out of these cases).
H2_SCR="/tmp/claude-guard-$$/h2/sess/scratchpad"
H2_REPO="$H2_SCR/repo"
H2_W2="$H2_SCR/w2"
mkdir -p "$H2_SCR"
git init -q "$H2_REPO" &&
  git -C "$H2_REPO" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init &&
  git -C "$H2_REPO" branch feat &&
  git -C "$H2_REPO" worktree add -q "$H2_W2" feat
if ! git -C "$H2_W2" rev-parse --abbrev-ref HEAD 2>&1 | grep -qx feat; then
  echo "FATAL: the 143 fixture (two worktrees, feat checked out in $H2_W2) was not created"
  exit 1
fi
for c in "git checkout -B feat origin/feat" "git checkout --ignore-other-worktrees -B feat" \
         "git checkout -Bfeat" "git switch -C feat" "git switch --force-create=feat" \
         "git switch --force-create feat HEAD" "git branch -f feat HEAD" "git branch --force feat" \
         "cd $H2_REPO && git checkout -B feat" \
         "git checkout -fB feat" "git checkout -qBfeat" "git switch -qC feat" "git switch --force-c feat" \
         "git switch --force-cr=feat" "git branch -vf feat HEAD" "git branch --forc feat" \
         "env X=1 git checkout -B feat" "command git switch -C feat" "DATABASE_URL= git branch -f feat"; do
  assert_red "143: branch checked out in another worktree: $c -> BLOCK" \
    --contains 'SHARED-BRANCH-REF' -- run_h2 "" "$H2_REPO" "$c"
done
assert_red "143: the refusal names the tree that holds the branch and the safe form" \
  --contains "$H2_W2" --contains 'git switch -c' -- run_h2 "" "$H2_REPO" "git checkout -B feat"
for c in "git checkout -B own-new origin/feat" "git switch -c own-new feat" "git switch -C main" \
         "git branch -f own-new HEAD" "git checkout -B \"\$BR\"" "git branch feat-2" \
         "git checkout -bfeat-3" "git switch -c feat-3 feat" "git branch -D feat-gone" \
         "git branch -f -d feat" "git switch --force feat" "git branch --format=%(refname) feat"; do
  assert_green "143: not a branch of another worktree, or not literal: $c" \
    --not-contains '"decision": "block"' -- run_h2 "" "$H2_REPO" "$c"
done
assert_green "143: resetting the branch my own tree holds is mine to do" \
  --not-contains '"decision": "block"' -- run_h2 "" "$H2_W2" "git checkout -B feat"

# 312: a non-isolated agent (agent_id set, cwd = the session directory it shares with the
# orchestrator) moved the orchestrator's HEAD. Mirrors the reflog line of the incident:
#   checkout: moving from docs/worktree-leak-rate to refs/pr/1102
assert_red "312: non-isolated reviewer checks out a PR ref in the orchestrator's T3 worktree -> BLOCK" \
  --contains 'SHARED-CWD-CHECKOUT' -- run_h2 agent-R "$T3_CWD" "git checkout refs/pr/1102"
for c in "git switch feat" "git reset --hard origin/main" "git reset HEAD~1" \
         "git restore --source=HEAD~1 apps/x.ts" "git checkout -- apps/x.ts" "git restore apps/x.ts" \
         "DATABASE_URL= git checkout refs/pr/1102" "command git checkout refs/pr/1102" \
         "env X=1 git reset --hard" "(cd $MY_SESSION/scratchpad/co-R); git checkout refs/pr/1102" \
         "pushd $MY_SESSION/scratchpad/co-R && popd && git checkout refs/pr/1102"; do
  assert_red "312: non-isolated agent in the main checkout (no T3 path): $c -> BLOCK" \
    --contains 'SHARED-CWD-CHECKOUT' -- run_h2 agent-R "$FAKE_REPO" "$c"
done
assert_red "312: the orchestrator's own EnterWorktree tree is not the subagent's -> BLOCK" \
  --contains 'SHARED-CWD-CHECKOUT' -- run_h2 af64488b37f785454 "$FAKE_REPO/.claude/worktrees/feature-x" "git checkout feat"
H2_PROJECT="$FAKE_REPO"
assert_red "312: cwd inside CLAUDE_PROJECT_DIR is the shared directory -> BLOCK" \
  --contains 'SHARED-CWD-CHECKOUT' -- run_h2 agent-R "$FAKE_REPO/apps" "git checkout feat"
assert_green "312: an explicit cwd= outside CLAUDE_PROJECT_DIR is not the shared directory" \
  --not-contains '"decision": "block"' -- run_h2 agent-R "/fake/elsewhere/own-dir" "git checkout feat"
H2_PROJECT=""
for c in "cd $MY_SESSION/scratchpad/co-R && git checkout refs/pr/1102" \
         "git -C $MY_SESSION/scratchpad/co-R checkout refs/pr/1102" \
         "git checkout" "git status" "git log --oneline -3" "git diff HEAD~1" \
         "cd \"\$SCRATCH/co\" && git checkout refs/pr/1102"; do
  assert_green "312: own scratch checkout, a read, or a non-literal cd (stated gap): $c" \
    --not-contains '"decision": "block"' -- run_h2 agent-R "$T3_CWD" "$c"
done
assert_green "312: a checkout with the cwd inside my own scratch checkout passes" \
  --not-contains '"decision": "block"' -- run_h2 agent-R "$MY_SESSION/scratchpad/co-R" "git checkout refs/pr/1102"
assert_green "312: the main thread (no agent_id) is never gated by it" \
  --not-contains '"decision": "block"' -- run_h2 "" "$T3_CWD" "git checkout refs/pr/1102"
assert_green "312: an isolated native agent in .claude/worktrees/agent-<its id> passes" \
  --not-contains '"decision": "block"' -- run_h2 af64488b37f785454 "$FAKE_REPO/.claude/worktrees/agent-af64488b37f785454" "git reset --hard origin/main"
assert_green "312: ...also under the older agent-<first 8 chars> slug" \
  --not-contains '"decision": "block"' -- run_h2 af64488b37f785454 "$FAKE_REPO/.claude/worktrees/agent-af64488b" "git checkout feat"
assert_red "312: another agent's id in that worktree is not isolated there -> BLOCK" \
  --contains 'SHARED-CWD-CHECKOUT' -- run_h2 b000000000000000 "$FAKE_REPO/.claude/worktrees/agent-af64488b37f785454" "git checkout feat"
# Decided per git dir, not by cwd: an isolated agent aiming at a shared tree is refused too.
H2_PROJECT="$FAKE_REPO"
assert_red "312: an isolated agent aiming -C at the project checkout -> BLOCK" \
  --contains 'SHARED-CWD-CHECKOUT' -- run_h2 af64488b37f785454 "$FAKE_REPO/.claude/worktrees/agent-af64488b37f785454" "git -C $FAKE_REPO checkout feat"
H2_PROJECT=""
assert_red "312: an agent in its scratch checkout aiming at a T3 worktree -> BLOCK" \
  --contains 'SHARED-CWD-CHECKOUT' -- run_h2 agent-R "$MY_SESSION/scratchpad/co-R" "git -C $T3_CWD reset --hard"
assert_green "312: an isolated agent's checkout in its own tree, by -C, passes" \
  --not-contains '"decision": "block"' -- run_h2 af64488b37f785454 "$FAKE_REPO/.claude/worktrees/agent-af64488b37f785454" "git -C $FAKE_REPO/.claude/worktrees/agent-af64488b37f785454/apps checkout feat"
assert_green "312: an isolated agent's checkout in an unrelated repo outside the project passes" \
  --not-contains '"decision": "block"' -- run_h2 agent-R "$MY_SESSION/scratchpad/co-R" "git -C /fake/other-repo checkout main"

# 171: an agent resumed in the worktree of another agent while its own tree is on disk.
H2_WT="$H2_SCR/proj/.claude/worktrees"
H2_SELF=a1b2c3d4e5f60718
mkdir -p "$H2_WT/agent-$H2_SELF/apps/api" "$H2_WT/agent-b9b9b9b9b9b9b9b9/apps" "$H2_WT/agent-c7c7c7c7"
for c in "rm apps/x.ts" "sed -i '' s/a/b/ x.ts" "git commit -m x" "ls" "pnpm test" "cat x.ts" \
         "cd apps && ls" "cd \"\$OWN\" && ls" "ls; cd $H2_WT/agent-$H2_SELF" \
         "(cd $H2_WT/agent-$H2_SELF && ls); rm x" "cd $H2_WT/agent-$H2_SELF; rm x" \
         "cd $H2_WT/agent-$H2_SELF/gone && ls; rm x" "cd $H2_WT/agent-$H2_SELF && ls & rm x" \
         "cd $H2_WT/agent-$H2_SELF && echo '<<X' & rm x"$'\nX' "cd $H2_WT/agent-$H2_SELF && cat <<<X"$'\nls & rm x\nX' \
         "cd $H2_WT/agent-$H2_SELF && cat <<'E-X'"$'\nE\nE-X\nls & rm x\nE' \
         "cd $H2_WT/agent-$H2_SELF && echo \"\$(echo '\"')\" & rm \"x\"" \
         "cd $H2_WT/agent-$H2_SELF && echo \$((1<<2))"$'\nls & rm x\n2' \
         "cd $H2_WT/agent-$H2_SELF && echo \$'a\\'b' & rm 'x'" "cd $H2_WT/agent-$H2_SELF && ls # don't"$'\nls & rm \'x\''; do
  assert_red "171: resumed in another agent's tree: $c -> BLOCK" \
    --contains 'FOREIGN-CWD' --contains "agent-$H2_SELF" -- run_h2 "$H2_SELF" "$H2_WT/agent-b9b9b9b9b9b9b9b9" "$c"
done
assert_red "171: ...also below that tree's top, and with my tree under the older 8-character slug" \
  --contains 'FOREIGN-CWD' -- run_h2 c7c7c7c7d8d8d8d8 "$H2_WT/agent-b9b9b9b9b9b9b9b9/apps" "ls"
for c in "cd $H2_WT/agent-$H2_SELF && git status" "cd '$H2_WT/agent-$H2_SELF/apps' && ls" \
         "cd ../agent-$H2_SELF && git status" \
         "cd $H2_WT/agent-$H2_SELF && sed -i '' s/a/b/ apps/x.ts && git add apps/x.ts && git commit -m \"\$(date)\"" \
         "cd $H2_WT/agent-$H2_SELF && rm $H2_WT/agent-$H2_SELF/apps/x.ts" \
         "cd $H2_WT/agent-$H2_SELF && git commit -m 'a & b' > /tmp/log 2>&1" \
         "cd $H2_WT/agent-$H2_SELF && git commit -F - <<'EOF' && git push"$'\nsay "a & b\nEOF'; do
  assert_green "171: a command that first enters my own tree passes: $c" \
    --not-contains '"decision": "block"' -- run_h2 "$H2_SELF" "$H2_WT/agent-b9b9b9b9b9b9b9b9" "$c"
done
assert_red "171: ...and is judged from there: a step back into the other tree is refused" \
  --contains 'FOREIGN-WORKTREE' \
  -- run_h2 "$H2_SELF" "$H2_WT/agent-b9b9b9b9b9b9b9b9" "cd $H2_WT/agent-$H2_SELF && rm $H2_WT/agent-b9b9b9b9b9b9b9b9/x"
H2_OWN="$H2_WT/agent-$H2_SELF"
H2_SIB=agent-b9b9b9b9b9b9b9b9
for c in "rm -rf ../$H2_SIB/x" "cd ../$H2_SIB && rm -rf x" "cd ../$H2_SIB && ls" "git -C ../$H2_SIB status" \
         "git status; cd -; git commit -am x" "cd - && ls" "cd \"\$OLDPWD\" && ls" "rm \"\$OLDPWD/x\"" "cd ~- && ls" \
         "cd .. && cd $H2_SIB && git status" "cd \"\$D\" && ls" "(cd ../$H2_SIB && ls)" "bash -c 'cd ../$H2_SIB && ls'" \
         "echo \$(cd ../$H2_SIB && git stash)" "cd apps && git -C ../../$H2_SIB commit -m x" "git --git-dir=../$H2_SIB/.git log" \
         "cd /nope; rm -rf ../$H2_SIB/x" "cd /tmp; git -C ../$H2_SIB status" "cd /nope; cd ../$H2_SIB; ls" \
         "GIT_DIR=../$H2_SIB/.git git status" "GIT_WORK_TREE=../$H2_SIB git checkout ." "env GIT_DIR=../$H2_SIB/.git git reset --hard" \
         "export GIT_DIR=../$H2_SIB/.git && git reset --hard" "env -C ../$H2_SIB rm x" "env --chdir=../$H2_SIB git commit -am x" \
         "env --chdir ../$H2_SIB ls" "rm ~+/../$H2_SIB/x"; do
  assert_red "171: a command that enters my tree and then goes back: $c -> BLOCK" \
    --contains 'FOREIGN-' -- run_h2 "$H2_SELF" "$H2_WT/$H2_SIB" "cd $H2_OWN && $c"
done
# The same paths from my own tree: they spell no `.claude/worktrees/`, so they are resolved.
for c in "rm -rf ../$H2_SIB/x" "cd ../$H2_SIB && rm -rf x" "cd .. && rm -rf $H2_SIB" "git -C ../$H2_SIB commit -m x" \
         "rm -rf ../agent-b9*" "rm -rf ../*" "echo x > ../$H2_SIB/x" "cd ../$H2_SIB && git reset --hard" "rm -rf ../../worktrees" \
         "cd ../$H2_SIB; git checkout ." "(cd apps && ls); rm ../$H2_SIB/x" \
         "(cd ../$H2_SIB && rm x)" "cd apps; F=(\$(ls)); (ls; ls)& wait; cd ../..; rm $H2_SIB/x" "cp apps/x.ts ../$H2_SIB/apps/" "sed -i '' s/a/b/ ../$H2_SIB/x.ts" \
         "cd /nope; rm -rf ../$H2_SIB/x" "cd /tmp & rm -rf ../$H2_SIB/x" "cd /tmp | true; rm -rf ../$H2_SIB/x" \
         "cd /nope || rm -rf ../$H2_SIB/x" "cd /nope; git -C ../$H2_SIB commit -am x" "cd /nope; cd ../$H2_SIB; rm y" \
         "(cd ../$H2_SIB; case x in a) rm y;; esac)" "(cd ../$H2_SIB # :)"$'\n'"rm x)" "(echo \$(ls); cd ../$H2_SIB; rm y)" \
         "(echo \$(ls) && cd apps); rm ../$H2_SIB/x" "git --git-dir=../$H2_SIB/.git commit -m x" \
         "git --git-dir ../$H2_SIB/.git --work-tree ../$H2_SIB add ." "GIT_DIR=../$H2_SIB/.git git reset --hard" \
         "git --git-dir=../../$H2_SIB/.git -C apps reset --hard" "GIT_DIR=../../$H2_SIB/.git git -C apps reset --hard" \
         "GIT_WORK_TREE='../$H2_SIB' git checkout ." "GIT_DIR=.git GIT_WORK_TREE=../$H2_SIB git checkout ." \
         "GIT_DIR=/x/git GIT_WORK_TREE=../$H2_SIB /usr/bin/git checkout ." "git -C ../$H2_SIB --work-tree=/tmp reset HEAD~1" \
         "env -C ../$H2_SIB rm x" "env -iC ../$H2_SIB touch x" "env -u A -C ../$H2_SIB rm x" "env --chdir=../$H2_SIB git commit -am x" \
         "env -C ../$H2_SIB bash -c 'ls; rm x'" "export GIT_DIR=../$H2_SIB/.git; git reset --hard" "rm ~+/../$H2_SIB/x" \
         "cd ../$H2_SIB && cd apps && cd - && rm x" "cd ../$H2_SIB; cd /tmp; cd -; rm x" "cd /tmp/gone/x; rm -rf ../*" \
         "git clone /tmp/src.git ../$H2_SIB/x" "git clone -bfoo /tmp/src.git ../$H2_SIB/x" "git init -bfoo ../$H2_SIB/x" \
         "git init --separate-git=../$H2_SIB/g /tmp/x" "git diff --output=../$H2_SIB/d.txt" "cd ../$H2_SIB && git clone /tmp/src.git" \
         "cd /nope; rm -rf .." \
         "(cd ../$H2_SIB; cat <<A <<-B"$'\n'")"$'\n'"A"$'\n'"	)"$'\n'"	B"$'\n'"rm x)" \
         "(cd ../$H2_SIB; cat <<'a b'"$'\n'")"$'\n'"a b"$'\n'"rm x)" \
         "(cd ../$H2_SIB; echo \"\$(cat <<'E'"$'\n'")) :)"$'\n'"E"$'\n'")\"; rm x)" "(cd ../$H2_SIB; cat <<E"$'\n'")"$'\n'"E"$'\n'"rm x)" \
         "(cd /tmp; cat <<E"$'\n'"("$'\n'"E"$'\n'"ls); rm ../$H2_SIB/x"; do
  assert_red "a relative path from my own tree into another agent's: $c -> BLOCK" \
    --contains 'FOREIGN-WORKTREE' -- run_h2 "$H2_SELF" "$H2_OWN" "$c"
done
for c in "cd .. && ls" "ls ../$H2_SIB" "git -C ../$H2_SIB log -1" "rm apps/../x.ts" "cd apps && rm ../x.ts" \
         "cd apps && git -C .. commit -m x" "rm -rf apps/*" "cd apps && echo x > y; cd .. && git add y" \
         "git diff HEAD..origin/main > /tmp/d.txt" "cp ../$H2_SIB/x.ts apps/x.ts" "cd - && ls" \
         "sed -i '' '/CREATE \${DB} x/d' apps/x.ts" "sed -i '' '/a*b/d' \$D/x.ts" \
         "cd apps/api; ls; cd ../..; rm -rf dist" "cd apps; F=(\$(ls)); (ls; ls)& wait; cd ..; rm x" \
         "(cd ../$H2_SIB && ls); rm x" "(cd apps && rm ../x); rm y" "(cd ../$H2_SIB && git log); git commit -m x" \
         "git --git-dir=.git --work-tree=. add x" "git -C ../$H2_SIB stash list" \
         "git clone -bfoo ../$H2_SIB apps/r" "git clone /tmp/src.git /tmp/dst" "git worktree add ../agent-d5d5d5d5d5d5d5d5" \
         "env -C apps rm x" "env -C ../$H2_SIB ls" "env A=1 git -C apps commit -m x" "rm ~+/x" "cd ~+ && rm x" \
         "cd apps && cd - && rm x" "cd apps && cd api; ls; cd ../..; rm -rf dist" \
         "cat > f <<E"$'\n'"a((b) => c)"$'\n'"E"$'\n'"cat > g <<E"$'\n'"x"$'\n'"E"$'\n'"cd apps/api; ls; cd ../..; rm f" \
         "cd apps/api && ls; cd ../.. && git commit -m \"\$(cat <<'E'"$'\n'"fix (a (b)): it's :)"$'\n'$'\n'"- x (y"$'\n'"E"$'\n'")\"" \
         "cd apps/api && ls; cd ../.. && cat > f <<-E"$'\n'"	(a :)"$'\n'$'\n'"	E"$'\n'"rm f" \
         "cd apps/api && ls; cd ../.. && cat > f <<E"$'\n'"E"$'\n'"rm f" "(cat <<E"$'\n'"("$'\n'"E"$'\n'"ls); rm x"; do
  assert_green "a relative path that stays in my tree, or a read: $c" \
    --not-contains '"decision": "block"' -- run_h2 "$H2_SELF" "$H2_OWN" "$c"
done
H2_PROJECT="$H2_SCR/proj"
for c in "git clone -bfoo /tmp/src.git ../../../apps/r" "git diff --output=../../../d.txt" \
         "git -C ../../.. clean -fd" "cd ../../.. && git stash" "rm -rf ../../../apps/x" "cd /nope; rm -rf ../../../apps/x" \
         "cd /tmp & git -C ../../.. commit -am x" "git --work-tree=../../.. checkout ." \
         "git -C ../../.. --work-tree=/tmp commit -m x" \
         "false && cd apps/api; git -C ../../.. clean -fd" "if false; then cd apps/api; fi; git -C ../../.. clean -fd" \
         "! true && cd apps/api; rm -rf ../../../apps" "cd /nope/x; cd /tmp; cd /nope; git -C ../../.. clean -fd" \
         "cd nope; cd ../apps/api; git -C ../../.. clean -fd"; do
  assert_red "a relative path from my own tree into the shared checkout: $c -> BLOCK" \
    --contains 'SHARED-C' -- run_h2 "$H2_SELF" "$H2_OWN" "$c"
done
for c in "git -C ../../.. log" "git -C ../../.. stash list" "cd apps/api; ls; cd ../..; rm -rf dist" "cd apps; cd ..; git stash push -u" \
         "cd ../../.. && git fetch origin main"; do
  assert_green "a read of the shared checkout, or a change in my tree: $c" \
    --not-contains '"decision": "block"' -- run_h2 "$H2_SELF" "$H2_OWN" "$c"
done
H2_PROJECT=""
for c in "cd ../t3-other && rm x" "rm -rf ../t3-other/apps" "git -C ../t3-other commit -am x"; do
  assert_red "a relative path from a T3 worktree into another: $c -> BLOCK" \
    --contains 'FOREIGN-WORKTREE' -- run_h2 "" "$T3_CWD" "$c"
done
assert_green "171: an agent dispatched with cwd= into an existing tree has no tree of its own" \
  --not-contains '"decision": "block"' -- run_h2 d0d0d0d0d0d0d0d0 "$H2_WT/agent-b9b9b9b9b9b9b9b9" "ls && pnpm test"
assert_green "171: an agent in its own tree passes" \
  --not-contains '"decision": "block"' -- run_h2 "$H2_SELF" "$H2_WT/agent-$H2_SELF" "ls && pnpm test"
assert_green "171: the main thread in an agent's tree passes" \
  --not-contains '"decision": "block"' -- run_h2 "" "$H2_WT/agent-b9b9b9b9b9b9b9b9" "ls"

# 400: a read-only agent writing by shell into the checkout it shares with its dispatcher.
H2_PROJECT="$FAKE_REPO"
for H2_TYPE in code-reviewer security-reviewer copy-reviewer spec-reviewer silent-failure-hunter Explore Plan \
               pr-review-toolkit:code-reviewer x:y:security-reviewer; do
  assert_red "400: $H2_TYPE writes a file into the shared checkout -> BLOCK" \
    --contains 'READONLY-WRITE' --contains "${H2_TYPE##*:}" -- run_h2 agent-R "$FAKE_REPO" "echo x > apps/x.ts"
done
H2_TYPE=code-reviewer
for c in "echo x >> docs/x.md" "echo x | tee apps/x.ts" "sed -i '' s/a/b/ apps/x.ts" "rm apps/x.ts" \
         "mv apps/x.ts /tmp/x.ts" "cp /tmp/x.ts apps/x.ts" "touch apps/x.ts" "cd apps && echo x > x.ts" \
         "echo x > $FAKE_REPO/apps/x.ts" "cd /tmp && echo x > $FAKE_REPO/x.ts" "dd if=/tmp/a of=x.ts" \
         "find apps -name '*.ts' -delete" "git stash push -u" "git add x.ts" "git commit -m x" \
         "git merge origin/main" "git apply /tmp/p.diff" "git -C $FAKE_REPO clean -fd" \
         "git diff > review.diff" "bash -c 'echo x > apps/x.ts'" \
         "touch apps/x.ts /tmp/x" "chmod +x apps/x.sh /tmp/x" "sed -i '' s/a/b/ apps/x.ts /tmp/x" \
         "cp -t apps /tmp/x.ts" "patch -p1 < /tmp/p.diff" "git pull" "gh pr checkout 12" \
         "git merge --stat origin/main" "git apply --stat --apply /tmp/p.diff" "git update-ref HEAD abc1234" \
         "git stash push -m list" "git add -- -n" "git sparse-checkout set apps" \
         "cp --target-directory=apps /tmp/x.ts" "cp -tapps /tmp/x.ts" "rsync -t /tmp/x.ts apps/" \
         "cp -rt apps /tmp/x.ts" "mv --target-directory=apps /tmp/x.ts" "patch -p1 -i /tmp/p.diff" \
         "patch -d apps -i /tmp/p.diff" "chmod -x apps/x.sh" "chmod --reference=/tmp/x apps/x.sh" \
         "sed -i '' 's/a/b/w apps/out' /tmp/x" "sed -n '/a/w apps/out' /tmp/x" "sed -Ei '' s/a/b/ apps/x.ts" \
         "sed -I '' s/a/b/ apps/x.ts" "sed --in s/a/b/ apps/x.ts" \
         "sed -n -e'/a/w apps/out' /tmp/x" "sed -n '\\,a,w apps/out' /tmp/x" "cp -St apps /tmp/x.ts" \
         "cd /tmp && patch -d $H2_PROJECT/apps -r x.rej" "cd /tmp && patch --reject-file=$H2_PROJECT/x.rej x" \
         "git symbolic-ref HEAD refs/heads/x" "git bisect start" \
         "git symbolic-ref --del refs/x" "git symbolic-ref -qd refs/x" "git symbolic-ref -d refs/x" \
         "git commit -m --dry-run" "git clean -f -e -n" "git apply --stat --app /tmp/p.diff" \
         "sed -n '1i\\hello"$'\n'"w apps/out' /tmp/x" "sed -n \$'1i\\\\hello\\nw apps/out' /tmp/x" \
         "sed --expression='w apps/out' /tmp/x" "sed --expression 'w apps/out' /tmp/x" "sed -n '5{w apps/out"$'\n'"}' /tmp/x" \
         "sed 's,a,b,;w apps/out' /tmp/x" "sed 's/a/b/;s/c/d/gw apps/out' /tmp/x" "sed '1,/x/!w apps/out' /tmp/x" \
         "sed 's/[/]/x/;w apps/out' /tmp/x" "sed -l 5 'w apps/out' /tmp/x" "sed 'a x\\\\"$'\n'"w apps/out' /tmp/x" \
         "sed 'w apps/out' /tmp/x -e p" "sed -ne 'w apps/out' /tmp/x" "sed -i .bak 'w apps/out' /tmp/x" \
         "cd /tmp && patch -o $H2_PROJECT/x /tmp/x /tmp/p.diff" "cp --target-dir=apps /tmp/x.ts" \
         "gh -R o/r pr checkout 12" "gh pr -R o/r checkout 12" "gh co 12"; do
  assert_red "400: a reviewer in the shared checkout: $c -> BLOCK" \
    --contains 'READONLY-WRITE' -- run_h2 agent-R "$FAKE_REPO" "$c"
done
# A glob is judged by the folder before it, and a `cd` counts only for what `&&` joins to it.
for c in "rm -rf *" "rm -rf apps/*" "rm apps/*.ts" "sed -i '' s/a/b/ apps/*.ts" "chmod +x *" "mv apps/*.ts /tmp/" \
         "touch apps/{a,b}.ts" "rm -rf ../*" "rm -rf .." "rm -rf ./apps/?" "rm apps/\$f" "cd apps && rm *.ts" \
         "cd /nope; echo x > apps/x" "cd /tmp & echo x > apps/x" "cd /tmp || echo x > apps/x" "cd /tmp | echo x > apps/x" \
         "cd /tmp"$'\n'"echo x > apps/x" "cd /tmp && ls; echo x > apps/x" "! cd /tmp && echo x > apps/x" \
         "echo x > /FAKE/Repo/cheekycheeseit_crm/apps/x" "rm /fake/repo/CHEEKYCHEESEIT_CRM/apps/x" \
         "[[ a ]] > apps/f" "(( 1 )) > apps/f" "echo [[ > apps/f ]]" "[[ \$(echo x > apps/f) ]]" "echo \"[[ \" > apps/f \" ]]\"" \
         "[[ a > b ]] && echo x > apps/f" "(( n > 3 )) || echo x > apps/f" "[[ a ]] && cat > apps/f && [[ b ]]"; do
  assert_red "400: a reviewer in the shared checkout: $c -> BLOCK" \
    --contains 'READONLY-WRITE' -- run_h2 agent-R "$FAKE_REPO" "$c"
done
for c in "git push" "git push origin HEAD" "git branch -D x" "git branch -d x" "git branch -m a b" "git branch -M b" "git branch new" \
         "git branch -f x HEAD" "git branch --unset-upstream" "git branch -u origin/x" "git tag v1" "git tag -d v1" "git tag -a v1 -m x" \
         "git config user.name x" "git config --unset user.name" "git config --global user.name x" "git config set a.b c" \
         "git config -e" "git config --add a.b c" "git worktree add apps/co" "git worktree add -b x ./co origin/main" \
         "git diff --output=apps/x" "git diff --output apps/x" "git log --output=x" "git archive -o x.tar HEAD" "git format-patch -1" \
         "git fetch origin main:main" "git fetch origin +main:refs/heads/main" "git submodule update --init" "git commit -m -h" \
         "git commit -m --help" "git remote add x https://e.x/y" "git notes add -m x" "git bundle create x.bundle HEAD" \
         "git -C apps push" "git replace a b" "git reflog expire --all" "git reflog delete HEAD@{1}" "git gc" "git prune" \
         "git repack -ad" "git filter-branch --all" "git worktree lock x" "git clone https://e.x/o/r.git" "git clone https://e.x/o/r.git apps/r" \
         "git init" "git init apps/x" "git my-alias" "git --git-dir=$FAKE_REPO/.git commit -m x" "git --git-dir=.git tag v1" "git --work-tree=/tmp commit -m x" \
         "cd /nope; git checkout ." "cd /tmp; git reset --hard" "cd /nope; cd apps; rm x" "cd /tmp; cd $FAKE_REPO/apps && rm x"; do
  assert_red "400: a reviewer changes refs, config or files through git: $c -> BLOCK" \
    --contains 'READONLY-WRITE' -- run_h2 agent-R "$FAKE_REPO" "$c"
done
# `~+`, `cd -` and `env -C` name a directory too, and `git fetch -f` takes no value.
for c in "rm -rf ~+/apps" "cd ~+ && rm apps/x" "cd ~+/apps && rm x" "echo x > ~+/f" "git -C ~+ commit -m x" "rm -rf \$PWD/apps" \
         "cd /tmp && cd - && rm -rf apps/*" "cd /tmp && cd - && git commit -m x" "cd - && rm x" "cd /tmp && cd \$OLDPWD && rm -rf apps" \
         "cd /tmp && cd ~- && rm x" "pushd /tmp && popd && rm x" "env -C apps rm x" "cd /tmp && env -C $FAKE_REPO rm x" \
         "cd /tmp && env --chdir=$FAKE_REPO git commit -m x" "git fetch -f origin main:main" "git fetch origin -f main:main" \
         "git branch --sort -committerdate new x" "git tag --sort -v:refname v1" "GIT_DIR=.git git commit -m x" \
         "cd /tmp && GIT_DIR=$FAKE_REPO/.git git commit -m x" "git clone -o /tmp/q https://e.x/o/r.git" \
         "git clone --branch main /tmp/src.git" "git clone -b main /tmp/src.git" "git clone --branch main --depth 1 /tmp/src.git" \
         "git clone --branch --help /tmp/src.git" "git clone -bfoo /tmp/src.git apps/r" "git clone -qbfoo /tmp/src.git apps/r" \
         "git init -bfoo apps/x" "git init --separate-git=apps/g /tmp/x" "git init --se=apps/g /tmp/x" \
         "git clone https://e.x/o/r.git apps/r -o /tmp/q" "git clone --orig /tmp/q https://e.x/o/r.git" "git init -b /tmp/q" \
         "git init apps/x --template /tmp/q" "git init --separate-git-dir apps/g /tmp/x"; do
  assert_red "400: a reviewer names the shared checkout another way: $c -> BLOCK" \
    --contains 'READONLY-WRITE' -- run_h2 agent-R "$FAKE_REPO" "$c"
done
# A block that `&&` joins to a `cd` runs there, and nothing after the block does.
for c in "cd /tmp; { echo x > y; }" "{ cd /tmp; echo x > y; }" "cd /tmp && { echo x; }; echo x > y" "cd /tmp && { ls; }"$'\n'"rm x" \
         "cd /tmp && { ls; } & rm x" "cd /tmp | { echo x > y; }" "cd /tmp && true || { echo x > y; }" "cd /tmp && { ls; }; { rm x; }" \
         "if cd /tmp; then :; else echo x > y; fi" "if ! cd /tmp && { rm x; }; then ls; fi" \
         "cd /tmp && if true; then ls; fi; echo x > y" "cd /tmp && { cd $FAKE_REPO; rm x; }" \
         "cd /tmp && for i in 1; do rm x; cd $FAKE_REPO; done" "cd /tmp && (ls; cd $FAKE_REPO; rm x)" \
         "cd /tmp && { eval 'cd $FAKE_REPO'; rm x; }" "cd /tmp && { ls; } # {"$'\n'"rm x" "cd /tmp && echo {; rm x; echo }" \
         "cd /tmp && f() { rm x; }; cd $FAKE_REPO; f"; do
  assert_red "400: a reviewer writes where the cd may not hold: $c -> BLOCK" \
    --contains 'READONLY-WRITE' -- run_h2 agent-R "$FAKE_REPO" "$c"
done
# The passing side of both loops.
for c in "cd /tmp && { echo x > y; }" "cd /tmp && { echo x > y; rm z; }" "cd /tmp && if [ -f x ]; then echo x > y; fi" \
         "cd /tmp && if true; then rm x; else rm y; fi" "cd /tmp && for i in 1 2; do echo \$i > f; done" \
         "cd /tmp && (echo x > y; rm z)" "cd /tmp && {"$'\n'"  echo x > y"$'\n'"  rm z"$'\n'"} && ls" \
         "cd /tmp && { { ls; }; if true; then rm x; fi; } && rm y" "cd /tmp && { echo \"\$(ls; pwd)\" > x; rm y; }" \
         "cd /tmp && { cat > f <<E"$'\n'"# a () case }"$'\n'"E"$'\n'"rm x; }" \
         "cd /tmp && git commit -m \"\$(cat <<'E'"$'\n'"in case (a) # b"$'\n'"E"$'\n'")\" && rm x" \
         "cd /tmp && cd b && cd - && rm x" "cd /tmp && rm ~+/x" "cd /tmp && cd - && git log" "git branch --sort -committerdate" \
         "git tag --sort -v:refname" "git branch -a --sort=-committerdate" "git fetch -f origin main" "env -C apps ls" \
         "git clone -o x https://e.x/o/r.git /tmp/r" "git clone -c a.b=c --reference $FAKE_REPO https://e.x/r /tmp/r" \
         "git init -b main /tmp/x" "git clone --branch main /tmp/src.git /tmp/dst" "git clone --help" "git init --help" "git init -h" \
         "git clone -qb foo /tmp/src.git /tmp/dst" "git clone -bfoo /tmp/src.git /tmp/dst" "git init -bfoo /tmp/x"; do
  assert_green "400: a reviewer lists, or writes outside the shared checkout: $c" \
    --not-contains '"decision": "block"' -- run_h2 agent-R "$FAKE_REPO" "$c"
done
assert_red "400: a reviewer in its scratch checkout aiming at a T3 worktree -> BLOCK" \
  --contains 'READONLY-WRITE' -- run_h2 agent-R "$MY_SESSION/scratchpad/co-R" "echo x > $T3_CWD/x.ts"
for c in "git diff origin/main > $MY_SESSION/scratchpad/co-R/d.txt" "cp apps/x.ts $MY_SESSION/scratchpad/x.ts" \
         "mkdir -p $MY_SESSION/scratchpad/code-reviewer-1" "pnpm test > /dev/null 2>&1" "git fetch origin main" \
         "git worktree add --detach $MY_SESSION/scratchpad/co-R abc1234" "git stash list" "git apply --check /tmp/p.diff" \
         "cd $MY_SESSION/scratchpad/co-R && sed -i '' s/a/b/ x.ts && git commit -am x" \
         "git -C $MY_SESSION/scratchpad/co-R stash push -u" "grep -rn 'a > b' apps" "echo x > \"\$OUT\"" \
         "find apps -name '*.ts'" "git log --oneline -3" "sed -n 1,5p apps/x.ts" \
         "sed -i '' 's/a/with w x/' $MY_SESSION/scratchpad/x.ts" "sed -i '' 's/a*/w x/' $MY_SESSION/scratchpad/x.ts" \
         "chmod 755 $MY_SESSION/scratchpad/x.sh" "truncate -s 0 $MY_SESSION/scratchpad/x" \
         "mkdir -m 700 $MY_SESSION/scratchpad/d" "touch -t 202701010000 $MY_SESSION/scratchpad/x" \
         "git clean -nd" "git add --dry-run apps" "gh pr diff 12" \
         "git stash list" "rsync -t apps/x.ts $MY_SESSION/scratchpad/" "cp -t $MY_SESSION/scratchpad apps/x.ts" \
         "patch -p1 -d $MY_SESSION/scratchpad/co-R -i /tmp/p.diff" "gh -R o/r pr view 12" \
         "git symbolic-ref refs/remotes/origin/HEAD" "git bisect log" "cp -rp apps $MY_SESSION/scratchpad/" \
         "git symbolic-ref -q --short HEAD" "git sparse-checkout list" "git bisect view" "patch --dry-run -p1 -i /tmp/p.diff" \
         "sed -n 1,5p /tmp/web/x.ts" "sed -n 1,5p src/web/x.ts" "sed -n -e 5p -e '/w x/,$ p' apps/web/x.ts" \
         "sed -n '/^## Now we/,/^## /p' apps/x.md" "sed '1i\\now w x' apps/x.ts" "sed 's#a/w x#b#g; s/now/w/' apps/x.ts" \
         "sed '/a/{s/w x/y/;n;d;}' apps/x.ts" "sed -E 's/(w+) x/\\1/' apps/x.ts" "sed ':a;N;\$!ba;s/w\\n/ w x/g' apps/x.ts" \
         "sed -n 's/a/b/w $MY_SESSION/scratchpad/out' apps/x.ts" "sed -n '/show w x/p' apps/x.ts" \
         "cd $MY_SESSION/scratchpad/co-R && gh pr checkout 12 && patch -p1 < /tmp/p.diff"; do
  assert_green "400: a reviewer's read, scratch write or variable target (stated gap): $c" \
    --not-contains '"decision": "block"' -- run_h2 agent-R "$FAKE_REPO" "$c"
done
for c in "[[ a > b ]]" "[[ 3 > 2 ]] && echo y" "(( n > 3 ))" "(( n > 3 )) && ls" "while (( n > 3 )); do ls; done" \
         "if [[ \"\$a\" > \"\$b\" ]]; then echo y; fi" "ls && [[ b > a ]] || echo n" "[[ a > b && c > d ]]" \
         "git branch" "git branch --show-current" "git branch -a" "git branch -r --contains HEAD" "git branch --list 'x*'" \
         "git branch --merged main" "git branch -vv" "git tag" "git tag -l 'v*'" "git tag --points-at HEAD" \
         "git config --get user.name" "git config user.name" "git config -l" "git config get user.name" \
         "git remote -v" "git remote get-url origin" "git fetch origin main" "git fetch origin pull/1/head:refs/pr/1" \
         "git fetch https://e.x/o/r.git main" "git fetch git@e.x:o/r.git main" "git commit --help" "git push -h" "git push --dry-run" \
         "git submodule status" "git diff --output=$MY_SESSION/scratchpad/d" "git archive -o $MY_SESSION/scratchpad/x.tar HEAD" \
         "git worktree list" "git bundle verify x" "git reflog" "git reflog -5" "git reflog show main" "git replace -l" \
         "git rev-parse HEAD" "git merge-tree --write-tree HEAD origin/main" "git --version" "git" "git for-each-ref" "git \$SUB" \
         "git clone -b main --depth 1 https://e.x/o/r.git $MY_SESSION/scratchpad/r" "git init $MY_SESSION/scratchpad/r" \
         "git --git-dir=$MY_SESSION/scratchpad/r/.git --work-tree=$MY_SESSION/scratchpad/r commit -m x" \
         "git worktree add --no-checkout $MY_SESSION/scratchpad/co-R abc1234" "cd /tmp && rm -rf x/*" "rm -rf $MY_SESSION/scratchpad/*" "ls apps/*" \
         "git grep -n x -- 'apps/*.ts'" "cd $MY_SESSION/scratchpad && echo x > a && git -C co-R commit -am x" "cd apps && ls .."; do
  assert_green "400: a reviewer compares, lists or writes to scratch: $c" \
    --not-contains '"decision": "block"' -- run_h2 agent-R "$FAKE_REPO" "$c"
done
assert_green "400: a reviewer given its own worktree writes there" --not-contains '"decision": "block"' \
  -- run_h2 "$H2_SELF" "$FAKE_REPO/.claude/worktrees/agent-$H2_SELF" "echo x > x.ts && git commit -am x"
H2_TYPE=x:coder
assert_green "400: a prefixed writer's role is not gated by it" \
  --not-contains 'READONLY-WRITE' -- run_h2 agent-R "$FAKE_REPO" "echo x > apps/x.ts"
H2_TYPE=coder
assert_green "400: a writer's role is not gated by it" \
  --not-contains 'READONLY-WRITE' -- run_h2 agent-R "$FAKE_REPO" "echo x > apps/x.ts"
H2_TYPE=code-reviewer
assert_green "400: the main thread started as that role (--agent) is not gated by it" \
  --not-contains 'READONLY-WRITE' -- run_h2 "" "$T3_CWD" "echo x > apps/x.ts"
# The main checkout is found through git when CLAUDE_PROJECT_DIR is unset or names a T3 worktree.
# The fixture is outside /tmp/claude-*: a scratch root would count as the agent's own.
H2_TYPE=code-reviewer
H2_MAIN="$(mktemp -d)/repo"
H2_T3="$(dirname "$H2_MAIN")/.t3/worktrees/repo/t3-a"
git init -q "$H2_MAIN" && mkdir "$H2_MAIN/apps" &&
  git -C "$H2_MAIN" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init &&
  git -C "$H2_MAIN" worktree add -q --detach "$H2_T3"
if [ ! -f "$H2_T3/.git" ]; then
  echo "FATAL: the fixture (a T3 worktree of $H2_MAIN) was not created"
  exit 1
fi
H2_PROJECT=""
for c in "echo x > apps/x" "rm -rf *" "git commit -m x"; do
  for d in "$H2_MAIN" "$H2_MAIN/apps"; do
    assert_red "400: no project directory, a reviewer in the main checkout (${d##*/}): $c -> BLOCK" \
      --contains 'READONLY-WRITE' -- run_h2 agent-R "$d" "$c"
  done
done
H2_PROJECT="$H2_T3"
for c in "echo x > $H2_MAIN/apps/x" "git -C $H2_MAIN commit -m x" "cd $H2_MAIN && rm apps/x"; do
  assert_red "400: the project directory is a T3 worktree, a reviewer writes to the main checkout: $c -> BLOCK" \
    --contains 'READONLY-WRITE' -- run_h2 agent-R "$H2_T3" "$c"
done
H2_TYPE=coder
assert_red "312: ...and a writer moves the main checkout's HEAD -> BLOCK" \
  --contains 'SHARED-CWD-CHECKOUT' -- run_h2 agent-R "$H2_T3" "git -C $H2_MAIN checkout x"
# The git dir of a linked worktree lies inside the main checkout, yet it serves the linked tree.
# git reports the main checkout by its physical path (macOS: /private/var for /var).
H2_REAL="$(cd "$H2_MAIN" && pwd -P)"
H2_ADMIN="$H2_REAL/.git/worktrees"
git -C "$H2_MAIN" worktree add -q --detach "${H2_T3%a}b"
if [ ! -f "$H2_ADMIN/t3-a/gitdir" ] || [ ! -f "$H2_ADMIN/t3-b/gitdir" ]; then
  echo "FATAL: the fixture (the git dirs of two linked worktrees) was not created"
  exit 1
fi
for c in "git --git-dir=$H2_ADMIN/t3-a --work-tree=. add x" "git --git-dir $H2_ADMIN/t3-a --work-tree . commit -m x" \
         "GIT_DIR=$H2_ADMIN/t3-a GIT_WORK_TREE=. git add x" "git --git-dir=$H2_ADMIN/t3-a commit -m \$'a\\0b'"; do
  assert_green "312: a T3 worktree names its own git dir: $c" \
    --not-contains '"decision": "block"' -- run_h2 "" "$H2_T3" "$c"
done
for c in "git --git-dir=$H2_ADMIN/t3-b --work-tree=. add x" "git --git-dir $H2_ADMIN/t3-b --work-tree . commit -m x" \
         "git --git-dir=$H2_ADMIN/t3-a --work-tree=$H2_REAL add x" "git --git-dir=$H2_REAL/.git --work-tree=. add x" \
         "git --git-dir=$H2_ADMIN/t3-a/../.. commit -m x" "git --git-dir=$H2_ADMIN/gone commit -m x" \
         "rm -rf $H2_ADMIN/t3-a" "echo x > $H2_ADMIN/t3-a/HEAD"; do
  assert_red "312: a T3 worktree names a git dir or a tree that is not its own: $c -> BLOCK" \
    --contains '"decision": "block"' -- run_h2 "" "$H2_T3" "$c"
done
rm -rf "$(dirname "$H2_MAIN")"
H2_TYPE=""
H2_PROJECT=""

# 400: a directory link (junction / directory symlink) into a tree that is not mine. Windows
# commands, judged here on synthetic payloads (this suite runs on macOS and Linux).
for c in "cmd //c mklink /J node_modules $OTHER/node_modules" \
         "cmd /c \"mklink /D nm $OTHER/node_modules\"" "cmd.exe /C mklink /j nm 'C:\\other\\node_modules'" \
         "mklink /J nm $OTHER" \
         "powershell -Command \"New-Item -ItemType Junction -Path nm -Target $OTHER/node_modules\"" \
         "pwsh -c 'ni -Path nm -ItemType SymbolicLink -Value C:/other/node_modules'" \
         "powershell.exe -NoProfile -Command \"cd x; New-Item -Type Junction nm -Target $OTHER\"" \
         "pwsh -Command \"New-Item -Force -ItemType Junction -Path nm -Target $OTHER\"" \
         "cmd /c \"cd x && mklink /J nm $OTHER\"" "cmd //c \"echo hi & mklink /D nm $OTHER\"" \
         "pwsh -c \"cd x | New-Item -ItemType Junction -Path nm -Target $OTHER\""; do
  assert_red "400: directory link to a foreign target: $c -> BLOCK" \
    --contains 'JUNCTION-FOREIGN' -- run_h2 "" "$MINE" "$c"
done
assert_red "400: a link from my scratch checkout into a sibling's unrecorded one -> BLOCK" \
  --contains 'JUNCTION-FOREIGN' -- run_h2 agent-A "$MY_SESSION/scratchpad/co-A" "cmd //c mklink /J nm $MY_SESSION/scratchpad/co-B/node_modules"
for c in "cmd //c mklink /J nm $MINE/packages/shared" "mklink /J nm packages/shared" \
         "mklink link $OTHER/f.txt" "echo \"mklink /J nm $OTHER\"" "grep -rn mklink .claude/hooks" \
         "powershell -Command \"New-Item -ItemType Directory -Path $MINE/x\""; do
  assert_green "400: own target, a file link, or not a command: $c" \
    --not-contains '"decision": "block"' -- run_h2 "" "$MINE" "$c"
done
assert_green "400: a link inside my own recorded scratch checkout passes" \
  --not-contains '"decision": "block"' -- run_h2 agent-A "$MY_SESSION/scratchpad/co-A" "cmd //c mklink /J $MY_SESSION/scratchpad/co-A/nm $MY_SESSION/scratchpad/co-A/real"
# The remove half: a tree holding a link that leads out of it. Only Windows deletes through
# a junction, so the hook walks the tree on Windows only; the walker is checked here on its
# own, with a POSIX symlink standing in for the junction.
H2_LT="$H2_SCR/linktree"
mkdir -p "$H2_LT/tree/sub" "$H2_LT/outside"
ln -s "$H2_LT/outside" "$H2_LT/tree/sub/out-link"
ln -s "$H2_LT/tree/sub" "$H2_LT/tree/in-link"
h2_walk() {
  CMDSCAN_LIB="$REPO_ROOT/.claude/hooks/lib" python3 -I -B -c '
import importlib.util, os, sys
s = importlib.util.spec_from_file_location("wl", os.path.join(os.environ["CMDSCAN_LIB"], "worktree_ledger.py"))
wl = importlib.util.module_from_spec(s); s.loader.exec_module(wl)
print(wl.foreign_links(sys.argv[1], is_link=lambda e: e.is_symlink(), cap=int(sys.argv[2])))' "$@"
}
assert_contract "400: the walker reports the link that leads out of the tree, not the one inside it" \
  --contains "out-link" --not-contains "in-link" -- h2_walk "$H2_LT/tree" 1000
assert_contract "400: past its bound the walker answers None (cannot tell), not an empty list" \
  --contains "None" -- h2_walk "$H2_LT/tree" 1
# CR-L-1 / SPEC-L-2 of #1660: the refusal itself, executed. The analyzer runs with os.name
# set to "nt" and an identity `cygpath` on PATH (native_path calls it on Windows); a POSIX
# symlink stands in for the junction, which _is_reparse counts as a link. The tree is my
# own `.claude/worktrees/agent-*` checkout, so only the junction walk can refuse it.
H2_JT="$H2_SCR/jt"
H2_JTREE="$H2_JT/repo/.claude/worktrees/agent-jt"
H2_JBIN="$H2_JT/bin"
mkdir -p "$H2_JTREE/sub" "$H2_JT/outside" "$H2_JBIN"
# shellcheck disable=SC2016 # the $1 belongs to the fake cygpath, not to this shell
printf '#!/bin/sh\n[ "$1" = -w ] && shift\nprintf "%%s\\n" "$1"\n' >"$H2_JBIN/cygpath"
chmod +x "$H2_JBIN/cygpath"
h2_win() {
  printf '%s' "$2" | env -u CLAUDE_PROJECT_DIR PATH="$H2_JBIN:$PATH" CWD="$1" AGENT_ID=agent-jt \
    CMDSCAN_LIB="$REPO_ROOT/.claude/hooks/lib" CROSS_AGENT_WORKTREE_OWNERS="$OWNERS_LEDGER" \
    python3 -I -B -c 'import os, runpy, sys; os.name = "nt"; runpy.run_path(sys.argv[1], run_name="__main__")' \
    "$REPO_ROOT/.claude/hooks/lib/cross_agent_blast_analyzer.py"
}
assert_green "400: control, simulated Windows: my own tree with no link out of it is not refused" \
  --not-contains 'WORKTREE-JUNCTION' -- h2_win "$H2_JTREE" "git worktree remove --force $H2_JTREE"
ln -s "$H2_JT/outside" "$H2_JTREE/sub/out-link"
assert_contract "400: simulated Windows: my own tree holding a junction out of it -> WORKTREE-JUNCTION" \
  --contains 'WORKTREE-JUNCTION' --contains 'out-link' -- h2_win "$H2_JTREE" "git worktree remove --force $H2_JTREE"
assert_green "400: control, the same tree on POSIX (os.name kept) is not walked" \
  --not-contains 'WORKTREE-JUNCTION' -- bash -c "printf '%s' 'git worktree remove --force $H2_JTREE' | \
    env -u CLAUDE_PROJECT_DIR CWD='$H2_JTREE' AGENT_ID=agent-jt CMDSCAN_LIB='$REPO_ROOT/.claude/hooks/lib' \
    python3 -I -B '$REPO_ROOT/.claude/hooks/lib/cross_agent_blast_analyzer.py'"

# 422: the native-Windows scratchpad is {tmpdir}/claude/<cwd-slug>/<session_id>/ — Git Bash
# spells it /tmp/claude/..., the harness C:\Users\..\AppData\Local\Temp\claude\..., which
# to_posix makes /c/Users/... . The ledger must recognise the root in each spelling.
W_GB="/tmp/claude/C--work-CheekyCheeseIT-CRM/$MY_SID"
W_NAT="C:\\Users\\u\\AppData\\Local\\Temp\\claude\\C--work-CheekyCheeseIT-CRM\\$MY_SID"
W_POS="/c/Users/u/AppData/Local/Temp/claude/C--work-CheekyCheeseIT-CRM/$MY_SID"
seed agent-W "$MY_SID" "$W_GB/scratchpad/co-W"
seed agent-W "$MY_SID" "$W_POS/scratchpad/co-W"
assert_green "422: Git Bash spelling /tmp/claude/<slug>/<sess>: the creator removes its tree" \
  --not-contains '"decision": "block"' -- run_h2 agent-W "$W_GB/scratchpad" "git worktree remove --force $W_GB/scratchpad/co-W"
assert_red "422: ...and a sibling is refused because the record is not its own -> BLOCK" \
  --contains 'WORKTREE-UNRECORDED' -- run_h2 agent-X "$W_GB/scratchpad" "git worktree remove --force $W_GB/scratchpad/co-W"
assert_green "422: native spelling C:\\...\\Temp\\claude\\...: the creator removes its tree" \
  --not-contains '"decision": "block"' -- run_h2 agent-W "$W_NAT\\scratchpad" "git worktree remove --force '$W_NAT\\scratchpad\\co-W'"
assert_green "422: ...also typed as /c/Users/..." \
  --not-contains '"decision": "block"' -- run_h2 agent-W "$W_NAT\\scratchpad" "git worktree remove --force $W_POS/scratchpad/co-W"
assert_red "422: ...and a sibling is refused because the record is not its own -> BLOCK" \
  --contains 'WORKTREE-UNRECORDED' -- run_h2 agent-X "$W_NAT\\scratchpad" "git worktree remove --force $W_POS/scratchpad/co-W"
h2_root() {
  CMDSCAN_LIB="$REPO_ROOT/.claude/hooks/lib" python3 -I -B -c '
import importlib.util, os, sys
s = importlib.util.spec_from_file_location("wl", os.path.join(os.environ["CMDSCAN_LIB"], "worktree_ledger.py"))
wl = importlib.util.module_from_spec(s); s.loader.exec_module(wl)
for p in sys.argv[1:]:
    print(wl.root_of(wl.to_posix(p)))' "$@"
}
assert_contract "422: the post hook's root_of reads both Windows spellings, and no loose /claude/ path" \
  --contains "('$W_GB', '$MY_SID')" --contains "('$W_POS', '$MY_SID')" --contains "None" \
  -- h2_root "$W_GB/scratchpad/co" "$W_NAT\\scratchpad\\co" "/home/u/claude/x/$MY_SID/co"

# A quote in the pattern of an expansion does not end the text around it.
for v in '"${v%'"'"'"'"'"'}"' '"${v//'"'"'"'"'"'/}"'; do
  assert_red "a kill behind v=$v" -- run_hook "$MINE" "v=$v && pkill -f apps/api/dist/main"
  assert_green "its text behind v=$v" -- run_hook "$MINE" "v=$v && echo \"never pkill -f apps/api/dist/main\""
done

guard_test_summary "test-pre-bash-cross-agent-blast.sh"
