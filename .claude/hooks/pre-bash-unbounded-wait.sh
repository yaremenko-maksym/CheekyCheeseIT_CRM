#!/bin/bash
# ECC stable id: pre:bash:unbounded-wait
#
# Purpose: refuse a shell wait that has no way to end. Three incidents, one
# family, each noticed by the OWNER in the background-tasks panel rather than by
# the agent that started it (the agent was long dead by then):
#
#   2026-09-21 — `cat` with no file argument inside a compound command waited on
#     stdin for 25 hours.
#   2026-09-24 — `until [ -f X ] && grep -qE "<expected Stryker line>" X; do
#     sleep 20; done`. Stryker never prints that line; the run finished, the
#     loop kept polling for ~3 hours.
#   2026-09-25 — `until [ -f …/tasks/<id>.status ]` and `until [ -f
#     …/tasks/<id>.exit ]`. The harness writes only `<id>.output` and never
#     either of those files: the exit condition was unreachable by construction.
#     11.5 hours.
#
# Why a hook and not a rule: after the second incident the instruction went into
# every dispatch prompt ("no home-made wait loops, wait for the harness
# notification"). The third incident happened anyway. The owner asked for
# mechanics, not discipline.
#
# WHY THE FOREGROUND TOOL TIMEOUT IS NOT A BOUND (checked in the Claude Code
# source, tools/BashTool/BashTool.tsx, 2026-09-25): a foreground command that
# exceeds its timeout is AUTO-BACKGROUNDED, not killed — `onTimeout` calls
# `startBackgrounding(...)`, and the only command exempt from that is a bare
# `sleep`. So a foreground `until` loop without a bound is exactly as immortal
# as a `run_in_background` one; it just takes two minutes longer to get there.
# The hook therefore does not look at `run_in_background` at all.
#
# Contract:
#   - Reads tool-call JSON from stdin (PreToolUse).
#   - exit 0 silently -> allow. exit 2 + {"decision":"block"} body -> block.
#   - Anything the analyzer cannot parse is ALLOWED (see "fail-open" below).
#   - Applies to every session, not only agents: there is no legitimate reason
#     for the owner's own session to start a wait that cannot end either, and
#     the incidents' cost (a task alive for a day) is the same whoever starts it.
#
# ---------------------------------------------------------------------------
# HOW IT DECIDES — command position, never substring.
#
# The command is lexed (quotes, `$(...)`, `${...}`, backticks, heredoc bodies
# are respected) into words and operators. A word is a KEYWORD or a COMMAND only
# when it sits in command position: at the start, after `;` `&&` `||` `|` `&`
# `(` or a newline, or after another keyword (`do`, `then`, `!`, `{`, ...).
# `grep -rn "until" .` and `echo "while x; do sleep 1; done"` are therefore a
# grep and an echo — the loop text is an argument, not a loop. This is the same
# budget as pre:bash:cross-agent-blast and .claude/rules/common/agent-isolation.md
# "Gate tests and false positives": a false positive costs trust in the whole hook
# layer, a miss costs one incident.
#
# PREDICATES
#
#   UNBOUNDED-LOOP  a `while`/`until` loop IN SCOPE and WITHOUT A BOUND.
#     In scope:  every `until` loop (it exists to wait for something);
#                a `while` loop whose condition or body runs `sleep`;
#                a `while true` / `while :` loop (no exit condition at all).
#     Out of scope: a `while` loop with no `sleep` and a real condition — that
#                is iteration, not waiting (`while read l; do …; done < f`).
#     A bound is any ONE of:
#       - the loop runs inside `timeout <N> bash -c '…'` (or sh/zsh -c);
#       - a deadline (`$SECONDS` / `$EPOCHSECONDS` / `date +%s`) or a counter
#         (a variable incremented/decremented in the loop: `n++`, `n+=1`,
#         `n=$((n+1))`, `expr`) that DECIDES an exit: it appears in the loop
#         condition, or in the guard of a `break`/`exit`/`return` — the
#         `&&`/`||` list in front of it plus the conditions of the `if`/`elif`
#         around it. A variable assigned from a deadline or counter
#         (`now=$(date +%s)`) counts as one too. Merely MENTIONING `$SECONDS`
#         or a counter in the body (a log line) is not a bound (CR-M-1, #719);
#       - `while read …` — input-bounded, UNLESS the command also runs
#         `tail -f`/`-F`/`--follow`, whose input never ends.
#
#   UNREACHABLE-TASK-FILE  a loop (bounded or not) whose condition or body
#     names `…/tasks/<id>.status` or `…/tasks/<id>.exit`. The harness never
#     writes those files, so the loop can only ever end by its bound — a
#     guaranteed wasted wait. Refused outright, as the owner asked. Outside a
#     loop the same path is a one-shot test that costs nothing, and passes.
#
#   STDIN-CAT  `cat` in command position with no file operand (or only `-`),
#     no input redirect (`<`, `<<`, `<<-`, `<<<`, `<&`), and not fed by a pipe.
#     WHY IT HANGS ONLY SOMETIMES (Claude Code source, utils/bash/shellQuoting.ts
#     `shouldAddStdinRedirect`, 2026-09-25): the harness runs a command as
#     `eval '<cmd>' < /dev/null` — EXCEPT when the command text contains a
#     heredoc (`<<WORD`, even inside quotes, even a `<<<` here-string) or any
#     stdin redirect of its own (`< f`). Then no redirect is added, stdin is the
#     harness's own pipe, nobody ever closes it, and a bare `cat` elsewhere in
#     the same command waits for ever. So the same `cat` is harmless in one
#     command and a 25-hour hang in the next, depending on an unrelated heredoc.
#     A bare `cat` reads nothing useful in either case, so it is refused always
#     rather than second-guessing the harness's rule, which may change.
#     `cmd | cat`, `cat <<'EOF'`, `cat < f`, `cat f` pass.
#     `xargs cat` passes too: the cat is an argument there, and xargs supplies
#     the operands.
#
# A loop inside `bash -c '…'` / `sh -c` / `zsh -c` is analysed as well (one
# level of quoting is removed with shlex), so wrapping the loop in `bash -c`
# does not hide it — and `timeout N bash -c '…'` is recognised as a bound.
#
# FAIL-OPEN, deliberately. If the command does not lex (unbalanced quote,
# unmatched paren) the hook allows it. The shell would reject such a command
# with a syntax error before any loop starts, so there is no wait to prevent;
# refusing it would only produce a confusing message about a loop the shell
# never runs. A crash of the analyzer itself is also an allow — and the test
# refuses to count a bare exit code as a block (see the test header), so a
# broken analyzer shows up as failing red cases, not as a silently strict gate.
#
# DELIBERATELY NOT CAUGHT — accepted gaps, not oversights:
#   1. Indirection: `eval "$CMD"`, `./wait.sh`, a script written by a heredoc and
#      run afterwards, python/node polling loops. The inner program is not parsed.
#   2. Loops inside backticks, and inside a `$( … )` in the text of an unquoted heredoc.
#   3. Other never-ending commands that are not loops: `tail -f`, `watch`,
#      `sleep infinity`, `read` with no timeout. Not in the three incidents;
#      `tail -f` in particular is also a legitimate way to follow a log that
#      the agent then kills by PID. Add a predicate when one of them bites.
#   4. zsh short loop forms (`while cond { … }`, `repeat`) and C-style
#      `for ((;;))`. Agents write the POSIX form; all three incidents did.
#   5. STDIN-CAT false positive: a `cat` inside a function body that is only
#      ever called with piped input (`f() { cat; }; x | f`), or a non-first
#      command of a piped group (`x | { true; cat; }`). Workaround that states
#      the intent: `cat /dev/stdin`.
#   6. A bound that is syntactically present but can never fire (a counter the
#      condition reads but compares to a huge number). The hook checks that a
#      bound EXISTS, not that it is sensible.
#   7. Tools other than Bash (the matcher is `Bash`). If a Monitor-style tool
#      that takes a shell command is used for waits, it is not seen here.
#   8. Guard tracing is lexical and, where it has to guess, guesses ALLOW
#      (fail-open, per the false-positive budget above). The `case` subject and
#      functions defined in the same command whose body checks a deadline are
#      traced; anything further is not. Known residue in the ALLOW direction: a
#      variable assigned from a deadline or counter but used for something
#      else (`msg="t=$SECONDS"; … [ -n "$msg" ] && break`) still counts as a
#      bound. Known residue in the REFUSE direction: a deadline evaluated in a
#      function defined OUTSIDE this command (sourced script) — rewrite as
#      `[ "$SECONDS" -ge N ] && break`. Going further means evaluating the
#      shell; the three incidents did none of this.
#
# IF YOU ADD A PREDICATE: add BOTH a refusal and at least one legitimate
# look-alike that must stay silent to
# scripts/devops/tests/test-pre-bash-unbounded-wait.sh, and run it.
# ---------------------------------------------------------------------------

# WRAPPER FAILURE IS AN ALLOW, NOT A BLOCK (CR-M-2 on PR #719). For a
# PreToolUse hook exit 2 means "refuse", and bash exits 2 (or 258) on a syntax
# error in this very file, 1 on an unbound variable under `set -u`. Without the
# trap below, a typo in the wrapper would refuse EVERY Bash call in every session
# until someone fixed it — the worst failure a guard can have. The EXIT trap runs
# even after a syntax error further down (verified on macOS /bin/bash 3.2 and
# bash 5, 2026-09-25) and turns any exit that is not a deliberate refusal into
# exit 0 with a line on stderr. The only thing it cannot cover is a syntax error
# in the trap line itself, which is why it is the first command and kept trivial.
# `bash -n` in the test catches that case before merge.
trap 'uw_rc=$?; if [ "$uw_rc" -ne 0 ] && [ "${UW_REFUSED:-0}" != 1 ]; then echo "[pre:bash:unbounded-wait] wrapper failed (rc=$uw_rc) — allowing" >&2; exit 0; fi' EXIT

set -u

INPUT=$(cat)

# Cheap pre-filter: the command must contain at least one word the analyzer
# acts on, or there is nothing to analyse. It MUST list every loop keyword the
# python part parses (`until`, `while`, `for`, `select` — see loops_of()) plus
# `cat`. `for` was missing in the first version (CR-H-1 on PR #719): a `for`
# loop waiting on tasks/<id>.status — the incident shape, written the way the
# refusal message itself recommends — never reached the analyzer. A `bash -c`
# payload is part of the same string, so it needs no separate entry.
#
# Whole words only (CR-L-1 on PR #719): as bare substrings `for` and `cat` hit
# `--format`, `before`, `location` and started python for nothing. The grep runs
# over the raw JSON payload, where a newline inside the command is the two
# characters `\n` — so `\n` / `\t` count as a left boundary too, or a loop
# keyword at the start of a line (`echo x` NEWLINE `until …`) would be read as
# `nuntil` and skipped. `$(`, `;`, `(`, quotes, spaces are non-word characters
# and bound the word on their own.
printf '%s' "$INPUT" \
  | grep -qE '(^|[^[:alnum:]_]|\\[nt])(until|while|for|select|cat)([^[:alnum:]_]|$)' \
  || exit 0

# The analyzer is a file, not a `python3 -c` argument: Windows caps a whole command line
# at 32767 characters. scripts/devops/check-hook-inline-python-size.py keeps every inline
# body of the hooks under that limit.
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT=$(HOOK_INPUT="$INPUT" python3 -I -B "$SELF_DIR/lib/unbounded_wait_analyzer.py" 2>/dev/null)
RC=$?

# Only a deliberate refusal blocks: exit 2 AND the decision body. A crashed
# analyzer (python traceback -> exit 1, empty stdout) is an allow, not a block.
if [ "$RC" -eq 2 ] && printf '%s' "$OUT" | grep -q '"decision": "block"'; then
  printf '%s\n' "$OUT"
  echo "[pre:bash:unbounded-wait] BLOCK: wait loop / stdin read with no bound" >&2
  UW_REFUSED=1 # the one exit 2 the EXIT trap at the top must let through
  exit 2
fi
# Fail-open, but not silently: a crashed analyzer says so on stderr, so the test
# can tell "allowed after analysis" from "allowed because python died".
if [ "$RC" -ne 0 ]; then
  echo "[pre:bash:unbounded-wait] analyzer crashed (rc=$RC) — allowing" >&2
fi
exit 0
