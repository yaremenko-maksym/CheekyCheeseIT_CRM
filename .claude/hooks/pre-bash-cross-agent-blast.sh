#!/bin/bash
# ECC stable id: pre:bash:cross-agent-blast
#
# Purpose: stop ONE agent from reaching outside its own workspace and hitting
# ANOTHER agent — processes, worktree registration, or files. Three incidents
# in one week, all the same shape (agent could not see the other agent, so it
# could not reasonably judge that the target was free):
#
#   #547 (2026-08-17, backlog 72) — DevOps ran `pkill -f "apps/api/dist/main"`
#     twice and killed the dev-API of a Coder running in parallel.
#   #544 (2026-08-17, backlog 75) — Coder ran `git worktree remove --force` on
#     what it judged to be an abandoned worktree. It was the REVIEWER's, live,
#     waiting for the next round. The reviewer then ran in the shared checkout
#     and detached its HEAD.
#   #551 (2026-08-17, backlog 100) — code-reviewer ran a redness check inside
#     ANOTHER agent's live worktree, reverting a file there to see the test go
#     red. Timing luck only.
#   2026-09-02, twice in one session — the ORCHESTRATOR removed two live
#     reviewer checkouts with
#       for w in $(git worktree list | ...); do git worktree remove --force "$w"; done
#     This hook was already installed and said nothing. Two blindnesses stacked:
#     the target was a variable it cannot expand, and the loop body puts `do` in
#     command position so no predicate even looked. Both are fixed below; the
#     lesson that outlives the fix is in "WHAT SILENCE MEANS".
#
# Why a hook and not a rule: in all three the agent behaved reasonably given
# what it could see. It cannot see the other agents. No amount of "be careful"
# fixes a missing observation — see .claude/rules/common/agent-isolation.md.
#
# What the harness ALREADY does (verified by probe 2026-08-17, do NOT duplicate):
#   `git -C <path outside my worktree> ...`      → harness refuses
#   `cd <path outside my worktree> && git ...`   → harness refuses
# What the harness does NOT do (verified by the same probes — these are the
# holes this hook fills):
#   `cd <other worktree> && ls`                  → RUNS (containment is git-only)
#   `git worktree remove <other worktree>`       → RUNS (git runs in MY cwd)
#   `pkill -f <pattern>`                         → RUNS (processes aren't files)
#
# Contract:
#   - Reads tool-call JSON from stdin (PreToolUse).
#   - exit 0 silently → allow. exit 2 + JSON decision body → block.
#   - Fast-exits for every command that is not one of the three shapes below,
#     so the cost on the hot path is a handful of greps.
#
# FALSE-POSITIVE BUDGET (deliberate — see hook-gates.md "False
# positives"): every predicate below is decided on the FIRST TOKEN of a
# command segment, never on a substring of the whole line. `grep -rn "pkill" x`
# and `echo "rm -rf /other"` are therefore allowed. This is the opposite of
# pre-bash-safety.sh, which greps the raw line and consequently blocks a plain
# `echo "... DROP DATABASE crm_db ..."` — a live false positive reproduced on
# 2026-08-17 while building this hook, and exactly the reflex-to-bypass that
# backlog 63 warned about.
#
# ---------------------------------------------------------------------------
# SCOPE AND KNOWN GAPS — read this before trusting the hook, and before
# "hardening" it. Recorded here rather than in a PR comment on purpose: a
# limitation known only to the people in one review thread survives exactly
# until the first person who was not in that thread (this repo spent 2026-08-17
# fixing three guards that failed that way).
#
# HOW IT DECIDES: the command is split into segments on `;`, `&&`, `||`, `|`
# and newlines, and each predicate looks at the FIRST TOKEN of a segment —
# never at a substring of the raw line. Leading `VAR=value` assignments and
# command wrappers (`xargs`, `sudo`, `env`, `nice`, `nohup`, `command`,
# `stdbuf`, `timeout`, `rtk` — the token-economy output filter) plus leading shell keywords (`do`, `then`, `if`, ...) are
# unwrapped first, so the effective command is what gets judged.
#
# WHAT SILENCE MEANS — the distinction this hook got wrong until 2026-09-02.
# A predicate that RESOLVES something and then concludes must be able to say
# "I could not resolve it". A predicate that merely SEARCHES for a known marker
# claims nothing by not finding it. Which one each predicate is:
#
#   BROADCAST-KILL   decides on the command NAME. A name is always a literal,
#                    so `pkill -f "$PAT"` is caught exactly like `pkill -f lit`.
#                    Silence means "no kill-by-pattern in command position".
#   WORKTREE-PRUNE   decides on the SUBCOMMAND token; `prune` takes no path, so
#                    there is nothing to resolve. A non-literal subcommand
#                    (`git worktree $SUB`) is reported as WORKTREE-OPAQUE.
#   WORKTREE-REMOVE  RESOLVES each target and concludes own/foreign — the one
#                    predicate that can be wrong in the dangerous direction, and
#                    was: `"$w"` looks relative, got joined onto cwd, landed
#                    inside my own worktree, and was recorded as MINE. "Could
#                    not check" became "checked, clean". A third outcome now
#                    exists (WORKTREE-OPAQUE) and it refuses. "Own" means my
#                    worktree (from my cwd) or a scratch path RECORDED for me by
#                    post:bash:worktree-ledger after git really created it (ledger
#                    v2: my agent_id, or — for the main thread — my session_id). The
#                    session scratchpad is shared between siblings, so a scratch path
#                    by itself proves nothing — see WORKTREE-UNRECORDED.
#   WORKTREE-UNRECORDED
#                    the target is in a scratch root of mine and no ledger line
#                    grants it to me (agent_id, or session for the main thread).
#                    This hook records nothing; it only snapshots the worktree list
#                    for the post hook. Same silence rule as
#                    OPAQUE: not a claim that it is foreign, a statement that
#                    ownership was never recorded.
#   FOREIGN-WORKTREE searches the raw text for a `.claude/worktrees/<seg>`
#   SHARED-CHECKOUT  marker. Not finding one is not a safety claim — it is the
#                    same silence as for `ls`. Deliberately NOT extended to
#                    non-literals: see gap 1.
#   OWNER-SWEEP      a command that names scripts/devops/sweep-orphan-worktrees.sh as a
#                    word (a glob or a brace list that gives the name counts) is refused
#                    unless the program that gets the word only reads, moves or edits
#                    files (READERS in the analyzer; `bash -n`, `perl -e`). Every caller
#                    of this hook is an agent; the owner runs the sweep from a plain
#                    terminal. The code of `trap`, `eval`, `-c` and `ssh` is read too. A
#                    word the shell fills in (`$S`, `$1`, the `{}` of find or xargs) is
#                    refused as a program or script when the command names the sweep.
#                    What stays open is gap 6.
#   LEDGER-WRITE     a redirect, tee, mutator or `dd of=` naming the ownership
#                    ledger or the pending snapshots, also through split quotes,
#                    a backslash, or a glob/brace expanding to them (backlog 423).
#                    Interpreter writes, a variable-held path and the Write/Edit
#                    tools are stated gaps (lib/worktree_ledger.py).
#   SHARED-BRANCH-REF  `checkout -B` / `switch -C` / `branch -f` of a branch that
#                    `git worktree list` shows checked out in ANOTHER tree (104, 143).
#                    A non-literal branch, or a listing git would not give, is silent:
#                    not a claim the branch is free (git's own check still applies).
#   SHARED-CWD-CHECKOUT  checkout/switch/reset/restore by an agent aimed at a tree it
#                    shares: its dispatcher's directory when it has no tree of its own,
#                    the project checkout, another worktree (312). Silent for a
#                    non-literal `cd`/`-C`, a scratch checkout, the main thread, and
#                    delegate_task children (no agent_id).
#   FOREIGN-CWD      any command of an agent resumed in another agent's worktree while its
#                    own `agent-<id>` tree is on disk (171). Silent when that tree is gone,
#                    for an explicit `Agent(cwd=...)`, and after `cd <own tree> &&`, unless
#                    the command then goes back (`cd ../agent-<other>`, `cd -`, `cd "$D"`).
#   READONLY-WRITE   a reviewer, silent-failure-hunter, Explore or Plan (also as
#                    `<plugin>:<role>`) writing into a checkout it shares, by a redirect, a
#                    file command, git or `gh pr checkout` (400). A glob is judged by the
#                    folder before it. Silent for a target that starts with a variable, a
#                    program that writes files itself, `| xargs rm`, and delegate_task
#                    children (no agent_type).
#   JUNCTION-FOREIGN / WORKTREE-JUNCTION  `mklink /J|/D`, `New-Item -ItemType
#                    Junction|SymbolicLink` (also inside `cmd /c`, `powershell -c`)
#                    to a tree that is not mine; removing my own tree while a link in
#                    it points outside it (400). Windows only; a non-literal target,
#                    the PowerShell tool and `-EncodedCommand` are silent.
#
# CAUGHT (each verified by a case in tests/cross-agent-hooks-smoke.sh):
#   pkill / killall in command position, incl. behind a wrapper (`sudo pkill`)
#   git worktree remove <path that is not mine> / git worktree prune
#   rm|mv|cp|tee|truncate|dd|chmod|chown|ln|install|patch|touch|mkdir|rsync
#     and `sed -i` naming a path inside another agent worktree
#   git worktree remove <target that is not a literal> -> WORKTREE-OPAQUE, and
#     `git worktree $SUB` likewise: refusing to guess, not pretending to know
#   any of the above with a shell keyword in front (`; do pkill ...; done`)
#   the same behind a wrapper: `find <other> -type f | xargs rm`
#   `find <other> -delete` and `find <other> -exec rm {} \;`
#   `cd <other worktree> && <mutating command>`
#   a relative path that leads there: `rm ../agent-OTHER/f`, `git -C ../agent-OTHER reset`
#   `>`/`>>` redirect into another worktree or into the shared checkout
#   mutating git subcommands (checkout/restore/reset/clean/stash/...) aimed at
#     another worktree
#
# DELIBERATELY NOT CAUGHT — accepted gaps, not oversights:
#   1. Indirection through a variable in an ORDINARY mutator:
#      `D=<other worktree>; rm -rf "$D"`. Still open, now on purpose rather than
#      by omission. `git worktree remove` refuses an unresolvable target because
#      every invocation of it destroys a workspace — there is no benign majority
#      to protect, and the remedy is one command (`echo "$w"`, then pass the
#      literal). `rm "$x"` is the opposite on both counts: the overwhelming
#      majority is an agent's own tree or scratchpad, and there is no cheap
#      remedy to offer for a loop over two hundred files. Refusing it would buy
#      one class of miss at the price of the false positive this hook's own
#      budget below forbids. Pinned by a silence case in the smoke test, so
#      widening the rule is a deliberate act and not a drift.
#   2. Code this hook cannot see: a command held in a variable (`C=...; eval "$C"`),
#      a file (`./cleanup.sh`), a python/node one-liner that unlinks files. The
#      literal code of `eval`, `bash -c`, `trap` and `ssh` IS read.
#   3. A directory the text does not name: `cd "$D" && rm -rf x`. It can be any
#      directory, and most of the time it is the agent's own.
#   4. `xargs -I {} rm {}` when nothing on the line names a foreign tree: the
#      paths arrive on stdin. A spelled path (`xargs -I {} rm <other>/{}`) is judged.
#   5. Symlinks pointing out of the worktree; paths reached through `$TMPDIR`
#      or similar env indirection.
#   6. The owner's sweep under another name or started by another program: a copy, a
#      link or a `cat > x` and then a run of that file, BASH_ENV or ENV set to it, a
#      group that reads it and starts with another command (`cat x | (cd y; bash)`), a name
#      built from pieces (`$D-orphan-worktrees.sh`), a name only a command gives
#      (`for f in $(ls scripts/devops)`), code in another language (`python3 -c`,
#      `perl -e`, the `e` of sed, `system()` of awk), text piped to `at`, a reader told
#      to start a program on the file (`git grep -Obash`, `git -c diff.external=bash`,
#      `sort --compress-program=bash`, `vim '+!bash %'`), `fd` with a pattern or a folder
#      that finds it (`fd . scripts/devops -x bash`; `fd sweep-orphan-worktrees -x bash` is caught).
#   7. A broadcast kill whose program word is a glob or a brace list (`pk*ll`,
#      `p{kill,} -f x`), or in the code of a shell named by a glob
#      (`/bin/b?sh -c ...`): `pre:bash:safety` refuses such a command word. One
#      behind a wrapper cmdscan does not know (`gnice pkill ...`) passes.
#
# WHY THESE ARE LEFT OPEN: closing them means either evaluating the shell
# (impossible from a PreToolUse hook) or matching on the raw line, which is
# precisely what makes a gate fire on legitimate work — `pre:bash:safety` greps
# the raw line and therefore blocks a plain `echo` that merely quotes a live-DB
# drop phrase (reproduced three times on 2026-08-17, once on the command that
# was writing the PR description for this hook). This project's stated
# priority is explicit: a false positive costs trust in the whole hook layer,
# a miss costs one incident. Every gap above requires the agent to actively
# construct indirection; all seven real incidents used the direct forms, which
# are caught.
#
# BOUNDARY: the hooks stop an ACCIDENT, a command an agent would really write, not
# an agent that hides a command on purpose: that one can always write a script file
# and run it.
#
# THEREFORE: this hook is a backstop for the honest mistake, NOT a security
# boundary against a determined caller. The primary control is structural —
# every agent gets its own working directory (rules/common/agent-isolation.md),
# so there is no foreign tree in reach to begin with.
#
# IF YOU ADD A PREDICATE: add BOTH a blocking case and at least one legitimate
# command that must stay silent to tests/cross-agent-hooks-smoke.sh, and run it.
#
# LANGUAGE: the refusal strings here are Russian, which predates the 2026-10-05
# flip to English for all of .claude/** (rules/common/russian-language.md). New
# predicates are written in Russian too, deliberately: the strings are assembled
# into ONE message body with the shared epilogue below, and a single English line
# inside it reads as an oversight rather than as policy. Converting the file is a
# follow-up of its own — the wording is quoted by tests, so it needs a review pass
# rather than a sweep inside an unrelated PR.
# Amended 2026-12-15 (backlog closeout S2/H2): predicates added from then on are
# English, as the analyzer's newer reasons already were (LEDGER-WRITE, the junction
# and branch predicates). The Russian epilogue stays until the conversion follow-up.
# ---------------------------------------------------------------------------
#
# What stays possible on purpose:
#   - `kill <PID>` / `kill -TERM <PID>` — the prescribed replacement.
#   - `pgrep -f '<pattern>' | xargs kill -9` — the owner's documented sweep
#     (light-track.md "Zombie prevention"). It is deliberate and targeted by
#     the human, not a blind broadcast from inside a task.
#   - Removing YOUR OWN worktree, or a scratch checkout git created for you (literal
#     or variable path: the post hook records it either way) — by an EXPLICIT path.
#     A remove target the hook cannot expand is one it cannot attribute, so "it was
#     mine" has to be shown, not asserted. Cost: one `echo` before the remove. The
#     session main thread may also remove its own session's subagent checkouts.
#     Before 2026-10-17 no scratch checkout could be removed
#     at all; the first fix for that permitted ANY path in the scratchpad, which
#     is shared between siblings — see the ownership comment in lib/cross_agent_blast_analyzer.py.
#   - READING another worktree (cat/grep/ls/git log). Only mutation is gated;
#     see the rule file for why reading a live tree is still a bad idea.

set -u

INPUT=$(cat)

# One python run reads all five fields (it was one run per field, on every Bash call) and
# prints them as single-quoted shell assignments for the eval below. NULs and trailing
# newlines go, as `$(...)` drops them. A field that cannot be encoded gets rc 1 and stays
# empty; a payload that does not parse prints nothing, so CMD_RC keeps its 1. The rc comes
# first on its line: Windows python ends the line with CR, and `1<CR>` is no number to `[`.
CMD='' CMD_RC=1 CWD='' CWD_RC=1 AGENT_ID='' AGENT_ID_RC=1 SESSION_ID='' TOOL_USE_ID='' AGENT_TYPE=''
FIELDS=$(printf '%s' "$INPUT" | python3 -I -B -c "
import json, sys
# UTF-8 both ways, as in the analyzer: on Windows the locale code page cannot even
# decode some UTF-8 Cyrillic (the 0x98 of U+0418), and the command was refused unread.
sys.stdin.reconfigure(encoding='utf-8', errors=sys.stdin.errors)
sys.stdout.reconfigure(encoding='utf-8', errors=sys.stdout.errors)
d = json.load(sys.stdin)
q = chr(39)
# Ownership keys of the worktree ledger (lib/worktree_ledger.py) are the last two. Optional:
# an empty value only means nothing is snapshotted or granted by session, never a wider grant.
for var, path in (('CMD', 'tool_input.command'), ('CWD', 'cwd'), ('AGENT_ID', 'agent_id'),
                  ('SESSION_ID', 'session_id'), ('TOOL_USE_ID', 'tool_use_id'),
                  ('AGENT_TYPE', 'agent_type')):
    cur = d
    for key in path.split('.'):
        if not isinstance(cur, dict):
            cur = ''
            break
        cur = cur.get(key, '')
    val = cur.replace(chr(0), '').rstrip(chr(10)) if isinstance(cur, str) else ''
    try:
        val.encode('utf-8', sys.stdout.errors)
        rc = 0
    except UnicodeEncodeError:
        val, rc = '', 1
    print(var + '_RC=' + str(rc) + ' ' + var + '=' + q + val.replace(q, q + chr(92) + q + q) + q)
" 2>/dev/null) && eval "$FIELDS"
CWD=${CWD//\\//} # Windows payloads use backslashes

# A command that could not be read is not "no command" (#1297 SR-L-4): python3 did not
# run, or the payload did not parse, or the command cannot be printed (a lone surrogate).
if [ "$CMD_RC" -ne 0 ]; then
  echo "[pre:bash:cross-agent-blast] INTERNAL ERROR: the command could not be read (python3 did not run, or the payload did not parse). Refused. Fix it first: python3 must run on PATH and the hook library must load. Bash stays refused until then." >&2
  exit 2
fi
# Same for the two context fields (SO-M-1 of #1317): an unreadable cwd or agent_id left
# both empty, and the context gate below read that as "not an agent" and let it through.
if [ "$CWD_RC" -ne 0 ] || [ "$AGENT_ID_RC" -ne 0 ]; then
  echo "[pre:bash:cross-agent-blast] INTERNAL ERROR: the cwd or agent_id of the payload could not be read (rc=$CWD_RC/$AGENT_ID_RC), so whose workspace this is is unknown. Refused. Fix it first: python3 must run on PATH. Bash stays refused until then." >&2
  exit 2
fi
[ -z "$CMD" ] && exit 0

# ---------------------------------------------------------------------------
# Context gate. Only agents are gated; the owner's own session is untouched.
#
# Primary signal: cwd inside an agent worktree or a claude scratchpad.
# Secondary signal: agent_id present. The harness sets it for subagent tool
# calls and leaves it empty on the main thread (createBaseHookInput in the
# Claude Code source: "Hooks use agent_id presence to distinguish subagent
# calls from main-thread calls"). It is used only to WIDEN the gate — if this
# runtime does not send the field, the cwd signal alone still covers all three
# incidents above, every one of which happened inside a worktree.
# ---------------------------------------------------------------------------
CONTEXT='\.claude/worktrees/|\.t3/worktrees/|/tmp/claude-|/tmp/claude/|/private/tmp/claude-|AppData/Local/Temp/claude'
if ! echo "$CWD" | grep -qiE "$CONTEXT" && [ -z "$AGENT_ID" ]; then
  exit 0
fi

# Cheap pre-filter: if none of the three trigger words appear anywhere, leave.
# Case-insensitive: Windows and macOS accept any case for the same path.
# A T3 worktree lives outside its checkout, whose name can be anything, so it skips this filter.
# Quotes and backslashes are dropped first, as the other two fast paths do (`p''kill` runs
# pkill, SR-M-2 of #1294), and a `$`, backtick or backslash goes to the analyzer: the first
# two can build any word, a backslash-newline joins one (`p\<newline>kill`, SR-M-1).
# LC_ALL=C: under a UTF-8 locale macOS tr and grep fail on an invalid byte (#1297 SR-L-6).
# A glob or brace character goes to the analyzer too: `.c*-w*` names the ledger without
# the word `cross-agent-` (LEDGER-WRITE, backlog 423).
# The HEAD movers and link makers go to the analyzer too: SHARED-BRANCH-REF,
# SHARED-CWD-CHECKOUT and JUNCTION-FOREIGN (backlog 143, 312, 400). `/tmp/claude/` is
# the Git Bash spelling of a Windows scratchpad (backlog 422).
# FOREIGN-CWD judges every command of an agent in a tree named after another one, and
# READONLY-WRITE every command of a read-only role (backlog 171, 400).
TREE_ID=$(printf '%s' "$CWD" | sed -nE 's#^.*/\.claude/worktrees/agent-([A-Za-z0-9]{8,}).*$#\1#p')
case "$AGENT_ID" in "$TREE_ID"*) TREE_ID='' ;; esac
case "${AGENT_TYPE##*:}" in
  code-reviewer | security-reviewer | copy-reviewer | spec-reviewer | silent-failure-hunter | Explore | Plan) READ_ONLY=1 ;;
  *) READ_ONLY='' ;;
esac
[ -n "$AGENT_ID" ] && [ -n "$TREE_ID$READ_ONLY" ] ||
  echo "$CWD" | grep -qiE '\.t3/worktrees/' ||
  printf '%s' "$CMD" | LC_ALL=C tr -d "'\"\\\\" |
  LC_ALL=C grep -qiE 'pkill|killall|taskkill|kill[[:space:]]|worktree|cross-agent-|\.t3/|\.claude/worktrees/|CheekyCheeseIT_CRM|checkout|switch|reset|restore|branch|mklink|junction|symboliclink|\.\.' ||
  printf '%s' "$CMD" | LC_ALL=C grep -q '[$`\*?{[]' || exit 0

SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# The analyzer is a file (lib/cross_agent_blast_analyzer.py), not a `python3 -c`
# argument: Windows caps a whole command line at 32767 characters, and a -c body
# past that fails to launch (E2BIG, rc 126), which the branch below turns into a
# refusal of EVERY command. scripts/devops/check-hook-inline-python-size.py keeps
# every inline -c body of the hooks under that limit.
REASONS=$(printf '%s' "$CMD" | CWD="$CWD" MSYS2_ENV_CONV_EXCL=CWD AGENT_ID="$AGENT_ID" \
  SESSION_ID="$SESSION_ID" TOOL_USE_ID="$TOOL_USE_ID" AGENT_TYPE="$AGENT_TYPE" \
  PYTHONDONTWRITEBYTECODE=1 CMDSCAN_LIB="$SELF_DIR/lib" \
  python3 -I -B "$SELF_DIR/lib/cross_agent_blast_analyzer.py" 2>/dev/null)
RC=$?

if [ "$RC" -ne 0 ]; then
  echo "[pre:bash:cross-agent-blast] INTERNAL ERROR: the analyzer did not run to its end (rc=$RC; 142 is its 45 s limit: split the command), so this command was not read. Refused. Fix it first: python3 must run on PATH and the hook library must load. Bash stays refused until then." >&2
  exit 2
fi

[ -z "$REASONS" ] && exit 0

# NOTE: this heredoc-less `python3 -c "..."` is DOUBLE-quoted, so the shell
# still expands `$` and BACKTICKS inside it. A backtick here is command
# substitution, not markdown: until 2026-09-02 the line naming the forbidden
# commands contained bare `pkill -f` / `killall`, and the shell RAN both on
# every single refusal — harmless only because each demands an argument and
# refuses without one. Their empty stdout replaced the words, so the message
# lost exactly the two names it exists to say. Escape every backtick (\`) and
# every literal `$` here. Pinned by the message case in
# scripts/devops/tests/test-pre-bash-cross-agent-blast.sh.
python3 -I -B -c "
import json, sys

raw = [r for r in sys.argv[1].splitlines() if r.strip()]
lines = []
for r in raw:
    code, _, text = r.partition('|')
    lines.append(f'  [{code}] {text}')
body = '\n'.join(lines)

msg = f'''🚫 CROSS-AGENT BLAST: the command reaches outside your workspace and may hit another agent.

{body}

You do NOT SEE other agents — neither their processes nor whether their worktree is alive.
So \"this process/directory looks abandoned\" is not an observation
you can act on. Three incidents on 2026-08-17 (#547, #544, #551)
looked exactly like that from the inside.

How to do the same thing safely:
  • processes — find YOUR OWN PIDs and kill them one by one:
        lsof -ti tcp:<your port>            # a port that YOU opened
        kill <PID>        (or kill -TERM <PID>)
    \`pkill -f\` / \`killall\` cannot tell your processes from others'.
  • worktree  — remove only YOUR OWN and ONLY by an explicit path. I cannot
    expand a path held in a variable, so I cannot say whose it is:
        echo \\\"\$w\\\"                       # what is really in there
        git worktree remove --force /expanded/path
    A foreign one is stale? Do not touch it: tell the session main thread — it can
    remove its subagents' checkouts, you cannot remove others'. The owner removes the rest:
    scripts/devops/sweep-orphan-worktrees.sh (docs/runbooks/human-only.md).
  • foreign tree — do not mutate it at all. Need a redness check? Make
    YOUR OWN checkout of the commit you need (path from YOUR identifier),
    with the path mktemp printed pasted as a literal:
        mkdir -p /abs/scratchpad/<your agent dir>
        mktemp -d /abs/scratchpad/<your agent dir>/checkout.XXXXXX
        git worktree add --detach /abs/scratchpad/<your agent dir>/checkout.<suffix> <sha>
    and mutate there. See .claude/skills/code-review-discipline/SKILL.md §6.
  • shared checkout — make every edit only inside your own worktree, with relative
    paths. An absolute path into the shared checkout = MAIN contamination.

Rule: .claude/rules/common/agent-isolation.md'''
print(json.dumps({'decision': 'block', 'reason': msg}))
" "$REASONS" 2>/dev/null

echo "[pre:bash:cross-agent-blast] BLOCK: cross-agent reach from agent workspace" >&2
exit 2
