#!/usr/bin/env bash
# test-post-bash-worktree-ledger.sh — proves the worktree-ownership ledger v2 end to end:
# pre:bash:cross-agent-blast snapshots, the command REALLY runs (a real git repo, real
# `git worktree add`), post:bash:worktree-ledger records, and the pre hook then judges
# the removal. Backlog 227, 228, 234, 300, 322, 423.
#
# Why real git: the property under test is "recorded only when git created the tree".
# A forged payload cannot show that; only a failing and a succeeding add can.
#
# Layout (shapes the hooks recognise, all owned by this test, removed on exit):
#   $SLUG/$SID               the session root (ledger + pending snapshots live here)
#   $SLUG/$SID/scratchpad    where checkouts are made
#   $REPOBASE/.t3/worktrees/proj/t3-main   the repo; a T3-worktree-shaped cwd, so the
#                            main thread (no agent_id) is gated as it is in production
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

PRE="$REPO_ROOT/.claude/hooks/pre-bash-cross-agent-blast.sh"
POST="$REPO_ROOT/.claude/hooks/post-bash-worktree-ledger.sh"

echo "== test-post-bash-worktree-ledger.sh =="
echo

for f in "$PRE" "$POST"; do
  if ! bash -n "$f" 2>/dev/null; then
    echo "FATAL: syntax error in $f"
    exit 1
  fi
done

SLUG="/tmp/claude-h1-$$/proj"
CLEAN="${SLUG%/proj}"
link_dir() { ln -s "$1" "$2"; }
case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*)
    # The harness's own layout there, spelled as git output is compared: /c/Users/.../Temp.
    # cygpath -u would answer /tmp, so the drive is rewritten by hand.
    WINTMP="$(cygpath -m /tmp)"
    SLUG="/$(printf '%s' "${WINTMP%%:*}" | tr 'A-Z' 'a-z')${WINTMP#*:}/claude/h1-$$"
    CLEAN="$SLUG" # its parent is the live directory of every real session
    # `ln -s` copies in Git Bash; a junction is the link a user without rights can make
    link_dir() { MSYS2_ARG_CONV_EXCL='*' cmd /c mklink /J "$(cygpath -w "$2")" "$(cygpath -w "$1")" >/dev/null; }
    ;;
esac
SID="11111111-h1-$$-aaaa"
OTHER_SID="22222222-h1-$$-bbbb"
ROOT="$SLUG/$SID"
SCR="$ROOT/scratchpad"
REPOBASE="$(mktemp -d "${TMPDIR:-/tmp}/h1repo.XXXXXX")"
REPO="$REPOBASE/.t3/worktrees/proj/t3-main"
LEDGER="$ROOT/.cross-agent-worktree-owners"
trap 'rm -rf "$CLEAN" "$REPOBASE"' EXIT
mkdir -p "$SCR/sibling-live" "$SLUG/$OTHER_SID" "$REPO"
echo keep >"$SCR/sibling-live/file"
git -C "$REPO" init -q
git -C "$REPO" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
# The ledger must be the one in the session root, never an inherited override.
unset CROSS_AGENT_WORKTREE_OWNERS

# Fixture asserted, not assumed: without a repo every add fails, nothing is recorded,
# and the suite would INVERT (every allow red, every block green for the wrong reason).
if ! git -C "$REPO" rev-parse --verify -q HEAD >/dev/null || [ ! -d "$SCR/sibling-live" ]; then
  echo "FATAL: fixture repo or scratch directory was not created"
  exit 1
fi

N=0
# payload <event> <agent_id> <session_id> <cwd> <tool_use_id> <command>
payload() {
  # no MSYS conversion: the paths must reach python as typed
  MSYS2_ARG_CONV_EXCL='*' python3 -I -B -c '
import json, sys
ev, aid, sid, cwd, tid, cmd = sys.argv[1:7]
d = {"hook_event_name": ev, "tool_name": "Bash", "cwd": cwd, "session_id": sid,
     "tool_use_id": tid, "tool_input": {"command": cmd}}
if aid:
    d["agent_id"] = aid
print(json.dumps(d))' "$@"
}

# step <agent_id> <session_id> <cwd> <command> [<sibling command run between the two hooks>]
# The whole tool call: pre hook (a refusal stops it, as the harness would), the command
# itself, the optional concurrent sibling action, then the post hook on the event the
# harness picks from the exit code (PostToolUse / PostToolUseFailure). POST_SED rewrites
# the raw JSON the post hook gets.
step() {
  local agent="$1" sid="$2" cwd="$3" cmd="$4" sibling="${5:-}" tid rc ev
  N=$((N + 1))
  tid="toolu_h1_$$_$N"
  if ! payload PreToolUse "$agent" "$sid" "$cwd" "$tid" "$cmd" | bash "$PRE" >/dev/null 2>&1; then
    echo "pre hook refused: $cmd" >&2
    return 2
  fi
  (cd "$cwd" && bash -c "$cmd") >/dev/null 2>&1
  rc=$?
  [ -n "$sibling" ] && (cd "$REPO" && bash -c "$sibling") >/dev/null 2>&1
  ev=PostToolUse
  [ "$rc" -ne 0 ] && ev=PostToolUseFailure
  payload "$ev" "$agent" "$sid" "$cwd" "$tid" "$cmd" | sed "${POST_SED:-}" | bash "$POST"
}

# judge <agent_id> <session_id> <cwd> <command> — the pre hook's verdict only
judge() {
  local tid="toolu_h1_judge_$$"
  payload PreToolUse "$1" "$2" "$3" "$tid" "$4" | bash "$PRE"
}

line_in_ledger() { [ -f "$LEDGER" ] && grep -qxF -e "$1" "$LEDGER"; }
path_in_ledger() { [ -f "$LEDGER" ] && grep -qF -e "$1" "$LEDGER"; }
T=$'\t'

# ── 227: recorded only when git created the tree ──────────────────────────────
step agent-A "$SID" "$REPO" "git worktree add --detach $SCR/co-bad deadbeefdeadbeefdeadbeefdeadbeefdeadbeef"
assert_red "227: a failed add (bad commit-ish) leaves NO ledger line" -- path_in_ledger "$SCR/co-bad"

step agent-A "$SID" "$REPO" "git worktree add --detach $SCR/sibling-live HEAD"
assert_red "an add onto an existing, non-empty directory fails in git and records nothing" \
  -- path_in_ledger "$SCR/sibling-live"

step agent-A "$SID" "$REPO" "git worktree add --detach $SCR/co-lit HEAD"
assert_green "a literal add that succeeded is recorded (v2 line: agent, session, path)" \
  -- line_in_ledger "agent-A${T}${SID}${T}$SCR/co-lit"

# ── 234: an add through a variable ────────────────────────────────────────────
step agent-A "$SID" "$REPO" "S=$SCR; git worktree add --detach \"\$S/co-var\" HEAD"
assert_green "234: a variable-path add is recorded for its creator" \
  -- line_in_ledger "agent-A${T}${SID}${T}$SCR/co-var"

# ── 300: `cd X && <add>` from a scratchpad cwd ────────────────────────────────
step agent-A "$SID" "$SCR" "cd $REPO && git worktree add --detach $SCR/co-cd HEAD"
assert_green "300: an add behind \`cd <repo> &&\` is recorded" \
  -- line_in_ledger "agent-A${T}${SID}${T}$SCR/co-cd"

# a failing chain still created the tree: the harness reports PostToolUseFailure
step agent-A "$SID" "$REPO" "git worktree add --detach $SCR/co-fail-chain HEAD && false"
assert_green "a tree created by a command that then fails overall is recorded (PostToolUseFailure)" \
  -- line_in_ledger "agent-A${T}${SID}${T}$SCR/co-fail-chain"

# ── the snapshot is consumed, and a post with no snapshot records nothing ─────
assert_red "the pending snapshot is deleted after the post hook read it" \
  -- bash -c "ls -A '$ROOT/.cross-agent-pending' 2>/dev/null | grep -q ."
git -C "$REPO" worktree add -q --detach "$SCR/co-nopre" HEAD >/dev/null 2>&1
payload PostToolUse agent-A "$SID" "$REPO" "toolu_h1_nopre_$$" "git worktree add --detach $SCR/co-nopre HEAD" | bash "$POST"
assert_red "a post hook without a pre snapshot records nothing" -- path_in_ledger "$SCR/co-nopre"

# ── race and cap: a sibling tree appearing inside my window ───────────────────
step agent-A "$SID" "$REPO" "git worktree add --detach $SCR/co-mine-fails deadbeefdeadbeefdeadbeefdeadbeefdeadbeef" \
  "git worktree add --detach $SCR/co-sib-race HEAD"
assert_red "my LITERAL add fails while a sibling's tree appears: the sibling's tree is not recorded" \
  -- path_in_ledger "$SCR/co-sib-race"
step agent-A "$SID" "$REPO" "S=$SCR; git worktree add --detach \"\$S/co-v1\" HEAD" \
  "git worktree add --detach $SCR/co-sib-cap HEAD"
assert_red "two new trees for ONE unnamed add: neither is recorded (the cap)" \
  -- bash -c "grep -qF '$SCR/co-v1' '$LEDGER' || grep -qF '$SCR/co-sib-cap' '$LEDGER'"

# ── claim by prediction: I NAME the path a hooked sibling is about to create ──
# A long command of agent-A waits for agent-B's predictable path, then names it in an
# add that fails ("already exists"). New, named, ctime inside A's window: all true.
# pre_of / post_of drive one hook of one tool call, so the two calls can interleave.
pre_of() { payload PreToolUse "$1" "$SID" "$REPO" "$2" "$3" | bash "$PRE" >/dev/null 2>&1; }
post_of() { payload "$4" "$1" "$SID" "$REPO" "$2" "$3" | bash "$POST"; }
CLAIM_A="git worktree add --detach $SCR/co-pred HEAD"
pre_of agent-A toolu_h1_predA_$$ "$CLAIM_A"
pre_of agent-B toolu_h1_predB_$$ "$CLAIM_A"
git -C "$REPO" worktree add -q --detach "$SCR/co-pred" HEAD >/dev/null 2>&1 # B's git ran
[ -d "$SCR/co-pred" ] || echo "FIXTURE: co-pred was not created" >&2
git -C "$REPO" worktree add -q --detach "$SCR/co-pred" HEAD >/dev/null 2>&1 # A's git fails
post_of agent-A toolu_h1_predA_$$ "$CLAIM_A" PostToolUseFailure
assert_red "a sibling's tree made while its own snapshot is open is NOT recorded for me (v)" \
  -- line_in_ledger "agent-A${T}${SID}${T}$SCR/co-pred"
assert_green "...it is marked CONTESTED instead (the overlap is ambiguous both ways)" \
  -- line_in_ledger "!${T}-${T}$SCR/co-pred"
post_of agent-B toolu_h1_predB_$$ "$CLAIM_A" PostToolUse
assert_red "the real creator's later post does not claim a contested tree either" \
  -- line_in_ledger "agent-B${T}${SID}${T}$SCR/co-pred"
assert_red "a contested tree is removable by nobody: not the creator" --contains 'WORKTREE-UNRECORDED' \
  -- judge agent-B "$SID" "$REPO" "git worktree remove --force $SCR/co-pred"
assert_red "a contested tree is removable by nobody: not the session main thread" --contains 'WORKTREE-UNRECORDED' \
  -- judge "" "$SID" "$REPO" "git worktree remove --force $SCR/co-pred"

CLAIM_A2="git worktree add --detach $SCR/co-pred2 HEAD"
pre_of agent-A toolu_h1_pred2A_$$ "$CLAIM_A2"
step agent-B "$SID" "$REPO" "$CLAIM_A2" # B's whole call runs inside A's window
git -C "$REPO" worktree add -q --detach "$SCR/co-pred2" HEAD >/dev/null 2>&1
post_of agent-A toolu_h1_pred2A_$$ "$CLAIM_A2" PostToolUseFailure
assert_green "the sibling's call, overlapping my open snapshot, marked co-pred2 CONTESTED" \
  -- line_in_ledger "!${T}-${T}$SCR/co-pred2"
assert_red "my post, running second, does not claim it (vi)" \
  -- line_in_ledger "agent-A${T}${SID}${T}$SCR/co-pred2"
assert_red "...so I still cannot remove it" --contains 'WORKTREE-UNRECORDED' \
  -- judge agent-A "$SID" "$REPO" "git worktree remove --force $SCR/co-pred2"

# (vi) alone: a line another owner wrote earlier stops my claim of the same path.
printf 'agent-B\t%s\t%s\n' "$SID" "$SCR/co-held" >>"$LEDGER"
step agent-A "$SID" "$REPO" "git worktree add --detach $SCR/co-held HEAD"
assert_red "a path another owner already holds is never recorded for me as well (vi)" \
  -- line_in_ledger "agent-A${T}${SID}${T}$SCR/co-held"

# ── recording rule details (moved here from the pre hook's smoke cases) ───────
step agent-A "$SID" "$REPO" "git worktree add -b h1-branch-$$ $SCR/co-branch HEAD"
assert_green "L-2: an add with -b records the PATH argument" \
  -- line_in_ledger "agent-A${T}${SID}${T}$SCR/co-branch"
assert_red "L-2: ...and not the branch name" -- path_in_ledger "h1-branch-$$"

# ── removal: who may remove what ──────────────────────────────────────────────
assert_green "the creator removes its own literal-path checkout" \
  --not-contains '"decision": "block"' \
  -- judge agent-A "$SID" "$REPO" "git worktree remove --force $SCR/co-lit"
assert_green "234: the creator removes its own variable-created checkout (literal remove)" \
  --not-contains '"decision": "block"' \
  -- judge agent-A "$SID" "$SCR" "git worktree remove --force $SCR/co-var"
assert_red "234: the remove itself still needs a literal path (WORKTREE-OPAQUE unchanged)" \
  --contains 'WORKTREE-OPAQUE' \
  -- judge agent-A "$SID" "$SCR" 'git worktree remove --force "$S/co-var"'
assert_red "a SIBLING subagent (other agent_id, same session) is refused" \
  --contains 'WORKTREE-UNRECORDED' \
  -- judge agent-B "$SID" "$SCR" "git worktree remove --force $SCR/co-lit"
assert_green "228/322: the main thread of the SAME session removes its child's stranded tree" \
  --not-contains '"decision": "block"' \
  -- judge "" "$SID" "$REPO" "git worktree remove --force $SCR/co-cd"
assert_red "the main thread of ANOTHER session is refused" \
  --contains 'WORKTREE-REMOVE' \
  -- judge "" "$OTHER_SID" "$REPO" "git worktree remove --force $SCR/co-cd"
assert_red "the main thread with no session_id is refused (no session, no grant)" \
  --contains 'WORKTREE-UNRECORDED' \
  -- judge "" "" "$SCR" "git worktree remove --force $SCR/co-cd"
assert_red "the main thread of the same session cannot remove an UNRECORDED tree" \
  --contains 'WORKTREE-UNRECORDED' \
  -- judge "" "$SID" "$REPO" "git worktree remove --force $SCR/sibling-live"

# ── what a recorded checkout must not open up ─────────────────────────────────
echo work >"$SCR/co-var/unsaved"
assert_red "a sibling's DIRTY checkout is refused, with --force" --contains 'WORKTREE-UNRECORDED' \
  -- judge agent-B "$SID" "$REPO" "git worktree remove --force $SCR/co-var"
assert_red "...and without --force" --contains 'WORKTREE-UNRECORDED' \
  -- judge agent-B "$SID" "$REPO" "git worktree remove $SCR/co-var"
step agent-A "$SID" "$REPO" "git worktree remove $SCR/co-var"
assert_green "my own dirty checkout survives a remove without --force (git refuses it)" \
  -- test -f "$SCR/co-var/unsaved"
OUTSIDE="$REPOBASE/outside"
step agent-A "$SID" "$REPO" "git worktree add --detach $OUTSIDE HEAD"
assert_green "fixture: my tree outside the scratch area exists" -- test -e "$OUTSIDE/.git"
assert_red "a tree I made OUTSIDE the scratch area is not recorded" -- path_in_ledger "$OUTSIDE"
assert_red "...and its removal is refused" --contains 'WORKTREE-REMOVE' \
  -- judge agent-A "$SID" "$REPO" "git worktree remove --force $OUTSIDE"
OTHER_WT="$REPOBASE/.claude/worktrees/agent-OTHER"
git -C "$REPO" worktree add -q --detach "$OTHER_WT" HEAD
printf 'agent-A\t%s\t%s\n' "$SID" "$OUTSIDE" "$SID" "$OTHER_WT" >>"$LEDGER"
assert_red "a ledger line naming a path outside the scratch area grants nothing" \
  --contains 'WORKTREE-REMOVE' \
  -- judge agent-A "$SID" "$REPO" "git worktree remove --force $OUTSIDE"
assert_red "another agent's worktree is refused, a ledger line for it or not" \
  --contains 'WORKTREE-REMOVE' \
  -- judge agent-A "$SID" "$REPO" "git worktree remove --force $OTHER_WT"

# ── 228: the main thread's own checkout ───────────────────────────────────────
step "" "$SID" "$REPO" "git worktree add --detach $SCR/co-main HEAD"
assert_green "228: the main thread's own add is recorded as '-' in its session" \
  -- line_in_ledger "-${T}${SID}${T}$SCR/co-main"
assert_green "228: the main thread removes its own checkout in the same session" \
  --not-contains '"decision": "block"' \
  -- judge "" "$SID" "$REPO" "git worktree remove --force $SCR/co-main"
assert_red "a subagent of the same session gains nothing from the main thread's line" \
  --contains 'WORKTREE-UNRECORDED' \
  -- judge agent-A "$SID" "$SCR" "git worktree remove --force $SCR/co-main"

# ── old 2-field lines and 423 shapes, written straight into the ledger ────────
printf 'agent-Old\t%s\n' "$SCR/co-old" >>"$LEDGER"
printf 'agent-Z\t%s\t%s\n' "$SID" "$SCR" >>"$LEDGER"
printf 'agent-Z\t%s\t%s\n' "$SID" "$SCR/deep" >>"$LEDGER"
assert_green "an old 2-field line is still honoured for its agent" \
  --not-contains '"decision": "block"' \
  -- judge agent-Old "$SID" "$SCR" "git worktree remove --force $SCR/co-old"
assert_red "...but grants nothing to the main thread, even of the same session" \
  --contains 'WORKTREE-UNRECORDED' \
  -- judge "" "$SID" "$REPO" "git worktree remove --force $SCR/co-old"
assert_red "423: a line naming <session>/scratchpad does not cover a sibling below it" \
  --contains 'WORKTREE-UNRECORDED' \
  -- judge agent-Z "$SID" "$REPO" "git worktree remove --force $SCR/sibling-live"
assert_red "423: a line naming an ancestor of my cwd is ignored" \
  --contains 'WORKTREE-UNRECORDED' \
  -- judge agent-Z "$SID" "$SCR/deep/mine" "git worktree remove --force $SCR/deep/sibling"

# ── an orphaned snapshot contests only what its command could have made (CR-M-1, #1658) ──
# A pre hook ran and the post hook never did (another hook refused the call, a denied
# prompt, a dead call): the snapshot stays open for PENDING_MAX_AGE.
rm -rf "$ROOT/.cross-agent-pending" # start with no open snapshot, so only the orphans below count
pre_of agent-A toolu_h1_orph_$$ "git worktree add --detach $SCR/co-orph HEAD" # no post follows
step agent-A "$SID" "$REPO" "git worktree add --detach $SCR/co-later HEAD"
assert_green "CR-M-1: a pre-only snapshot does not contest a later add of a different literal path" \
  -- line_in_ledger "agent-A${T}${SID}${T}$SCR/co-later"
assert_red "...no CONTESTED line is written for it" -- line_in_ledger "!${T}-${T}$SCR/co-later"
assert_green "...so its creator may remove it" --not-contains '"decision": "block"' \
  -- judge agent-A "$SID" "$REPO" "git worktree remove --force $SCR/co-later"
pre_of agent-B toolu_h1_orphv_$$ "S=$SCR; git worktree add --detach \"\$S/co-anon\" HEAD" # no post
step agent-A "$SID" "$REPO" "git worktree add --detach $SCR/co-later2 HEAD"
assert_green "control: an open snapshot with an add of no literal target still contests it" \
  -- line_in_ledger "!${T}-${T}$SCR/co-later2"
rm -f "$ROOT/.cross-agent-pending/toolu_h1_orphv_$$"
pre_of agent-B toolu_h1_orphn_$$ "git worktree add --detach $SCR/sub/CO-LATER3 HEAD" # no post
step agent-A "$SID" "$REPO" "git worktree add --detach $SCR/co-later3 HEAD"
assert_green "control: an open snapshot naming the same last component (any case) still contests it" \
  -- line_in_ledger "!${T}-${T}$SCR/co-later3"

# ── git resolves the path its own way: realpath and suffix ────────────────────
rm -rf "$ROOT/.cross-agent-pending" # the race cases above leave a sibling's snapshot open on purpose
step agent-A "$SID" "$REPO" "git worktree add --detach $SCR/sym-A HEAD"
step agent-B "$SID" "$REPO" "git worktree add --detach $SCR/sym-B HEAD"
step agent-B "$SID" "$REPO" "git worktree add --detach $SCR/sym-C HEAD"
if ! line_in_ledger "agent-A${T}${SID}${T}$SCR/sym-A" || ! line_in_ledger "agent-B${T}${SID}${T}$SCR/sym-C"; then
  echo "FATAL: fixture trees sym-A / sym-C were not recorded"
  grep -F sym- "$LEDGER"
  exit 1
fi
assert_green "control: B may remove its own recorded sym-B while it is a real tree" \
  --not-contains '"decision": "block"' \
  -- judge agent-B "$SID" "$REPO" "git worktree remove --force $SCR/sym-B"
git -C "$REPO" worktree remove --force "$SCR/sym-B"
link_dir "$SCR/sym-A" "$SCR/sym-B"
assert_red "my recorded path replaced by a LINK to a sibling's tree is refused (realpath)" \
  --contains 'WORKTREE-UNRECORDED' \
  -- judge agent-B "$SID" "$REPO" "git worktree remove --force $SCR/sym-B"
link_dir "$SCR/sym-A" "$SCR/sym-C/link"
assert_red "a link BELOW my recorded tree pointing at a sibling's tree is refused" \
  --contains 'WORKTREE-UNRECORDED' \
  -- judge agent-B "$SID" "$REPO" "git worktree remove --force $SCR/sym-C/link"
# The link as a MIDDLE component. cygpath resolves it when the last one is not on disk.
step agent-A "$SID" "$REPO" "git worktree add --detach $SCR/sym-gone HEAD"
rm -rf "$SCR/sym-gone"
link_dir "$SCR" "$SCR/sym-C/up"
assert_red "a sibling's tree reached THROUGH a link below my tree is refused" \
  --contains 'WORKTREE-UNRECORDED' \
  -- judge agent-B "$SID" "$REPO" "git worktree remove --force $SCR/sym-C/up/sym-A"
assert_red "...also when that tree's directory is gone" \
  --contains 'WORKTREE-UNRECORDED' \
  -- judge agent-B "$SID" "$REPO" "git worktree remove --force $SCR/sym-C/up/sym-gone"
assert_red "an ln in the same command as the remove is refused (link made after my check)" \
  --contains 'WORKTREE-OPAQUE' \
  -- judge agent-B "$SID" "$REPO" "ln -s $SCR/sym-A /tmp/h1-x-$$; git worktree remove --force $SCR/sym-C"
assert_red "a relative path git would SUFFIX-match to a sibling's tree is refused" \
  --contains 'WORKTREE-UNRECORDED' \
  -- judge agent-B "$SID" "$SCR" "git -C $SCR/sym-C worktree remove --force sym-A"
assert_red "...also when the case differs (git folds case under core.ignorecase)" \
  --contains 'WORKTREE-UNRECORDED' \
  -- judge agent-B "$SID" "$SCR" "git -C $SCR/sym-C worktree remove --force SYM-A"
assert_red "a mv in the same command as the remove is refused (a pre-made link moved into place)" \
  --contains 'WORKTREE-OPAQUE' \
  -- judge agent-B "$SID" "$REPO" "mv /tmp/h1-link-$$ /tmp/h1-y-$$; git worktree remove --force $SCR/sym-C"
# CR-L-2 of #1658: every other member of the stager set, so a typo in one cannot pass
for stager in "cp -P" "rsync -l" "install" "ditto"; do
  assert_red "a ${stager%% *} in the same command as the remove is refused (it can put a link in place)" \
    --contains 'WORKTREE-OPAQUE' \
    -- judge agent-B "$SID" "$REPO" "$stager /tmp/h1-link-$$ /tmp/h1-y-$$; git worktree remove --force $SCR/sym-C"
done
assert_red "a stager after the remove on the same line is refused too" --contains 'WORKTREE-OPAQUE' \
  -- judge agent-B "$SID" "$REPO" "git worktree remove --force $SCR/sym-C && /bin/cp -P /tmp/h1-link-$$ /tmp/h1-y-$$"
assert_green "control: a relative path with no sibling twin, inside my own tree, is allowed" \
  --not-contains '"decision": "block"' \
  -- judge agent-B "$SID" "$SCR" "git -C $SCR/sym-C worktree remove --force no-such-twin"

# ── a repo of my own whose metadata lists a sibling's unrecorded tree ─────────
FAKE="$REPOBASE/fake"
mkdir -p "$FAKE"
git -C "$FAKE" init -q
git -C "$FAKE" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
git -C "$REPO" worktree add -q --detach "$SCR/orphan-A" HEAD # made outside any hook: unrecorded
FORGE="V=$SCR/sibling-live; git -C $FAKE worktree add --detach \"\$V\" HEAD;"
FORGE="$FORGE mkdir -p $FAKE/.git/worktrees/evil; echo $SCR/orphan-A/.git >$FAKE/.git/worktrees/evil/gitdir;"
FORGE="$FORGE git -C $FAKE rev-parse HEAD >$FAKE/.git/worktrees/evil/HEAD; touch $SCR/orphan-A/.git"
step agent-B "$SID" "$REPO" "$FORGE"
if ! git -C "$FAKE" worktree list --porcelain | grep -qF "orphan-A"; then
  echo "FATAL: the forged worktree entry is not listed; the case below would pass vacuously"
  exit 1
fi
assert_red "a tree my own repo's forged metadata lists, but whose .git points elsewhere, is not recorded" \
  -- path_in_ledger "$SCR/orphan-A"

# ── the prefilter: a letter written as a JSON \u00xx still reaches python ──
POST_SED='s/worktree add/work\\u0074ree add/' step agent-A "$SID" "$REPO" "git worktree add --detach $SCR/co-esc HEAD"
assert_green "an add spelled with a JSON escape is recorded" \
  -- line_in_ledger "agent-A${T}${SID}${T}$SCR/co-esc"

guard_test_summary "test-post-bash-worktree-ledger.sh"
