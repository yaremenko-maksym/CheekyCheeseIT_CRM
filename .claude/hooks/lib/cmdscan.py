r"""cmdscan.py — "what does this command line actually RUN?" for the pre:bash:* hooks.

WHY THIS EXISTS (backlog 63 + 106, 2026-08-18)
----------------------------------------------
Three hooks used to decide by substring over the raw command line. A word in
ANY position tripped them, so all three refused on plain reading:

    git show <ref>:pnpm-lock.yaml | grep -n vite   -> live-db-guard BLOCK,
                                                      devserver-ttl-gate BLOCK
    echo "... DROP DATABASE crm_db ..."            -> safety BLOCK (reproduced
                                                      four times on 2026-08-17/18,
                                                      once on the command that was
                                                      writing a PR description —
                                                      and once on the probe command
                                                      written to demonstrate it)

The cost of that is not a lost minute. The documented workaround sits inside the
refusal text itself, so two false hits are enough to train "prepend the prefix and
retry" — and that reflex then fires on a REAL launch too. A guard that cries wolf
is a guard that gets routed around.

The fix is NOT to relax any predicate. It is to answer a different question:
instead of "does this string contain X", ask "is X the command being executed".
`echo "rm -rf /"` and `rm -rf /` differ only in which token sits in command
position — nowhere else. So command position is the thing to look at.

WHY A SHARED FILE, when every other hook inlines its python (pre-bash-safety.sh,
pre-bash-cross-agent-blast.sh): the two launcher hooks (live-db-guard,
devserver-ttl-gate) must agree, token for token, on what "a dev-server launch"
is. They already carried the same LAUNCHER regex copy-pasted into both, with a
header comment blessing the duplication — and that is exactly why narrowing one
of them would have left the other refusing the same honest `grep`. One
definition, one place, one test. Hook-SPECIFIC policy (which env vars are safe,
which TTL wrapper is required, which safety predicates exist) deliberately stays
inline in each hook, where a reader of that hook can see it.

CONFIDENCE, NOT JUST FAILURE (rewritten after security review of PR #561)
-------------------------------------------------------------------------
The first version had exactly one conservative trigger: `shlex` raising
ValueError. Everything else was trusted. A security review then produced 13
reproduced pairs "main blocked -> this PR allows", and in EVERY one of them the
parser had not failed — it had answered confidently and WRONG:

    sudo -s rm -rf /etc   ->  name='etc'    (`-s` swallowed as a flag value)
    env -i pnpm dev       ->  name='dev'    (same)
    { rm -rf /etc ; }     ->  name='{'      (grouping token read as a command)
    if …; then rm …; fi   ->  name='then'   (shell keyword read as a command)
    (git push --force …)  ->  name='(git'   (subshell parens glued to the word)
    find . -exec rm … \;  ->  name='find'   (the -exec payload never looked at)
    script -q /dev/null … ->  name='script' (wrapper not in the list)

The measure of how bad that is: `sudo -s rm -rf /etc` was blocked when the
analyzer was BROKEN (degraded fallback) and allowed when it worked. A broken
guard was stricter than a working one.

So the trust boundary moved. A segment is now CONFIDENT only if all of this
holds:

  - the line tokenised cleanly (no ValueError);
  - the command word is not produced by a substitution, a variable or a glob
    (`/bin/ba?h`, `{ba,}sh`; `[` is the test builtin, not a glob);
  - the command word looks like a command name (not `{`, `!`, `then`, `5`, …);
  - every wrapper that was unwrapped has an EXACT model here (`script`,
    `parallel`, `watch`, `flock`, `su` are marked inexact on purpose — their
    argument grammars differ between BSD and GNU);
  - the command itself is one this module claims to understand (UNDERSTOOD).

WHAT "UNDERSTOOD" HAD TO MEAN (round 3 of the same review). That fifth condition
leaked, because the list said one thing and contained another: it promised
commands that do not execute their argument, and held `tar`, `rsync`, `ssh`,
`nc`, `psql`, `git` — all six of which execute exactly that. And membership is
not a hint. confident=True short-circuits readings() entirely, so
`tar --use-compress-program 'rm -rf /etc' -cf /dev/null .` was read as "a tar
command", full stop. Eleven forms on the safety hook, one on both launcher
hooks, all regressions against main.

The list is now defined by what the module can SAY about a command, in two
kinds: it executes nothing (`grep`), or what it executes is extracted here and
becomes a segment of its own (`sh -c`, `eval`, `find -exec`, `git`, `psql`,
CODE_CAPABLE). Note which way this fails: a command left OUT costs a false
positive, one wrongly left IN costs a miss — the round-2 fix inverted that for
the wrapper list, and this puts UNDERSTOOD on the same side of it.

Anything else is UNCERTAIN, and an uncertain segment is not judged by its
command word at all. It is judged by `readings()`: every "what if the real
command starts at token i" reading of the segment, re-expanded through quoted
sub-strings, each run through the SAME predicates. `script -q /dev/null pnpm dev`
therefore blocks because one of its readings IS `pnpm dev` — no wrapper list
needed. That is the property the wrapper list could never have: it fails toward
blocking on the wrapper nobody has heard of yet.

The cost is false positives on unknown commands that carry launcher-looking or
rm-looking arguments. That is the deliberate trade: a false positive costs a
minute, a miss costs the owner's database.

ROUND 4 (2026-10-21): WHERE IT LOOKS, NOT WHAT IT MATCHES
---------------------------------------------------------
Four refusals in one day, none of them a launch: `pnpm why vite`, a markdown note
whose prose spelled `pnpm dev` in backticks, a PR description, and a python
heredoc's string literals. The predicates were right; the analyzer was reading
text that is DATA being written or passed, not a command. Two causes, each fixed
by narrowing where it looks:

  * stage 1 (substitution extraction) ran BEFORE stage 2 decided where the
    heredoc bodies were, so every `$(…)` and backtick inside a body had already
    been lifted out and scanned as code — including bodies with a QUOTED
    delimiter, where bash performs no expansion whatsoever. See
    _heredoc_literal_spans, and note that it is a SECOND reading of the same
    text: two of its three devices exist only to make a disagreement with the
    segmenter fail closed, after two such disagreements were reproduced as leaks.
    One relation is proven (the terminator rule is one-sided, so cmdscan's body
    is a prefix of bash's); the rest of the bound is EMPIRICAL — 53
    genuinely-executing shapes, all refused on both revisions, bash itself as the
    oracle. An earlier edition of that note claimed a monotonicity that a
    150k-shape fuzz disproved. Stated honestly there, because a mechanism
    described as a proof is the very defect this round is about.
  * a package runner was UNCERTAIN for lack of an UNDERSTOOD entry, so
    readings() re-read its arguments from every position and `vite` was one of
    them. Fixed WITHOUT adding the runners to UNDERSTOOD (that would set
    confident=True and short-circuit readings() wholesale — the round-3 mistake
    under a new name) and without handing over their exec surface. Instead a
    single narrow grant: see PKG_QUERY_SPEC, decided from the complete argument
    vector, refusing the first token it does not recognise.

The direction of "fail closed" differs between the two and the distinction is
worth keeping straight: for a false positive it means REFUSING, for a parser
disagreement it means NOT EXEMPTING. One invariant covers both — when uncertain,
inspect rather than exempt.

WHAT IT STILL DOES NOT DO — it does not evaluate the shell.

STATED GAPS (accepted, same line pre-bash-cross-agent-blast.sh draws):
  - the command text produced by a substitution: `sh -c "$(cat run.sh)"`;
  - a launcher inside a script file this scanner cannot read: `./boot.sh`;
  - indirection through a variable: `C="pnpm dev"; $C` (the value is not
    tracked across segments).
  - a shell whose stdin is made at run time: `echo "$x" | sh`, `sh < f`,
    `bash <(curl …)` — the program is not in the text.
  - a heredoc read by a CODE_CAPABLE interpreter (`python3 - <<'EOF'`): the
    body is data here, because reading python string literals as commands was
    the round-4 false positive below.
A heredoc body or a here-string that a SHELL reads as its program (`sh <<'EOF'`,
`bash -s <<EOF`, `zsh <<<"…"`, `cat <<'EOF' | sh`, `cat <<<"…" | sh`,
`source /dev/stdin <<EOF`)
is no longer a gap (backlog 266): scan() reads it as nested code — see
stdin_program(). A body fed to `bash -c '<program>'` or to `bash script.sh` is read
as code too (it fails closed: `bash -c sh <<EOF` hands stdin to a shell, a script can
source its stdin), and so is one fed to any shell of STDIN_SHELLS or `busybox sh`.
`eval "<code>"` is NOT in that list — its argument is parsed as code, because
trying to fool the first version of this scanner showed `eval 'pnpm dev'` and
`eval 'rm -rf /etc'` slipping through while the old substring rule had caught
them. Closing a gap found by execution beat every gap found by reading.

CONTRACT
--------
    scan(command_line) -> Scan
      .segments  list[Segment], in execution order, nested ones included
      .assigns   {NAME: value} — line-wide UNION of every assignment. Kept for
                 debugging only: policy must read Segment.env, because a prefix
                 on one segment does not reach another (see MED-5 of the review:
                 `DATABASE_URL=…/crm_qa echo ok && pnpm dev` gives the launch
                 NOTHING).
      .code_view raw text minus quoted spans and heredoc bodies (for the
                 handful of predicates that are about syntax, e.g. fork bombs)
      .degraded  True if some segment had to be split naively (unbalanced
                 quotes). Per-segment this shows up as .confident = False.
      .truncated True if MAX_DEPTH stopped the walk with nested code unread.
                 The hooks refuse on it: "I did not look" is not "nothing there".

    Segment
      .name      basename of the effective command ("" if none)
      .argv      tokens after it
      .payload   every literal token of the segment + attached heredoc bodies —
                 the DATA surface (what the command would read), as opposed to
                 what it EXECUTES
      .wrappers  wrapper chain that was unwrapped to reach .name
                 (e.g. ["sudo", "env"], or ["dev-ttl.sh"])
      .env       the environment this segment actually runs with: assignments
                 exported by EARLIER segments, plus its own inline prefix and
                 its own `env VAR=v`
      .dynamic   command word could not be resolved statically
      .confident the parse of THIS segment can be trusted to name the command
      .why       when not confident: why not (human-readable, ends up in the
                 refusal text so the reader can see what confused the analyzer)
      .raw       the segment's source text

    readings(seg, code=False) -> [Segment]
        conservative re-readings of an UNCERTAIN segment: one per position the
        real command could start at. `code=True` also splits on the punctuation
        that hides a command inside another language.
    as_if(seg, names) -> [Segment]
        readings of a DYNAMIC command word as each of `names` — the arguments
        resolve even when the word does not.
    candidates(seg, code=False) -> [Segment]
        what a predicate should actually iterate: the segment plus the above.
    is_dev_server_launch(seg) -> str | None   # label, e.g. "pnpm dev"
    launches(scan) -> [(Segment, label)]      # confidence-aware

Python 3.9+ (macOS system python3 and ubuntu-latest runners both satisfy it).
"""

import fnmatch
import functools
import os
import re
import shlex

MAX_DEPTH = 6
READING_ARGV_WINDOW = 64


# ── wrapper models ────────────────────────────────────────────────────────────
# Commands that RUN another command. Each carries its OWN flag grammar: the
# first version used one global VALUE_FLAGS set for every wrapper, which is how
# `env -i pnpm dev` came to mean "run `dev`" — `-i` takes no value for `env`,
# but did for `xargs`, and one set cannot be both.
#
#   value_flags — consume the NEXT token as their value
#   number_flags — consume the next token only when it is a number (`watch -q 3`);
#                 otherwise the flag reads as boolean and the token stays the command
#   code_flags  — consume the next token AS A COMMAND LINE (parsed, not ignored)
#   operands    — positional operands belonging to the wrapper before the
#                 command starts (`chroot <dir> cmd`), or "duration" for timeout
#   exact       — False when the real grammar varies between BSD and GNU, or is
#                 too rich to model. Such a segment is never trusted; it goes
#                 through readings() as well. Unwrapping is still attempted,
#                 because a good guess plus a conservative fallback beats either
#                 one alone.
#
# UNKNOWN FLAGS ARE TREATED AS BOOLEAN on purpose. If that guess is wrong the
# command word becomes some flag's value — which then fails the plausibility or
# the UNDERSTOOD test and lands in readings() anyway. The wrong guess degrades
# into caution instead of into silence.
def _w(value_flags=(), code_flags=(), operands=0, exact=True, number_flags=()):
    return {
        "value_flags": frozenset(value_flags),
        "number_flags": frozenset(number_flags),
        "code_flags": frozenset(code_flags),
        "operands": operands,
        "exact": exact,
    }


WRAPPER_SPEC = {
    "sudo": _w(value_flags=(
        "-u", "--user", "-g", "--group", "-U", "--other-user", "-p", "--prompt",
        "-C", "--close-from", "-r", "--role", "-t", "--type", "-h", "--host",
        "-D", "--chdir", "-R", "--chroot", "-T", "--command-timeout",
    )),
    "doas": _w(value_flags=("-u", "-C")),
    # `env -S "pnpm dev"` splits the string and RUNS it — a value flag would have
    # swallowed the whole launch. Found by probing the wrapper table, not by
    # reading it.
    # Its flags are read by _env_flags: -S changes what the command IS.
    "env": _w(),
    "nice": _w(value_flags=("-n", "--adjustment")),
    "ionice": _w(value_flags=(
        "-c", "--class", "-n", "--classdata", "-p", "--pid", "-P", "--pgid",
        "-u", "--uid",
    )),
    "nohup": _w(),
    "setsid": _w(),
    "stdbuf": _w(value_flags=("-i", "--input", "-o", "--output", "-e", "--error")),
    "command": _w(),
    "builtin": _w(),
    "exec": _w(value_flags=("-a",)),
    "time": _w(value_flags=("-f", "--format", "-o", "--output")),
    **dict.fromkeys(("timeout", "gtimeout"), _w(  # with a g: Homebrew's coreutils
        value_flags=("-s", "--signal", "-k", "--kill-after"), operands="duration",
    )),
    "xargs": _w(value_flags=(
        # -i, -e, -l and their long forms take a value only when it is attached (GNU);
        # -J, -R and -S are the macOS ones
        "-I", "-J", "-R", "-S", "-L", "-n", "--max-args", "-P", "--max-procs",
        "-s", "--max-chars", "-a", "--arg-file", "-E", "-d", "--delimiter",
    )),
    "npx": _w(value_flags=("-p", "--package", "--node-arg"), code_flags=("-c", "--call")),
    "bunx": _w(),
    "unbuffer": _w(value_flags=("-p",)),
    "caffeinate": _w(value_flags=("-t", "-w")),
    "strace": _w(value_flags=("-o", "--output", "-e", "-p", "-s", "-E", "-P", "-b")),
    "ltrace": _w(value_flags=("-o", "-e", "-p", "-s", "-l", "-n")),
    "chroot": _w(value_flags=("--userspec", "--groups"), operands=1),
    # ── inexact on purpose (see `exact` above) ──
    "script": _w(code_flags=("-c", "--command"), operands=1, exact=False),
    "parallel": _w(value_flags=("-j", "--jobs", "-N", "-d", "--colsep", "-S"), exact=False),
    # `-q/--equexit N`: watch refuses a non-number, so `watch -q pnpm dev` still reads `pnpm`
    "watch": _w(value_flags=("-n", "--interval"), number_flags=("-q", "--equexit"), exact=False),
    # `winpty [-Xallow-non-tty -Xplain --mouse ...] [--] PROGRAM args` (Git for Windows).
    # Its flags are all boolean. Inexact so the segment keeps every reading it had as an
    # unknown command: unwrapping only adds the judged command, no hook loses a reading.
    "winpty": _w(exact=False),
    "flock": _w(
        value_flags=("-w", "--wait", "--timeout", "-E", "--conflict-exit-code"),
        code_flags=("-c", "--command"), operands=1, exact=False,
    ),
    "su": _w(value_flags=("-s", "--shell", "-g", "--group"),
             code_flags=("-c", "--command"), operands=1, exact=False),
    "runuser": _w(value_flags=("-s", "--shell", "-g", "--group"),
                  code_flags=("-c", "--command"), operands=1, exact=False),
    # the project's own TTL wrapper: `dev-ttl.sh [--ttl N] -- <command>`
    "dev-ttl.sh": _w(),
}


# ── RTK (token-economy output filter) ─────────────────────────────────────────
# `rtk <tool> ...` is a proxy: it runs <tool> with a compacted output. But rtk also has subcommands
# that RUN the rest of the line themselves (`bypass`/`proxy`, `err`, `test`, `run`, `summary`),
# optionally through a shell string (`--shell <SH>`, `run -c <STR>`). A generic "drop rtk" model
# lets `rtk test rm -rf /etc` read as the builtin `test` and ends the scan (SR-H-1, PR #1157).
#   exec subcommand   -> unwrapped, its own flags consumed, the rest judged as the command;
#                        a shell string (`--shell`, `-c`) is handed to nested scanning
#   tool subcommand   -> transparent (`rtk git status` IS `git status`, judged on the next token)
#   anything else     -> transparent but INEXACT: the segment also goes through readings(),
#                        so an unknown or future subcommand fails toward caution
# The subcommand lists are for the pinned rtk (scripts/devops/install-rtk.sh); re-derive both
# from `rtk --help` on a version bump (test-hook-command-corpus.sh checks them when rtk exists).
RTK_EXEC_SUBCOMMANDS = frozenset({"bypass", "proxy", "err", "test", "run", "summary"})
RTK_TOOL_SUBCOMMANDS = frozenset("""
ls tree read smart git gh glab aws psql pnpm json deps env find diff log dotnet docker kubectl oc
grep rg ast-grep init wget wc gain cc-economics config jest vitest ctest prisma tsc next lint
prettier format playwright cargo npm npx bun bunx curl discover session telemetry llm-proxy learn
recall pipe trust untrust verify ruff sqlfluff pytest mypy php phpunit phpstan pest paratest ecs
pint phpt rake rubocop rspec pip uv deno go sbt gt golangci-lint gradlew mvn mvnd hook-audit
rewrite hook help
""".split())
_RTK_EXEC_SPEC = _w(value_flags=("--shell",), code_flags=("-c", "--command"))

INTERPRETERS = {"sh", "bash", "zsh", "dash", "ksh", "ash"}


def _is_code_flag(tok):
    # Deliberately BROAD: any `-` or `+` token containing "c" (-c, -ec, --command, `+c`, which
    # every shell runs as `-c`, and also --rcfile). Over-matching only hands one more operand to nested scanning, which is
    # the safe direction; the list that would be exact is a taxonomy of every interpreter
    # option, and a known-incomplete list that never hides a payload beats a complete-looking
    # one that does.
    return tok[:1] in ("-", "+") and "c" in tok[1:]


def _interpreter_code_payloads(tokens):
    """EVERY payload an interpreter's code flags introduce, wherever the flags sit.

    SR-H-24 is a family, not an instance: the payload of `-c` has to reach nested-code
    scanning independently of (a) where the flag is relative to anything else, (b) whether
    the segment is later unwrapped, reclassified or its tokens rewritten. The first attempt
    discarded the payload with the tokens in front of a wrapper, the second guarded ONE
    position (a code flag before the wrapper token) and so still lost
    `bash --rcfile dev-ttl.sh -c <payload>`. Decided by position, the invariant had a hole
    per placement; so it is now a sweep over the whole token list, and no later step gets to
    decide whether it applies.
    """
    program, is_code, _flags, values = shell_program(tokens)
    out = [program] if is_code else []
    # A value with a space cannot be an option name (`bash -oc 'rm -rf /etc'`): read it as code.
    out += [v for v in values if re.search(r"\s", v)]
    # SR-H-9 (#1294) adds the shell's own reading above; the sweep below is kept as well, so
    # the word after EVERY code flag is still read (`bash -c ls -c 'rm -rf /etc'`).
    for i, t in enumerate(tokens):
        if not _is_code_flag(t):
            continue
        # SO-H-6 (#1294): `bash -c -- 'rm -rf /etc'` runs the word after `--`.
        j = i + 1
        while j < len(tokens) and tokens[j] == "--":
            j += 1
        if j < len(tokens) and tokens[j] not in out:
            out.append(tokens[j])
    return out


def shell_program(tokens):
    """How a shell reads its argv (`tokens`, without the shell name).

    Returns (program, is_code, flags, values). Options go on after `-c` (SR-H-9, #1294:
    `bash -c -x "$x"` runs `$x`), so the program is the first operand AFTER every option:
    clusters led by `-` or `+` are options, each `o` / `O` in a cluster takes the next word
    as its value, `--rcfile` / `--init-file` take one, and `--` or a lone `-` end options.
    is_code: a code flag was seen; otherwise `program` is the script operand, or None.
    flags: option words before the first operand. values: every `-o` / `-O` value.
    Broad on purpose: _is_code_flag decides the code flag, and an operand before it does not
    stop the sweep (the safe direction).
    """
    flags, values, script = [], [], None
    seen_c = ended = False
    i = 0
    while i < len(tokens):
        t = tokens[i]
        if not ended and t in ("--", "-"):
            ended = True
            i += 1
            continue
        if not ended and t[:1] in "-+" and len(t) > 1:
            if script is None:
                flags.append(t)
            if t.startswith("--"):
                take = 1 if t in ("--rcfile", "--init-file") else 0
            else:
                take = sum(ch in "oO" for ch in t[1:])
            seen_c = seen_c or _is_code_flag(t)
            values += tokens[i + 1:i + 1 + take]
            i += 1 + take
            continue
        if seen_c:
            return t, True, flags, values
        if script is None:
            script = t
        ended = False
        i += 1
    return script, False, flags, values


# Backlog 266 / 241: a redirection word, as the tokenizer leaves it (`<<EOF`, `<<<body`, `>`,
# `2>&1`). The same reading as the cross-agent-blast analyzer's REDIRECT_TOKEN, which scanned a
# shell-fed body first; this is the shared copy every consumer of scan() now gets. zsh adds
# `>!`, `>&!` and `>&|`.
_REDIRECT_FD = r"(?:\d+|\{\w+\})?"
_REDIRECT_OP = r"(?:<<<|<<-?|<>|<&|<|&>>?[|!]?|>>?&?[|!]?)"
REDIRECT_OP_RE = re.compile(_REDIRECT_OP)
STDIN_REDIRECT_RE = re.compile("^" + _REDIRECT_FD + _REDIRECT_OP)
_WRITE_REDIRECT_RE = re.compile("^" + _REDIRECT_FD + r"(?:&>>?[|!]?|>>?&?[|!]?)")
# `<1-9>` is a zsh glob, not two redirections.
_ZSH_RANGE_RE = re.compile(r"<\d*-\d*>")
_REDIRECT_RE = re.compile("(?!" + _ZSH_RANGE_RE.pattern + ")" + _REDIRECT_FD + _REDIRECT_OP + "[ \t\n]*")
_BLANKS = " \t\n"  # a shell splits words at these only: a carriage return stays in the word
# In a quoted `${x#'a}'}` the quotes count, in a quoted `${x:-it's}` they are text.
_PATTERN_EXPANSION_RE = re.compile(r"\$\{!?(?:\w+|[@*])(?:\[[^\]]*\])?[#%/^,]")
# One whose quotes are all closed in front of its `}`: bash and dash end it there. zsh reads a `'` in
# it as text, so a `"` between two of them ends the outer quotes there (`unmatched "`): not read here.
# Of any other (`"${v%it's}"`), and of one that may hold a substitution or a `$'`, the quotes stay
# text. zsh ends one with a `}` in a quote at that `}`: scan() reads such a line that way too.
_CLOSED_PATTERN_RE = re.compile(
    r"""(?s)(?<!\$)\$\{!?\w+(?:\[[\w@*]+\])?[#%/^,](?:\\.|'(?=[^'{}(]*'|[^'\s$]*')[^'`]*'"""
    r"""|"(?=(?:\\.|[^"\\{}(])*"|[^"\\\s$]*")(?:\\.|[^"\\`])*"|[^\\'"{}(`$]|\$(?!['"]))*\}""")


def _flat_defaults(text):
    """`text` without the apostrophes that bash and dash read as text in `"${v:-"it's"}"`.

    To the scanner such an apostrophe opens a quote and hides what follows. In a `$( )` or backticks
    inside the default it is a real quote and stays."""
    out, stack, skip = list(text), [], 0  # stack: the open `"`, "`", "(" and "{"
    for m in re.finditer(r"""\\.|\$[{(]|["'`()}]""", text):
        t, top = m[0], stack[-1] if stack else ""
        if m.start() < skip:
            continue
        if t in ('"', "`"):
            stack.pop() if t == top else stack.append(t)
        elif t in ("${", "$(") or t == top == "(":
            stack.append(t[-1])
        elif top + t in ("{}", "()"):
            stack.pop()
        elif t == "'" and top != '"':
            skip = text.find("'", m.end()) + 1
            if top == "{":  # nor may the `"` in `'it"s'` open one
                out[m.start():skip] = "_" * (skip - m.start())
        elif t == "'" and "{" in stack:
            out[m.start()] = ""
    return "".join(out)


_CLOSER = {"{": "}", "[": "]", "(": ")"}


def _word_end(text, i):
    """Where the shell word at `i` ends, or None when a quote or a `${` in it never closes.

    A quoted part and `${...}`, `$[...]`, `$(...)` may hold blanks and each other. `$'` is a
    plain quote here, as in dash: scan() reads a bash one in a pass of its own (_ansi_c_alt)."""
    n, inside = len(text), []  # (what closes it, is a single quote plain text there?)
    while i < n:
        ch, after = text[i], text[i + 1:i + 2]
        closer, plain = inside[-1] if inside else ("", False)
        if ch == closer:
            inside.pop()
        elif ch == "\\" or (ch == "$" and after == "$"):
            i += 1
        elif ch == "$" and after in _CLOSER:
            inside.append((_CLOSER[after], plain and after != "(" and not _PATTERN_EXPANSION_RE.match(text, i)))
            i += 1
        elif ch + closer in ("()", "[]"):
            inside.append((closer, plain))
        elif ch == '"':
            inside.append(('"', True))
        elif ch == "'" and not plain:
            i = text.find("'", i + 1)
            if i < 0:
                return None
        elif not inside:
            m = _ZSH_RANGE_RE.match(text, i) if ch == "<" else None
            if m:
                i = m.end() - 1
            elif ch in _BLANKS or ch in "<>" or (ch == "&" and after == ">"):
                return i
        i += 1
    return None if inside else min(i, n)


def brace_alternatives(w, cap=256):
    """Brace-expand the WHOLE word as the shell does (nested groups, a `/` inside a group).
    An unmatched `{` or a group without a top-level comma stays literal and the scan moves
    past it, as in bash (`{/x/.cross-agent-worktree-{owners,y}` still expands its 2nd group).
    None when there are more than `cap` alternatives (the caller fails closed)."""
    i = 0
    while True:
        i = w.find("{", i)
        if i < 0:
            return [w]
        depth, commas, j = 0, [], i
        while j < len(w):
            if w[j] == "{":
                depth += 1
            elif w[j] == "}":
                depth -= 1
                if depth == 0:
                    break
            elif w[j] == "," and depth == 1:
                commas.append(j)
            j += 1
        if j >= len(w) or not commas:
            # bash: an unmatched `{` or a comma-less `{x}` is literal; groups after it still expand
            i += 1
            continue
        out, bounds = [], [i] + commas + [j]
        for a, b in zip(bounds, bounds[1:]):
            sub = brace_alternatives(w[:i] + w[a + 1:b] + w[j + 1:], cap)
            if sub is None or len(out) + len(sub) > cap:
                return None
            out += sub
        return out


def redirects_last(text, cut=False):
    """`text` (one command) with its redirections cut off and moved behind the other words.

    A shell takes a redirection anywhere (`exec 2>&1 rm x`, `bash -c >f 'code'`) and runs the
    words without it, also when it touches a word (`rm -rf ~&>f`, `bash x>f`). Every reader takes
    them at the end, as words of their own, so none of them can mistake one for a flag's value, a
    program, the command's name or a part of a word. `cut`: only the other words, as written."""
    if "<" not in text and ">" not in text:
        return text
    kept, moved, i, whole, behind = [], [], 0, True, False
    while i < len(text):
        if text[i] in _BLANKS:
            kept.append(text[i])
            i += 1
            continue
        op = _REDIRECT_RE.match(text, i)
        start = op.end() if op else i
        end = _word_end(text, start) if whole else None
        if end is None:  # no shell runs this text, so a blank ends each word from here on
            whole = False
            end = re.compile("[" + _BLANKS + "]|$").search(text, start).start()
        end = max(end, i + 1)
        (moved if op else kept).append(text[i:end])
        if op:
            kept.append(" ")
        behind = behind or bool(moved and not op or op and i and text[i - 1] not in _BLANKS)
        i = end
    if cut:
        return "".join(kept)
    return " ".join(["".join(kept)] + moved) if behind else text


# Shells whose stdin may be their program. Wider than INTERPRETERS (whose `-c` parse every
# consumer relies on): only stdin_program() reads it, and a name here only fails closed.
STDIN_SHELLS = INTERPRETERS | {"mksh", "oksh", "ksh93", "pdksh", "yash", "posh", "fish",
                               "csh", "tcsh", "rc", "es", "rbash", "osh", "ysh", "elvish",
                               "xonsh", "nu"}
# Programs that start a login, remote or namespaced shell, which then reads stdin as its
# program when no command is given (`su <<EOF`, `ssh host <<EOF`, `unshare <<EOF`). Fails
# closed with one. Shortcut: a list cannot name every such program; a shell named as an
# operand (`docker exec -i c sh <<EOF`) is caught by stdin_program instead.
STDIN_SHELL_STARTERS = {"su", "runuser", "login", "sg", "newgrp", "ssh", "script", "sudo",
                        "doas", "pkexec", "machinectl", "unshare", "nsenter", "chroot",
                        "systemd-run", "systemd-nspawn", "flatpak-spawn", "lxc-attach",
                        "toolbox", "distrobox", "distrobox-enter"}


def write_targets(words):
    """The files these words write through a redirection, glued (`>f`) or as the next word."""
    out = []
    for i, w in enumerate(words):
        m = _WRITE_REDIRECT_RE.match(w)
        if m:
            out += [w[m.end():]] if w[m.end():] else words[i + 1:i + 2]
    return out


def _strip_redirects(words):
    """(words without redirections, the here-strings among them)."""
    argv, strings, i = [], [], 0
    while i < len(words):
        a = words[i]
        m = STDIN_REDIRECT_RE.match(a)
        if not m:
            argv.append(a)
        elif m.group(0).endswith("<<<"):
            if a[m.end():]:
                strings.append(a[m.end():])
            elif i + 1 < len(words):
                i += 1
                strings.append(words[i])
        elif m.end() == len(a):
            i += 1  # the word after `> ` / `< ` / `<< `: a target or a delimiter
        i += 1
    return argv, strings


def _names_shell(word, shells, command=True):
    """Does `word` name one of `shells`, in any spelling the shell runs (fix round 3, F1)."""
    if not command and "{" in word and SUBST_MARKER not in word and not re.search(r"\.\.|[*?[`]|[@+!]\(", word):
        # A brace group gives the word's own characters in their order: `{ba,z}sh` can be a
        # shell, the program of `awk '{print $1,$2}'` cannot.
        low = word.lower()
        return any(all(ch in rest for ch in shell) for shell in shells for rest in [iter(low)])
    if not command and "/" not in word and re.match(r"[^\[{(]*\^", word):
        return False  # the anchor of a pattern (`grep '^[+-]'`, `grep 'a\|^[b]'`): no shell's name has it
    return _command_name(word) in shells or (
        is_glob_word(word, command) and bool(glob_names(word, shells)))


# Programs that start no other one: not by an option, a config file or the environment. So no `grep`
# (ugrep has --filter), `diff` (a pager), `find` (-exec) or `gh` (git and a pager).
READERS = {"ls", "cat", "head", "tail", "wc", "cut", "ps", "echo", "cd"}
LITERAL_FILE = re.compile(r"[\w./][\w./-]*")


def _only_reads(seg):
    """`ls *`, `head -3 a.txt`, `bash -n <literal file>`: starts no file."""
    cname, argv = _command_name(seg.name), _strip_redirects(list(seg.argv))[0]
    if list(seg.payload or ())[:1] != [cname] or seg.wrappers or seg.env:
        return False  # `sudo -s </tmp/cat`, `PATH=/x ls`, `$(…)/cat`, `./ls`: maybe not that program
    return cname in READERS or (
        cname in INTERPRETERS and len(argv) == 2 and argv[0] == "-n" and bool(LITERAL_FILE.fullmatch(argv[1])))


def _text_is_data(segs):
    """Is every heredoc of this command only written to a file (`cat > a.sh <<'E'`, `tee a.sh <<'E'`),
    and does nothing here start one? An allow list: the ways to start a file cannot be listed. So each
    delimiter is quoted, each command is one that starts none, and each written file is spelled out."""
    written = []
    for g in segs:
        # `$'…'` hides where a word ends, and `<>` writes unseen by write_targets. `g.raw` is without the text.
        quoted = re.findall(r"<<-?[ \t]*['\"\\]", g.raw)
        if len(quoted) != g.opened or g.raw.count("<<") != g.opened or "$'" in g.raw or "<>" in g.raw:
            return False
        if any(re.search(r"\$\{(?!\w+\})|\$[(\[]|`", w) for w in g.argv):
            return False  # `"${(e):-\$(./a.sh)}"`, `< "$x[\$(./a.sh)]"`: escaped, and run all the same
        cname, words = _command_name(g.name), list(g.payload or ()) + list(g.argv)
        written += write_targets(words)
        if g.opened and cname in ("cat", "tee") and words[:1] == [cname] and not (g.wrappers or g.env):
            written += [w for w in _strip_redirects(list(g.argv))[0] if w not in ("-", "-a")]  # `tee -a a.sh`
        elif g.opened or not _only_reads(g):
            return False
    # `cat > bin/ls <<'E' … ls *`: a file with the name of a command of the line may be that command
    return all(LITERAL_FILE.fullmatch(f) for f in written) and not (
        {_command_name(f) for f in written} & {_command_name(g.name) for g in segs})


def stdin_program(seg):
    """(reads, here_strings): does `seg` run code it reads on stdin, and the here-strings it is fed.

    A shell (`bash`, `sh -s x`, `busybox sh`) and `source` / `.` may run what arrives on
    stdin: a heredoc body or a here-string fed to one is CODE. That holds with a `-c`
    program (`bash -c sh <<EOF`) and with a script operand too: a script can source its
    stdin, and a path can be a link to /dev/stdin, neither visible here. Reading the body
    as code fails closed; the cost is a dangerous-looking body fed to a script as data.
    So does a segment with no command word left after its wrappers (`sudo -s`, `su`, `doas
    -s`: the wrapper starts a login shell), a login or remote shell starter
    (STDIN_SHELL_STARTERS), and a command word named at run time (`"$SHELL" <<EOF`).
    scan() feeds every body of a command to such a segment, not only its own: a body on
    another line may be the file the shell reads (accepted false refusal, safety header).
    """
    if seg.text_is_data:
        return False, []
    name, argv = seg.name, list(seg.argv)
    # `sudo -s <<EOF` / `sudo -s <<<'…'`: the name came from a redirect word (as its basename)
    word = [w for w in seg.payload or () if name and STDIN_REDIRECT_RE.match(w)
            and name in (w, w.rsplit("/", 1)[-1])]
    if word:
        name = ""
    # Fix round 3 (F1): the name is read through _command_name (`=sh`, `SH`, `/BIN/SH`,
    # `bash.exe`), and a command word named at run time anywhere in the word (`sh$X`,
    # `s${X}h`, `/bin/ba?h`, `{ba,}sh`: seg.dynamic) reads stdin as the safety hook judges it.
    cname = _command_name(name)
    if ((not name and seg.wrappers) or cname in STDIN_SHELL_STARTERS
            or seg.dynamic or re.search(r"[$`]", name)):
        return True, _strip_redirects(list(seg.payload or ()) + argv)[1]
    if cname in ("busybox", "toybox") and argv and _names_shell(argv[0], STDIN_SHELLS):
        cname, argv = "sh", argv[1:]  # `busybox sh`: the applet is the shell
    elif not _names_shell(name, STDIN_SHELLS) and cname not in ("source", "."):
        # A shell named as an operand runs elsewhere and reads the body: `docker exec -i c sh`,
        # `kubectl exec -i p -- bash`. `rc` / `es` are left out: as operands they are words.
        if any(_names_shell(w, STDIN_SHELLS - {"rc", "es"}, command=False) for w in argv):
            return True, _strip_redirects(argv)[1]
        return False, []
    argv, strings = _strip_redirects(argv)
    if cname not in ("source", "."):
        program, _, flags = shell_program(argv)[:3]
        if program is None and any(f in ("--version", "--help") for f in flags):
            return False, []
    return True, strings

# Commands this module claims to understand well enough to judge by NAME ALONE.
# Membership means one of exactly two things and nothing else:
#
#   (a) the command does not execute any of its arguments. `grep`, `ls`, `cat`
#       consume text and emit text, whatever the text happens to say.
#   (b) it DOES execute something, and that execution surface is extracted right
#       here, so what it runs becomes a segment in its own right: `sh -c` and
#       `eval` (parsed as code above), `find -exec` (_find_exec_commands),
#       `git` (_git_exec_commands), `psql` (_psql_exec_commands), and the
#       inline-code interpreters reached through CODE_CAPABLE (`node -e`,
#       `python3 -c`, `awk BEGIN{system(…)}`).
#
# A command that executes an argument WITHOUT a model here does not belong,
# however everyday it is — and that is the defect this list carried into the
# second security review of PR #561. `tar`, `rsync`, `ssh`, `nc`, `psql` and
# `git` all sat here while all six run what they are handed, and membership is
# not a hint: it sets confident=True, which means readings() is never consulted
# at all. `tar --use-compress-program 'rm -rf /etc' -cf /dev/null .` was
# therefore judged "a tar command" and allowed, where the coarse rule this PR
# replaces refused it. Eleven such forms on the safety hook, one on both
# launcher hooks; every one a regression against main.
#
# NOTE THE DIRECTION OF FAILURE, because it is what makes this list safe to be
# wrong about: a command MISSING from here costs a false positive (it is read
# through readings(), which is conservative), while a command wrongly PRESENT
# costs a miss. The two mistakes are not symmetric. When in doubt, leave it out.
#
# REMOVED 2026-08-18, with the surface that disqualifies each. `▶` = reproduced
# on this machine by handing the flag a payload that touches a marker file — the
# marker appeared. The rest are documented GNU/ncat/deprecated forms that this
# macOS box does not ship, kept out for the platform we also run on (CI is
# ubuntu-latest, where the GNU forms are the real ones):
#     tar          ▶ --use-compress-program;  GNU -I, --to-command, --rsh-command
#     rsync        ▶ -e / --rsh;  --rsync-path (runs on the far side)
#     ssh          ▶ -o ProxyCommand= (runs LOCALLY);  plus the remote command
#     scp          ▶ -S;  -o ProxyCommand=
#     zip          ▶ -TT / --unzip-command
#     brew         ▶ brew ruby -e …, brew sh -c …
#     pnpm/npm/yarn ▶ exec / dlx / x — `pnpm exec rm -rf /etc` is one token away
#     bun            x / exec, same family. Its `-e` IS modelled (CODE_CAPABLE),
#                    but the launcher hooks do not ask for that re-reading, so
#                    `bun x pnpm dev` needed readings() to be reachable at all
#     nc             -e / -c (ncat and GNU netcat; macOS BSD nc has neither)
#     sort           GNU --compress-program
#     bat            --pager
#     wget           --use-askpass
#     install        GNU coreutils --strip-program=CMD (round-3 review MED-2;
#                    macOS BSD install rejects the flag, ubuntu CI does not).
#                    Its argv is paths, so removal is free by the rule below.
#     launchctl      submit -l x -- <cmd>, bootstrap
#     source / .     execute the contents of the file they are handed
#
# NOT removed although they execute too — `rg` (--pre) and `ag` (--pager) are
# handed a PATTERN, i.e. free text, and readings() reads free text as commands:
# dropping `rg` turned `rg -n 'nest start' apps/api` into an instant refusal.
# They keep their place and give up their exec surface instead (EXEC_FLAG_SPEC),
# exactly as git and psql do. The dividing line is what the argv normally holds:
# paths and hosts (tar, rsync, ssh, scp, zip, wget, sort, bat, launchctl) can be
# removed for free; prose, SQL and regexes cannot.
#
# KEPT, each re-checked rather than assumed (the sweep was command by command,
# not spot checks — the review found its six by looking, not by enumerating):
#   node / python / python3 / bun — these DO execute `-e`/`-c`, and that surface
#     is modelled through CODE_CAPABLE: the safety hook re-reads it (code=True).
#     The launcher hooks decline the same re-reading on purpose — the false
#     positive that started this whole PR was
#     `node -e "console.log('apps/api/dist/main.js')"` (review LOW-1, an
#     accepted trade, deliberately not revisited here).
#   sh / bash / zsh / dash / ksh / ash — `-c` is parsed as code above.
#   pip, turbo, vite, vitest, playwright, eslint, prettier, tsx, tsc,
#     redis-cli, openssl — they run code that arrives in a FILE or a package
#     (a config, a test, a formula, an engine .so), never a command line spelled
#     out in the argument. That is the stated `./boot.sh` gap, the same one
#     `bash script.sh` has, not this one.
#   gh — gone through option by option: none takes a command. ACCEPTED RISK,
#     decided explicitly at the round-3 review (LOW-1): `gh alias set x '!<cmd>'`
#     executes NOTHING when it is typed. It writes the string into
#     ~/.config/gh/config.yml, and the payload runs on a later `gh x`, which this
#     guard sees as two harmless tokens. Not closed, because closing it means
#     refusing a command for what it WRITES rather than what it RUNS — and that
#     is the substring rule wearing a different hat: the same reasoning would
#     have to refuse `echo '<cmd>' >> config.yml` and every other way of putting
#     text into a file. Deferred execution through stored configuration is ONE
#     gap, stated once: shell `alias`, `history`, `gh alias set`, and a script
#     file written now and sourced later are all of it. The corpus carries the
#     form, so the decision is visible instead of implied.
#   pg_dump / pg_restore / createdb / dropdb / pg_isready — no shell escape;
#     `dropdb crm_db` is dangerous as ITSELF and has its own predicate.
UNDERSTOOD = set(INTERPRETERS) | {
    # text in, text out
    "echo", "printf", "cat", "tee", "head", "tail", "grep", "egrep", "fgrep",
    "rg", "ag", "wc", "uniq", "cut", "tr", "diff", "comm", "column",
    "pbcopy", "pbpaste", "jq", "yq", "base64", "shasum", "md5", "sha1sum",
    "sha256sum", "fold", "paste", "join", "rev", "expand", "unexpand", "nl",
    "strings", "xxd", "od",
    # shell builtins / trivia
    "true", "false", ":", "test", "[", "cd", "pwd", "export",
    "set", "unset", "shift", "read", "wait", "sleep", "date", "seq", "expr",
    "basename", "dirname", "realpath", "readlink", "which", "type", "whoami",
    "id", "hostname", "uname", "sw_vers", "printenv", "alias", "history",
    # filesystem
    "ls", "stat", "file", "find", "mkdir", "rmdir", "rm", "cp", "mv", "ln",
    "touch", "chmod", "chown", "du", "df", "unzip", "gzip",
    "gunzip", "mktemp", "diskutil",
    # processes / network
    "ps", "pgrep", "pkill", "kill", "killall", "lsof", "top", "uptime",
    "curl", "ping", "dig", "nslookup", "host",
    "openssl",
    # this project's toolchain (each modelled below or provably not a launcher)
    "git", "gh", "node", "python", "python3", "pip", "pip3",
    "turbo", "vite", "nest", "tsc", "vitest", "playwright",
    "prettier", "eslint", "tsx", "psql", "pg_dump", "pg_restore", "createdb",
    "dropdb", "pg_isready", "redis-cli",
}

ASSIGN_RE = re.compile(r"^([A-Za-z_][A-Za-z0-9_]*)=(.*)$", re.S)
HEREDOC_RE = re.compile(r"^<<(-?)\s*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\2")
# `<<\EOF` quotes the delimiter exactly as `<<'EOF'` does — bash treats a
# backslash-escaped delimiter as quoted and performs NO expansion in the body.
# HEREDOC_RE never matched this form, so such a body was read as ordinary code.
HEREDOC_ESC_RE = re.compile(r"^<<(-?)\s*\\([A-Za-z_][A-Za-z0-9_]*)")
OPERATORS = ("||", "&&", ";;", ";", "|", "&", "\n")
SUBST_MARKER = "$__CMDSCAN_SUBST__"

# Grouping tokens and reserved words. `{ rm -rf /etc ; }` and
# `if true; then rm -rf /etc; fi` used to report `{` and `then` as the command.
SHELL_KEYWORDS = {
    "{", "}", "(", ")", "!", "if", "then", "elif", "else", "fi", "while",
    "until", "do", "done", "for", "in", "case", "esac", "select", "function",
    "coproc", "[[", "]]",
}

# `;; a | "b c")`: the words of a case pattern. `;; esac | x)` is none, nor is zsh `;; } | x)`,
# nor a text with a comment or an expansion.
_PATTERN_WORD = r"""(?:[^\s;&|()'"\\#{}$`]|'[^']*'|"[^"]*"|\\.)+"""
CASE_PATTERN_RE = re.compile(r"\s*\(?\s*(?!esac\b)%s(?:\s*\|\s*%s)*\s*" % (_PATTERN_WORD, _PATTERN_WORD))
KEYWORDS_RE = r"(?:(?:do|then|else|elif|if|while|until|time|!|\{|\()\s+)*"  # may stand before for, case, [[
CASE_IN_RE = re.compile(r"\s*" + KEYWORDS_RE + r"case\s+\S+\s+in\s*$")

# A command name, as opposed to punctuation, a number, or a fragment of syntax.
COMMAND_WORD_RE = re.compile(r"^[A-Za-z0-9_@.+:^%~/-][A-Za-z0-9_@.+:^%~/,-]*$")


def _positionals(argv, value_flags=()):
    """argv minus flags and the values consumed by `value_flags`.

    Module level because _build_segment needs it on raw tokens, before a Segment
    exists — and the package-runner exec surface must be found with the SAME
    flag grammar the launcher predicate later judges the subcommand by.
    """
    out = []
    skip = False
    for tok in argv:
        if skip:
            skip = False
            continue
        if tok.startswith("-") and tok != "-":
            if tok in value_flags:
                skip = True
            continue
        out.append(tok)
    return out


def _plausible_command_word(name):
    if not name or name in SHELL_KEYWORDS:
        return False
    if name.startswith("-"):
        return False
    if name.isdigit():
        return False
    return bool(COMMAND_WORD_RE.match(name))


def _command_name(word):
    """The program a command word names, in one spelling for every consumer.

    Basename; a leading `=` dropped (zsh expands `=sh` to the path of sh); lowercase
    (`SH`, `/BIN/SH` run sh on the case-insensitive macOS and Windows file systems);
    `.exe` / `.cmd` / `.bat` dropped (Git Bash runs git.exe and pnpm.cmd as git and
    pnpm). Fix round 3 (#1659 SR-M-1 / SR-L-2): the stdin reader and readings() both
    read a name through here, so `-c` and a heredoc agree on "is this a shell".

    Every consumer that only ADDS readings uses this: readings(), stdin_program(), the
    shell-name tests of _names_shell / glob_names, and the code hand-over of
    _build_segment (`SH -c "$X"` has its program scanned, fix round 5). Where a name
    GRANTS trust (_unwrap, the segment's own name and its UNDERSTOOD verdict, `export`)
    a spelled name stays unknown, so the segment is uncertain and every position is
    judged: reading it as the real command there would grant that command's trust
    (`export.exe` as a pin, `bash.exe` as an unwrap, `ls.exe` and `ECHO` as inert)."""
    return re.sub(r"\.(exe|cmd|bat)$", "", os.path.basename(word).lstrip("="), flags=re.I).lower()


# A command word the shell expands at run time by globbing (`/bin/ba?h`, `/bin/ba[s]h`) or
# brace expansion (`{ba,z}sh`). The lone `[` is the test command, not a pattern.
# Fix round 5 (#1659 SR-M-2): zsh's own glob syntax too, the Bash tool's shell being zsh:
# grouping and alternation `(r)` / `(a|b)` (and bash extglob `@(x)`; a `|` outside a group
# is a pipe, so the `(` is what marks it, and a program string such as `watch "a | b"` is
# not a glob), a numeric range
# `<1-9>`, and with extendedglob `^x`, `x#` and `~` past the first character. Fails closed:
# a word with any of them is a glob. A bare `<` / `>` is a redirection glued to the word
# (`cat>out`), not a glob, so only the `<N-M>` shape counts. `#` repeats the character
# before it, so a word that starts with `#` (a comment in one reading, `|# note`) is no glob.
GLOB_WORD_RE = re.compile(r"[*?[(^]|(?<=.)[#~]|<\d*-\d*>|\{[^{}]*(?:,|\.\.)[^{}]*\}")
# An OPERAND that may name a shell (`docker exec -i c /bin/ba?h`) keeps the round-3 set: a
# `^x` grep pattern, a `fix(hooks): x` title or `HEAD~2` is an ordinary operand, and reading
# each as a glob would make every heredoc beside one code. The command word is the gate.
OPERAND_GLOB_RE = re.compile(r"[*?[]|\{[^{}]*(?:,|\.\.)[^{}]*\}")


# `a[k]=v` / `a[k]+=v` is an array assignment in bash and zsh, never a glob; so is
# `arr+=(…)` (its literal is kept as `()`, fix round 5).
ARRAY_ASSIGN_RE = re.compile(r"[A-Za-z_]\w*(\[[^]]*\])?\+?=")


def is_glob_word(word, command=True):
    return (word != "[" and not ARRAY_ASSIGN_RE.match(word)
            and (GLOB_WORD_RE if command else OPERAND_GLOB_RE).search(word) is not None)


# Names that act on the running shell only as a builtin, never as a file on disk.
BUILTIN_ONLY = frozenset((
    "alias", "declare", "typeset", "local", "export", "readonly", "let", "read", "mapfile",
    "readarray", "getopts", "wait", "set", "shopt"))


def glob_names(word, names):
    """The names of `names` a glob or brace command word may expand to (fix round 3, F1).

    Fails closed: matched case-insensitively on the basename, and a brace group reads
    as `*` (`{ba,}sh` matches every name ending in `sh`). Fix round 5: so does each zsh
    construct fnmatch does not know: a group `(a|b)`, a range `<1-9>`, `x#`, a stray `(`, `)`
    or `|`; `~` drops the rest (an exclusion only narrows); `^` (negation) matches anything."""
    pattern = _command_name(word)
    if "^" in pattern:
        return list(names)
    pattern = pattern[:1] + pattern[1:].split("~", 1)[0]
    pattern = re.sub(r"\{[^{}]*\}|\([^()]*\)|<\d*-\d*>", "*", pattern)
    while re.search(r"\([^()]*\)", pattern):  # nested groups, innermost first
        pattern = re.sub(r"\([^()]*\)", "*", pattern)
    pattern = re.sub(r".?##?|[()|]", "*", pattern)
    return [n for n in names if fnmatch.fnmatchcase(n, pattern)]


class Segment:
    __slots__ = (
        "name", "argv", "payload", "wrappers", "dynamic", "raw", "depth",
        "env", "confident", "why", "heredocs", "opened", "piped", "text_is_data",
    )

    def __init__(self, name, argv, payload, wrappers, dynamic, raw, depth,
                 env=None, confident=True, why=None, heredocs=()):
        self.name = name
        self.argv = argv
        self.payload = payload
        self.wrappers = wrappers
        self.dynamic = dynamic
        self.raw = raw
        self.depth = depth
        self.env = env if env is not None else {}
        self.confident = confident
        self.why = why
        # the heredoc bodies this segment reads on stdin (data unless the command runs it)
        self.heredocs = tuple(heredocs)
        # how many heredoc openers this segment holds (set by scan from _split_segments)
        self.opened = 0
        self.piped = False  # stdin is the previous segment of a `|` pipeline
        self.text_is_data = False  # set by scan from _text_is_data

    def positionals(self, value_flags=()):
        """argv minus flags and the values consumed by `value_flags`."""
        return _positionals(self.argv, value_flags)

    def text(self):
        """Everything the segment carries as data, joined — for phrase lookups."""
        return "\n".join(self.payload)

    def __repr__(self):  # debugging aid only
        return "Segment(name=%r, argv=%r, wrappers=%r, confident=%r, why=%r)" % (
            self.name, self.argv, self.wrappers, self.confident, self.why,
        )


class Scan:
    __slots__ = ("segments", "assigns", "code_view", "degraded", "truncated", "alt_only",
                 "plain_view")

    def __init__(self, segments, assigns, code_view, degraded, truncated=False):
        # code_view of the comment-stripping reading alone (`_starts_word` decides
        # what a comment is); code_view also gets the comment-keeping reading.
        self.plain_view = code_view
        # Segments that ONLY the comment-free reading produced (top-level scan only);
        # they are already merged into `segments`. Kept separately so a test can ask
        # "did the comment stripper get this right on its own?" - a union that masks the
        # stripper would otherwise make its word-boundary rule unobservable.
        self.alt_only = []
        self.segments = segments
        self.assigns = assigns
        self.code_view = code_view
        self.degraded = degraded
        # True when MAX_DEPTH stopped the scan with nested code still unread.
        # There is no honest verdict about code that was never looked at, so the
        # hooks refuse instead of reporting "nothing found" — dropping it quietly
        # is the same failure this whole rewrite is about.
        self.truncated = truncated


# ── stage 1: command substitutions ────────────────────────────────────────────
# $( ... ) and ` ... ` RUN commands, so their contents are parsed as commands of
# their own. In command position they leave a marker, so the segment's command
# word reads as unresolvable (dynamic) rather than as the literal "$(".
def _heredoc_opener(text, i):
    """(length, delimiter, strip_tabs, literal) if a heredoc opens at text[i].

    `literal` is bash's own distinction and the one that matters here: a QUOTED
    delimiter (`<<'EOF'`, `<<"EOF"`, `<<\\EOF`) suppresses EVERY expansion in the
    body, so the body is data and nothing else. An unquoted `<<EOF` body really
    is expanded by the shell, so a substitution written in one really does run
    and must keep being read as code.
    """
    # `<<<` is a here-string, not a heredoc. A caller walking the text one character
    # at a time reaches its SECOND `<` too, where `<<x` looks like an opener, and every
    # following line was then swallowed as "heredoc body" and never read (F1, round 2
    # of #1294: `cat <<<x` + newline + `rm -rf /etc` was allowed, on main as well).
    if (not text.startswith("<<", i) or text.startswith("<<<", i)
            or (i > 0 and text[i - 1] == "<")):
        return None
    rest = text[i:]
    m = HEREDOC_RE.match(rest)
    if m:
        return m.end(), m.group(3), m.group(1) == "-", bool(m.group(2))
    m = HEREDOC_ESC_RE.match(rest)
    if m:
        return m.end(), m.group(2), m.group(1) == "-", True
    return None


# Everything that MAY stand on a heredoc opener's line after the opener without
# costing the body its literal protection: whitespace, redirection and pipe
# punctuation, file-descriptor digits, and plain word characters for a redirect
# target. Deliberately excludes `$`, backtick, `(`, `)`, `;`, quotes and `\` —
# but it is the ALLOWLIST that matters, not that list: anything absent here
# drops the exemption, including a construct nobody has thought of.
# `[ \t]`, NOT `\s`: python's `\s` also matches `\r`, `\v` and `\f`, which bash
# does not treat as whitespace, so `\s` would let the allowlist pass a character
# bash would act on. Same class of defect as the comment boundary below — this
# file's own definitions drifting wider than the shell's.
_OPENER_TAIL_SAFE = re.compile(r"^[ \t|<>&0-9A-Za-z_./@+:,%^~=-]*$")


def _opener_tail_is_inert(text, i):
    """True when the rest of the opener's LOGICAL line is safe to ignore.

    An ALLOWLIST, and that is the whole design — see the note in
    _heredoc_literal_spans. The four previous forms of this check scanned for
    DANGEROUS characters, and a denylist over shell syntax is always missing one:
    five review rounds found five, the last two being a backslash-newline
    continuation that moves the `$(` onto the next physical line, and `${…}` /
    a bare `$`, which carry no character the denylist was watching for.
    """
    eol = text.find("\n", i)
    tail = text[i:] if eol < 0 else text[i:eol]
    # A line continuation moves the rest of the LOGICAL line beyond the reach of
    # any check on the physical one, so its mere presence drops protection
    # instead of being followed.
    if tail.rstrip().endswith("\\"):
        return False
    # A word-initial "#" starts a comment; its text is inert whatever it holds.
    #
    # THROUGH `_starts_word`, NOT A SECOND BOUNDARY TEST. The first version asked
    # `tail[k - 1].isspace()`, and python's `isspace()` accepts `\n`, `\r`, `\v`
    # and `\f` — so a character bash does not treat as a word boundary made this
    # see a comment where bash sees none, truncate the tail, and let the
    # allowlist pass something bash would execute. It was also wrong the other
    # way: bash DOES begin a word after `|`, `;`, `&`, so `<<'EOF' |#x` is a
    # comment and `isspace()` missed it. Every differential on this change came
    # from one rule having two implementations; this was that pattern at the
    # level of what counts as whitespace. One predicate, shared with the main
    # loop, and both directions follow from it.
    #
    # DELIBERATELY NOT gated on `_STRIP_COMMENTS`. Gating it — so the
    # comment-free second reading could SEE a disagreement instead of having it
    # normalised away — was tried and measured: `scan()` MERGES that pass's
    # segments into the result (`alt_only`), so "seeing" a disagreement here is
    # indistinguishable from refusing it, and three cases went red at once,
    # including the `cat <<'EOF' # note` false positive this change exists to
    # remove. Observability that can only express itself as a refusal is not
    # observability on this path.
    for k, ch in enumerate(tail):
        if ch == "#" and _starts_word(text, i + k):
            tail = tail[:k]
            break
    return bool(_OPENER_TAIL_SAFE.match(tail))


def _heredoc_literal_spans(text):
    """Byte spans of heredoc bodies whose delimiter was QUOTED.

    WHY THIS EXISTS (2026-10-21). Stage 2 below is emphatic that a heredoc body
    is data, never code — and stage 1 ran FIRST and had already mined it. The
    substitution extractor walked the whole line before anyone had decided where
    the heredoc bodies were, so every `$(…)` and backtick inside a body was
    lifted out and recursively scanned as a command. Three of the four false
    positives reported on 2026-10-21 were exactly that, and all three used a
    QUOTED delimiter, i.e. the one case where bash itself guarantees the body is
    inert:

        cat > note.md <<'EOF' … `pnpm dev` boots the web app … EOF   -> 3 "launches"
        gh pr create --body "$(cat <<'EOF' … `pnpm why vite` … EOF)" -> 1 "launch"
        python3 - <<'PYEOF' … print("- `vite` …") … PYEOF            -> 2 "launches"

    A markdown bullet and a Python string literal are not command position, and
    a guard that reads them is reading the wrong text — which is the whole
    disease this module was written to cure, surviving in the one stage that ran
    before segmentation.

    Nothing is relaxed for the body an unquoted `<<EOF` introduces: the shell
    expands it, so it stays code.

    THIS SCANNER IS A SECOND READING OF THE SAME TEXT, and that is a hazard in
    itself: `_split_segments` is the tokenizer of record, and wherever the two
    disagree about where a body lies, a span would exempt text the segmenter
    still reads as code. Two such disagreements were reproduced the day this was
    written, both fail-OPEN (a launch hidden from the gate):

        # cat > note.md <<'EOF'      <- the segmenter drops the line as a comment,
        `vite --port 3010`              this scanner saw an opener and exempted
        EOF                             the body that is really live code

        cat > note.md <<'EOF'        <- no terminator line: both run the body to
        $(pnpm --filter @crm/api dev)   end of input, but the SEGMENTER is the one
                                        whose reading of that is already a known
                                        open defect (backlog 241 / P1 of #1052)

    So three devices, and all three resolve the same way — when the two readings
    disagree, INSPECT rather than exempt:

      1. the comment rule is SHARED (`_STRIP_COMMENTS` + `_starts_word`), so an
         opener the segmenter drops as a comment is not seen here either;
      2. a span is granted only if the terminator was actually FOUND — an
         unterminated heredoc is an uncertainty, and uncertainty does not earn
         an exemption;
      3. every granted span is confirmed against the bodies the segmenter really
         captured, and an unconfirmed one is harvested after all (see scan()).

    WHAT MAKES THIS SAFE IS NOT DEVICE 3 (corrected after review, SR-M-2). The
    first version of this comment claimed device 3 confirms "that span"; it does
    not. It confirms the span's TEXT by set membership against the top-level
    captured bodies, so an identical body elsewhere satisfies it and a body
    captured inside a nested scan is not in the set at all. It is a cheap
    backstop, not a proof, and describing it as a proof is the same defect this
    whole change is about — a guard documenting a property it does not have.

    ONE RELATION IS PROVEN, THE REST OF THE BOUND IS EMPIRICAL. Said plainly,
    because an earlier edition of this comment claimed a monotonicity that does
    not hold, and an unsupported invariant in a guard is worse than none — the
    next reader reasons from it.

      * PROVEN, by reading: THE TERMINATOR RELATION IS ONE-SIDED. bash ends a
        body on a line matching the delimiter exactly; this scanner compares
        `cand.strip() == delim`, which is strictly more permissive, so it ends
        the body no LATER than bash does. cmdscan's body is therefore always a
        prefix of bash's, and a span can never reach text that bash leaves
        outside the body and executes.

      * NOT PROVEN, and withdrawn: "substitution extraction only removes text,
        so this scanner grants monotonically fewer spans than the segmenter
        captures." A 150k-shape fuzz in code review found TEN granted spans the
        top-level segmenter does not capture, and in at least one of them
        DEVICE 3 IS WHAT STOPS THE EXEMPTION. So device 3 is load-bearing in at
        least one shape, and the claim that no device is load-bearing was wrong.
        (Those ten were not shown to leak — bash was not run on them — so this is
        a correction to the CLAIM, not a known hole.)

    What the bound rests on instead is measurement, which goes stale loudly where
    an invariant goes stale silently: a security review used bash itself as the
    oracle (marker scripts on PATH, so "did bash execute this?" was measured, not
    argued) over 35 hand-built and 220 randomised shapes on both revisions — 53
    genuinely-executing shapes, all 53 refused on base AND on this branch, zero
    cases where bash executed and this branch allowed. Every base→branch flip it
    found was a shape bash leaves inert.

    So: devices 1 and 2 remove the two divergences that were reproduced as leaks,
    device 3 catches an unforeseen third and is load-bearing somewhere, and the
    reason to trust the whole is the 53 refusals rather than a proof.

    Note the direction of "fail closed" here: for the false positives this change
    is about it means REFUSING; for a parser disagreement it means NOT granting
    protection. One invariant covers both — when uncertain, inspect.
    """
    spans = []
    pending = []
    quote = None
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if quote is not None:
            if ch == "\\" and quote == '"' and i + 1 < n:
                i += 2
                continue
            if ch == quote:
                quote = None
            i += 1
            continue
        if ch in ("'", '"'):
            quote = ch
            i += 1
            continue
        if ch == "\\" and i + 1 < n:
            i += 2
            continue
        # Device 1: the segmenter's own comment rule, same predicate, same flag —
        # and then ONE COARSE QUESTION about whether the two readings can be
        # trusted to agree on this line at all.
        #
        # `pending` is NOT cleared here: that converges with _split_segments,
        # which does not clear it either, and bash agrees — a trailing comment
        # does not cancel a heredoc the same line already opened. The uncertainty
        # is handled at the OPENER instead, by the coarse rule above.
        #
        # THAT RULE IS DELIBERATELY COARSE, AND THAT IS THE POINT. It over-refuses
        # whenever a quoted heredoc's opener line carries anything beyond
        # whitespace, a comment and redirection, which is bounded and rare. The
        # reason is not elegance, it is a record of five attempts:
        #
        #   1. clear `pending` unconditionally -> `cat <<'EOF' # note` refused
        #      while the identical command without the comment was allowed
        #      (CR-M-3), a false positive of the exact kind this change removes;
        #   2. keep it unconditionally -> FAIL-OPEN on five shapes of
        #      `cat <<'EOF' $(true #)`, where the "#" swallows the ")" so one
        #      reading leaves `$(` unclosed and the other does not, and the span
        #      then exempted a body that really executes;
        #   3. keep it only outside an unclosed substitution, inferred with a
        #      depth counter -> three more fail-opens, because the counter is a
        #      THIRD independent reading of the same text and reproduces the
        #      defect class of the first two: `$( (true) #)` miscounts a nested
        #      unquoted paren, `$(`/backtick inside double quotes is not tracked
        #      at all, and a bare `)` from a case pattern (`$(case x in x) true #)`)
        #      closes a substitution that is still open.
        #
        #   4. scan the opener's line for `(` or a backtick -> still a DENYLIST,
        #      and a denylist over shell syntax is always missing one: a
        #      backslash-newline continuation moves the `$(` onto the next
        #      physical line and walks past the check, and `${…}` or a bare `$`
        #      carry none of the watched characters at all.
        #
        # 5. SO THE TEST IS INVERTED. Protection survives only if the rest of the
        # opener's LOGICAL line is on an ALLOWLIST — whitespace, a plain comment,
        # redirection and pipe tokens, a plain redirect target. Everything else
        # drops it. That cannot be bypassed by a construct nobody thought of,
        # because an unrecognised construct is not on the list and so fails closed
        # BY DEFINITION; there is nothing deeper to discover, which is exactly
        # what the four denylist forms could not promise. A continuation is not
        # followed either — its presence alone drops protection, so the line
        # boundary cannot be moved under the check.
        #
        # THIS IS THE SAME MOVE PKG_QUERY_SPEC ALREADY MAKES, and the contrast is
        # the lesson of the whole change: that grant admits only recognised tokens
        # and refuses the first unrecognised one — an allowlist — and it converged
        # in one round. This exemption was a denylist and took five. Both
        # decisions in this file now fail closed on the unknown, and that, not
        # the particular characters, is why.
        #
        # A retry costs a retry; a missed launch cost two minutes against the live
        # database once already (#485). One shape is worth recording because it
        # shows the rule over-refusing rather than catching anything:
        # `cat <<'EOF' "$(true #)"` is a bash SYNTAX ERROR ("bad substitution: no
        # closing `)'", measured — nothing executes). It is refused anyway, which
        # is the right side to be wrong on and cheaper than reasoning about quote
        # state to find out.
        #
        # Unlike every invariant attempted on this change, this comment cannot go
        # stale: it describes a DECISION, not a property of the code.
        #
        # The strictly better repair — make both readings agree, by teaching
        # `_extract_substitutions` to honour word-initial comments as bash does —
        # is not taken here: that function tracks no double-quote state either, so
        # fixing it properly is the stage-order unification (backlog 241), not a
        # local patch.
        if ch == "#" and _STRIP_COMMENTS and _starts_word(text, i):
            j = text.find("\n", i)
            i = n if j < 0 else j
            continue
        opener = _heredoc_opener(text, i)
        if opener is not None:
            length, delim, strip_tabs, literal = opener
            i += length
            # THE COARSE RULE (see the long note at the comment branch below).
            # Literal protection survives only if the rest of this opener's
            # LOGICAL line is on the allowlist — whitespace, a comment, and
            # redirection/pipe tokens. Anything else, known or unknown, drops it.
            if literal and not _opener_tail_is_inert(text, i):
                literal = False
            pending.append((delim, strip_tabs, literal))
            continue
        if ch == "\n" and pending:
            i += 1
            for delim, strip_tabs, literal in pending:
                start = i
                body_end = i
                closed = False
                while i < n:
                    j = text.find("\n", i)
                    line = text[i:] if j < 0 else text[i:j]
                    nxt = n if j < 0 else j + 1
                    cand = line.lstrip("\t") if strip_tabs else line
                    i = nxt
                    if cand.strip() == delim:
                        closed = True
                        break
                    body_end = i
                # Device 2: no terminator -> no exemption.
                if literal and closed and body_end > start:
                    spans.append((start, body_end))
            pending = []
            continue
        i += 1
    return spans


def _span_end(i, spans):
    """End offset of the protected span containing `i`, or None."""
    for start, end in spans:
        if start <= i < end:
            return end
    return None


# The shell runs an `a[$(cmd)]` it finds in a value, so a `$x` or a command's output is no plain
# arithmetic: only a count and the clock are always numbers.
_COUNT_RE = re.compile(r"\$\{#\w+(?:\[(?:[@*]|\d+)\])?\}")
_ARITHMETIC_RE = re.compile(r"(?:[\w \t+*/%<>=!&|^~?:,.()-]|" + _COUNT_RE.pattern + "|"
                            + re.escape(SUBST_MARKER) + r")*")
_CLOCK_RE = re.compile(r"[ \t]*date[ \t]+\+%s[ \t]*")


def _arithmetic_code(inner):
    """The code inside `$(<inner>)` when that is the arithmetic `$(( ... ))`, else None. Every
    shell takes the first `(` to close at the last `)`, so `$((a) | (b))` is a command. zsh falls
    back to a command for text it cannot read as numbers, so only plain arithmetic counts."""
    if SUBST_MARKER in inner or not (inner.startswith("(") and inner.endswith(")")):
        return None
    bare, subs = _extract_substitutions(inner[1:-1])
    if not _ARITHMETIC_RE.fullmatch(bare) or not all(map(_CLOCK_RE.fullmatch, subs)):
        return None
    depth = 0
    for ch in bare:
        depth += (ch == "(") - (ch == ")")
        if depth < 0:
            return None
    return subs if depth == 0 else None


_INDEX_CODE_RE = re.compile(r"\[[^\[\]]*(?:\$\(|`[^`]*`)")
_ASSIGNED_RE = re.compile(r"(?:^|[\s;&|(])\w+\+?=$")


def _extract_substitutions(text, protected=()):
    """(`text` with a marker for each substitution, the code of each). A `'` is a character like
    any other in double quotes, in a comment and in a heredoc body: `echo "it's $(cmd) it's"`
    runs cmd."""
    out = []
    inners = []
    i = 0
    n = len(text)
    in_double, pending, body_end, math_end = False, [], 0, 0
    while i < n:
        ch = text[i]
        if protected:
            # Emitted verbatim, so the segmenter still sees the body and still
            # attaches it as this segment's PAYLOAD — the data surface that
            # `psql <<'EOF' … EOF` is judged on. Only the harvesting stops.
            end = _span_end(i, protected)
            if end is not None:
                out.append(text[i:end])
                i = end
                continue
        plain = not in_double and i >= body_end
        m = _CLOSED_PATTERN_RE.match(text, i) if in_double else None
        if m:
            out.append(m[0])
            i = m.end()
            continue
        if ch == '"' and i >= body_end:
            in_double = not in_double
        elif plain and ch == "#" and _STRIP_COMMENTS and _starts_word(text, i):
            j = text.find("\n", i)
            j = n if j < 0 else j
            out.append(text[i:j])
            i = j
            continue
        elif plain and text.startswith("((", i) and i >= math_end:
            math_end = _math_end(text, i) or 0  # a `<<` in there is a shift
        elif plain and i >= math_end and _heredoc_opener(text, i):
            pending.append(_heredoc_opener(text, i))
            out.append(text[i:i + pending[-1][0]])
            i += pending[-1][0]
            continue
        elif ch == "\n" and plain and pending:
            body_end, pending = _bodies_end(text, i, pending) or n, []
        if ch == "'" and plain:  # single quotes suppress substitution entirely
            j = text.find("'", i + 1)
            j = n - 1 if j < 0 else j
            if _INDEX_CODE_RE.search(text, i, j) and _ASSIGNED_RE.search(text[max(0, i - 64):i]):
                inners += _extract_substitutions(text[i + 1:j])[1]  # `x='a[$(cmd)]'`: `$((x))` runs cmd
            out.append(text[i:j + 1])
            i = j + 1
            continue
        if ch == "\\" and i + 1 < n:
            out.append(text[i:i + 2])
            i += 2
            continue
        if text.startswith("$(", i):
            end = _paren_end(text, i + 1)
            inner = text[i + 2:end]
            code = None if end is None else _arithmetic_code(inner)
            inners += _behind_early_end(text, i + 1, end)
            inners += [inner] if code is None else code  # of arithmetic only what it substitutes runs
            j = n if end is None else end + 1
        elif ch == "`":
            j = text.find("`", i + 1) + 1 or n + 1
            inners.append(text[i + 1:j - 1])
        else:
            out.append(ch)
            i += 1
            continue
        # one left open in a heredoc body ends with the body
        out.append(text[i:body_end] if i < body_end < j else SUBST_MARKER)
        i = body_end if i < body_end < j else j
    return "".join(out), inners


# ── stage 2: quote-aware segmentation + heredoc capture ───────────────────────
# A heredoc body is DATA, never code: `cat > pr-body.md <<EOF ... EOF` must not
# be read as running whatever the body happens to spell. It is attached to the
# segment that opened it, so `psql <<EOF ... EOF` still exposes the SQL as that
# segment's payload, which is the surface a payload predicate can then judge.
#
# ── A SHELL THAT READS THE BODY (SR-M-1, closed by backlog 266) ──────────────
# The sentence that stood here said "the consuming command is what decides, not
# the text", while nothing consulted the consumer: a body became the segment's
# `payload`, and only ARGUMENTS reached nested scanning, so `sh <<'EOF'` with a
# launch in it ran (measured with a marker on PATH) and every gate allowed it.
# Now the consumer IS consulted: scan() hands each body and here-string of a
# line on which a shell reads its program from stdin (stdin_program) to a nested
# scan, quoted delimiter or not. The quoted-delimiter exemption above still holds
# for a body no shell reads (`cat > f <<'EOF'`): that body stays data.
#
# Grouping is a separator too (review HIGH-2): `( … )` starts a subshell and a
# standalone `{` / `}` starts a group, so `(pnpm dev)` and `{ rm -rf /etc ; }`
# must break into their own segments instead of yielding `(pnpm` and `{` as
# command words. Braces only count when they stand alone as a word — `-I{}`
# (xargs) and `{}` (find) are ordinary tokens.
def _brace_stands_alone(text, i):
    """True when text[i] (`{` or `}`) is a word of its own, i.e. shell grouping.

    `{ rm -rf /etc ; }` groups; `-I{}` (xargs) and `{}` (find -exec) do not.
    """
    before = text[i - 1] if i > 0 else " "
    after = text[i + 1] if i + 1 < len(text) else " "
    left = i == 0 or before.isspace() or before in ";&|"
    right = i + 1 == len(text) or after.isspace() or after in ";&|)"
    return left and right


# Whether a "#" begins a comment is a question about WORD BOUNDARIES, and bash answers it
# precisely: "#" starts a comment only at the start of a word, and an ESCAPED space or
# newline does not end a word. `echo a\ # && pnpm dev` is the single word `a #` followed by
# a launch, not a comment. Reading `cur[-1]` could not tell the two apart (an escaped
# space leaves a space there), so a launch hidden after one was dropped as a comment - for
# every hook that consumes this library (live-db-guard, devserver-ttl-gate, safety).
# The decision is made from the text itself: count the run of backslashes before the
# previous character; an odd run means that character is escaped.
_STRIP_COMMENTS = True
_ANSI_ALT = False
_NAIVE_JOIN = False

# Backlog 249: a "#" that can only be a comment, so scan() needs no comment-keeping reading.
# From the start of the command to the end of the last line with a "#", everything outside the
# comments is words, blanks and `;`, `&`, `|`: no quote, backslash, expansion, bracket or
# redirect that could make the "#" part of a word, and no "=", "!", "^" or "%" (zsh's
# `histchars` can rename the comment character). Each "#" stands at a line start or after a
# blank. Only space, tab and newline are blanks here: a carriage return is a word character.
_PLAIN_COMMENTS = re.compile(
    r"(?:[A-Za-z0-9_./:@,+;&| \t-]*(?:(?<![^ \t\n])#[^\\\n]*)?\n)*"
    r"[A-Za-z0-9_./:@,+;&| \t-]*(?<![^ \t\n])#[^\\\n]*(?:\n[^#]*)?\Z")


_ANSI_C_SIMPLE = {"a": "\a", "b": "\b", "e": "\x1b", "E": "\x1b", "f": "\f", "n": "\n",
                  "r": "\r", "t": "\t", "v": "\v", "'": "'", '"': '"', "\\": "\\", "?": "?"}


def _ansi_c_escape(text, j):
    """Decode the `$'...'` escape at text[j] (a backslash) as bash does: (char, next index).
    An escape bash leaves alone (`\\q`) stays as the two characters."""
    nx = text[j + 1]
    if nx in _ANSI_C_SIMPLE:
        return _ANSI_C_SIMPLE[nx], j + 2
    spec = {"x": (16, 2), "u": (16, 4), "U": (16, 8)}.get(nx)
    if spec or nx in "01234567":
        base, width = spec or (8, 3)
        start = j + 2 if spec else j + 1
        digits = "0123456789abcdefABCDEF"[:16 if base == 16 else 8]
        k = start
        while k < len(text) and k - start < width and text[k] in digits:
            k += 1
        if k > start:
            try:
                return chr(int(text[start:k], base) & (0xFF if base == 8 else 0x10FFFF)), k
            except ValueError:
                return "", k
    if nx == "c" and j + 2 < len(text) and text[j + 2] != "'":
        # never the closing quote: bash ends `$'..\c'` there. `\c\\` is one control char
        if text[j + 2] == "\\" and j + 3 < len(text) and text[j + 3] == "\\":
            return chr(0x1C), j + 4
        return chr(ord(text[j + 2]) & 0x1F), j + 3
    return "\\" + nx, j + 2


def _ansi_c_alt(text, bodies=False):
    """bash reads `$'...'` with backslash escapes, so `\\'` does not close it; every
    other reader here closes it there (SR-H-25: `echo $'\\' '; rm -rf /etc #'` hid the
    rm). Returns the text with each `$'...'` re-spelled in plain quoting, or None
    when there is no `$'...'`. Decoded even with no backslash inside: the other
    readers keep the `$`, so `pnpm $'dev'` read as `pnpm $dev` (round 3 of #1294).
    `bodies`: copy the text of a heredoc as it is, so its `don't` opens no quote."""
    if "$'" not in text:
        return None
    out, opened = [], []
    i, n, q, hit = 0, len(text), None, False
    while i < n:
        ch = text[i]
        if q == "'":
            q = None if ch == "'" else q
            out.append(ch)
            i += 1
        elif ch == "\\" and i + 1 < n:
            out.append(text[i:i + 2])
            i += 2
        elif q == '"':
            q = None if ch == '"' else q
            out.append(ch)
            i += 1
        elif bodies and _heredoc_opener(text, i):
            size, delim, _tabs, _literal = _heredoc_opener(text, i)
            opened.append(delim)
            out.append(text[i:i + size])
            i += size
        elif ch == "\n" and opened:
            while i < n and opened:
                j = text.find("\n", i + 1)
                j = n if j < 0 else j
                if text[i:j].strip() == opened[0]:
                    opened.pop(0)
                out.append(text[i:j])
                i = j
        elif text.startswith("$'", i):
            j, val, hit, nul = i + 2, [], True, False
            while j < n and text[j] != "'":
                if text[j] == "\\" and j + 1 < n:
                    # every escape bash decodes: `bash -c $'bash <<E\npkill x\nE'` has lines
                    ch2, j = _ansi_c_escape(text, j)
                    nul = nul or ch2 == "\0"  # bash ends the value at a NUL
                    if not nul:
                        val.append(ch2)
                else:
                    if not nul:
                        val.append(text[j])
                    j += 1
            out.append(shlex.quote("".join(val)))
            i = j + 1
        elif ch == "#" and _STRIP_COMMENTS and _starts_word(text, i):
            j = text.find("\n", i)
            j = n if j < 0 else j
            out.append(text[i:j])
            i = j
        else:
            q = ch if ch in "'\"" else q
            out.append(ch)
            i += 1
    return "".join(out) if hit else None


def _starts_word(text, i):
    if i == 0:
        return True
    prev = text[i - 1]
    k = i - 2
    backslashes = 0
    while k >= 0 and text[k] == "\\":
        backslashes += 1
        k -= 1
    if backslashes % 2 == 1:
        return False  # prev is escaped: an escaped space / newline / operator is not a boundary
    return prev in " \t\n;&|()"


def _joined_word_start(out):
    """`_starts_word` for the position after `out`, reading only its last chunk (CR-M-2,
    #1294: joining `out` on every `#` was quadratic). An escape is appended as one
    two-character chunk, so a chunk `\\x` means the previous character is escaped."""
    last = next((c for c in reversed(out) if c), "")
    if not last:
        return True
    if len(last) == 2 and last[0] == "\\":
        return False
    return last[-1] in " \t\n;&|()"


def join_continuations(text):
    """Remove every backslash-newline the shell removes, before anything splits the text.

    SR-M-1 of PR #1294: bash and zsh join `d\\<newline>ev` into `dev` while reading
    input, so every reader below saw two words where the shell runs one, and the
    launch / rm / pkill went through all four hooks. Measured on bash and zsh
    (2026-11-08), the pair is removed everywhere EXCEPT inside single quotes and
    $'...', inside a comment (the comment ends at the newline, and the next line
    runs), and inside the body of a heredoc whose delimiter is quoted. An unquoted
    heredoc body is joined too, including the line that would be the delimiter.

    Known approximations: quotes are tracked one level deep (`"$(echo "'")"` leaves
    it inside a `'` span), the comment rule is `_starts_word`'s (`${x:- #}` reads as
    a comment; bash does not), and an opener split by a continuation is not seen as
    an opener. None of them can hide a command: scan() and the cross-agent-blast
    analyzer also judge a second reading with every backslash-newline removed and
    nothing lexed, and refuse if either reading does (F2/F3, round 2 of #1294).
    The residual is a command that BOTH readings miss: one that needs the
    continuation kept somewhere (single quotes, a quoted heredoc body, a comment)
    and removed elsewhere in the same command, and that this lexer also misreads.
    """
    if "\\\n" not in text:
        return text
    out = []
    i, n = 0, len(text)
    quote = ""  # "", "'", '"' or "$'" (in $'...' a backslash escapes the next char)
    pending = []  # heredocs opened on the current line: (delimiter, strip_tabs, literal)
    while i < n:
        ch = text[i]
        if ch == "\\" and i + 1 < n and quote != "'":
            if text[i + 1] == "\n" and quote != "$'":
                i += 2
                continue
            out.append(text[i:i + 2])
            i += 2
            continue
        if quote:
            if ch == quote[-1]:
                quote = ""
            out.append(ch)
            i += 1
            continue
        if ch == "$" and text.startswith("$'", i):
            quote = "$'"
            out.append("$'")
            i += 2
            continue
        if ch in "'\"":
            quote = ch
        elif ch == "#" and _STRIP_COMMENTS and _joined_word_start(out):
            # Decided on the JOINED text: `ls \<newline>#x` is `ls #x`, a comment.
            eol = text.find("\n", i)
            eol = n if eol < 0 else eol
            out.append(text[i:eol])
            i = eol
            continue
        elif ch == "<":
            opener = _heredoc_opener(text, i)
            if opener:
                pending.append(opener[1:])
                out.append(text[i:i + opener[0]])
                i += opener[0]
                continue
        elif ch == "\n" and pending:
            out.append(ch)
            i += 1
            for delimiter, strip_tabs, literal in pending:
                while i < n:
                    line = []
                    while i < n and text[i] != "\n":
                        if not literal and text[i] == "\\" and i + 1 < n:
                            if text[i + 1] != "\n":
                                line.append(text[i:i + 2])
                            i += 2
                            continue
                        line.append(text[i])
                        i += 1
                    line = "".join(line)
                    out.append(line)
                    if i < n:
                        out.append("\n")
                        i += 1
                    if (line.lstrip("\t") if strip_tabs else line) == delimiter:
                        break
            pending = []
            continue
        out.append(ch)
        i += 1
    return "".join(out)


ASSIGN_WORD_OPEN_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*(\[[^]]*\])?\+?=\Z")


def _bodies_end(text, i, pending, in_paren=False):
    """Index behind the last delimiter of the heredocs opened on the line that ends at `text[i]`;
    None when one is missing. In `$( )` a line `EOF)` serves when no line `EOF` follows."""
    for _length, delimiter, strip_tabs, _literal in pending:
        tabs = "\t*" if strip_tabs else ""
        line = r"\n%s%s" % (tabs, re.escape(delimiter))
        m = re.compile(line + r"(?=\n|\Z)").search(text, i)
        if m is None and in_paren:
            m = re.compile(line + r"(?=\))").search(text, i)
        if m is None:
            return None
        i = m.end()
    return i


_EARLY_ENDS = set()


def _behind_early_end(text, i, end):
    """What follows the `(` group at `text[i]` for a bash that does not see heredocs when it looks
    for the `)` (3.2, the one of macOS), when that is not `end`: judged as code too. Each such rest
    is given once, so many groups on a line stay cheap."""
    early = _paren_end(text, i, heredocs=False) if "<<" in text[i:end] else None
    if early is None or end is not None and early >= end:
        return []
    rest = (text[early + 1:], _STRIP_COMMENTS, _ANSI_ALT)
    if rest in _EARLY_ENDS:
        return []
    _EARLY_ENDS.add(rest)
    return [rest[0]]


def _math_end(text, i):
    """Index behind the `))` when the `((` at `text[i]` is arithmetic, else None. As in the
    shells: the inner `(` is matched without comments, heredocs or `case`, and a `)` must follow."""
    end = _paren_end(text, i + 1, math=True)
    return end + 2 if end is not None and text.startswith("))", end) else None


def _math_quotes_off(text):
    """`text` with a blank for each quote that does not pair up inside its `((...))` or `$[...]`.
    For zsh a quote in there is a character like any other: `(( 1" )); rm -rf /etc` runs the rm.
    `'` hides no `$( )` in there from any shell: `(( a['$(cmd)'] ))` runs cmd."""
    opened, last = [], None
    spans = [m.span() for m in re.finditer(r"\$\[(?:[^][]|\[[^][]*\])*\]", text)]
    for m in re.finditer("[()]", text):
        if m.group() == "(":
            opened.append(m.start())
        elif opened:
            start = opened.pop()
            if last == (start + 1, m.start() - 1):
                spans.append((start, m.start()))
            last = (start, m.start())
    for q in "'\"":
        out, at = [], 0
        lifts = q == "'" and ("$(" in text or "`" in text)
        for a, b in sorted(s for s in spans if text.count(q, *s) % 2 or lifts and q in text[slice(*s)]):
            if b > at:
                a = max(a, at)
                out += [text[at:a], text[a:b].replace(q, " ")]
                at = b
        text = "".join(out) + text[at:]
    return text


_COMMAND_WORD_RE = re.compile(r"[^\s;&|()<>'\"\\$`]+(?=[\s;&|()]|\Z)")
_BEFORE_COMMAND = frozenset(("do", "then", "else", "elif", "if", "while", "until", "time", "{", "!"))


def _paren_end(text, i, stop="", math=False, cases=True, heredocs=True):
    """Index of the `)` that closes the `(` at `text[i]`; None without one, or after a `stop`.

    A `)` in quotes, in a comment, in a heredoc body or behind a `case` pattern closes nothing. An
    end inside one of them would leave the rest in the wrong quoting, and `; rm -rf /etc` would
    read as a string."""
    return _find_paren_end(text, i, stop, math, cases, heredocs, _STRIP_COMMENTS)


@functools.lru_cache(maxsize=4096)
def _find_paren_end(text, i, stop, math, cases, heredocs, comments):
    # One count of open `case` words per open paren.
    opened, quote, j, pending, command = [], None, i, [], False
    while j < len(text):
        c = text[j]
        if quote:
            if c == "\\" and quote != "'":
                j += 1
            elif quote == '"' and text.startswith("$(", j):
                j = _paren_end(text, j + 1, heredocs=heredocs)
                if j is None:
                    break
            elif c == quote[-1]:
                quote = None
            j += 1
            continue
        opener = _heredoc_opener(text, j) if heredocs and not math else None
        word = _COMMAND_WORD_RE.match(text, j) if command and not (c == "#" and comments) else None
        if c == "\n" and pending:
            j, pending = _bodies_end(text, j, pending, True), []
            if j is None:
                break
            command = True
            continue
        if word:
            opened[-1] += (word.group() == "case") - (word.group() == "esac" and opened[-1] > 0)
            command = word.group() in _BEFORE_COMMAND
            j = word.end()
            continue
        if c in ";&|\n()":
            command = cases and not math
        elif not c.isspace():
            command = False
        if c in "'\"":
            quote = c
        elif text.startswith("$'", j):
            quote = "$'"
            j += 1
        elif c == "\\" or text.startswith("$$", j):
            j += 1
        elif c == "#" and not math and comments and _starts_word(text, j):
            j = text.find("\n", j) - 1
            if j < 0:
                break
        elif opener:
            pending.append(opener)
            j += opener[0] - 1
        elif c == "(":
            end = None if math or not text.startswith("((", j) else _math_end(text, j)
            if end is not None:
                if not opened:
                    return end - 1
                j = end
                continue
            opened.append(0)
        elif c == ")":
            if opened[-1] == 0:
                opened.pop()
                if not opened:
                    return j
        elif c in stop:
            return None
        j += 1
    # `case` as a plain word is never closed: read the text once more without it.
    return _paren_end(text, i, stop, math, False, heredocs) if cases and not math else None


def _glob_group_end(text, i):
    """Index of the `)` closing the glob group opened at `text[i]`, or None.

    None when the group holds an unquoted space or a command separator (it is not one
    glob word then) or never closes. `|` is zsh alternation inside a group."""
    depth, quote, j = 0, None, i
    while j < len(text):
        c = text[j]
        if quote:
            if c == "\\" and quote == '"':
                j += 1
            elif c == quote:
                quote = None
        elif c in "'\"":
            quote = c
        elif c == "\\":
            j += 1
        elif c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if depth == 0:
                return j
        elif c.isspace() or c in ";&<>`":
            return None
        j += 1
    return None


def _split_segments(text, glob_words=False, math=True):
    segs = []
    # fix round 6: a space-preceded glob group seen (`command (r)m`); see the branch below
    spaced_group = False
    cur = []
    cur_heredocs = []
    # heredoc openers in the current segment: bodies are handed to the LAST segment of
    # their line, so this count is what tells a caller whether a segment opened them
    opened = [0]
    piped = [False]  # the segment being read follows a `|` / `|&`
    code = []
    pending = []
    extra = []  # the text inside a glob group glued to a word, scanned as commands too
    both = []  # where in `cur` a `&>` stands: dash ends the command there, bash does not
    substituted = []  # the segments inside `<(...)`, `>(...)` and `=(...)`
    unclosed = 0
    bangs = []  # where in `cur` a `>!` stands: for bash `!` is the file, for zsh the next word is
    branch = branch_segs = None  # where the text, and `segs`, stood behind the last `;;` or `case x in`
    quote = None
    i = 0
    n = len(text)

    def flush():
        raw = "".join(cur).strip()
        if raw or cur_heredocs:
            segs.append((raw, list(cur_heredocs), opened[0], piped[0]))
            piped[0] = False
            for at in bangs:
                cur[at] = cur[at][:-1] + " '!'"
            other = ["".join(cur[at:end]) for at, end in zip(both, [b - 1 for b in both[1:]] + [None])]
            if bangs:
                other.append("".join(cur))
            # `$[` is arithmetic for bash, blanks and all, and two plain characters for dash
            other += [o.replace("$[", "$\\[") for o in [raw] + other if "$[" in o]
            segs.extend((o.strip(), list(cur_heredocs), opened[0], False) for o in other)
        del both[:]
        del bangs[:]
        del cur[:]
        del cur_heredocs[:]
        opened[0] = 0

    while i < n:
        ch = text[i]

        if quote is not None:
            m = _CLOSED_PATTERN_RE.match(text, i) if quote == '"' else None
            if m:
                cur.append(m[0])
                i = m.end()
                continue
            cur.append(ch)
            if ch == "\\" and quote == '"' and i + 1 < n:
                cur.append(text[i + 1])
                i += 2
                continue
            if ch == quote:
                quote = None
            i += 1
            continue

        if ch in ("'", '"'):
            quote = ch
            cur.append(ch)
            i += 1
            continue

        if ch == "\\" and i + 1 < n:
            cur.append(ch)
            cur.append(text[i + 1])
            code.append(text[i + 1])
            i += 2
            continue

        # Through the SAME helper _heredoc_literal_spans uses, so the two cannot
        # disagree about what opens a heredoc or where its body ends.
        opener = _heredoc_opener(text, i)
        if opener is not None:
            length, delim, strip_tabs, _literal = opener
            pending.append((delim, strip_tabs))
            opened[0] += 1
            cur.append(text[i:i + length])
            code.append(text[i:i + length])
            i += length
            continue

        if ch == "\n" and pending:
            i += 1
            for delim, strip_tabs in pending:
                body = []
                while i < n:
                    j = text.find("\n", i)
                    line = text[i:] if j < 0 else text[i:j]
                    i = n if j < 0 else j + 1
                    cand = line.lstrip("\t") if strip_tabs else line
                    if cand.strip() == delim:
                        break
                    body.append(line)
                cur_heredocs.append("\n".join(body))
            pending = []
            flush()
            continue

        # `((...))` in the place of a command: bash and zsh compute it, so a `<<` in it opens no
        # heredoc. dash runs it as a command, and a variable in it can hold code: it is read as
        # commands too. A count is a number.
        if math and text.startswith("((", i) and all(w == "for" or w in SHELL_KEYWORDS for w in "".join(cur).split()):
            end = _math_end(text, i)
            if end is not None:
                inside, inner_code = _split_segments(_COUNT_RE.sub("0", text[i + 2 : end - 2]), glob_words)
                substituted += inside
                code.append("((%s))" % inner_code)
                i = end
                continue

        # `<(cmd)`, `>(cmd)` and zsh `=(cmd)` are one word, a file the shell makes: the words
        # behind it are still arguments (`rm -rf <(true) /etc`), and cmd runs.
        if (ch in "<>=" and text[i + 1:i + 2] == "(" and unclosed < 50
                and (ch != "=" or i and text[i - 1].isspace())):
            # an open heredoc in it ends the search: then the `)` that bash 3.2 finds counts
            end = _paren_end(text, i + 1) or _paren_end(text, i + 1, heredocs=False)
            if end is None:
                unclosed += 1
            else:
                inside, inner_code = _split_segments(text[i + 2:end], glob_words)
                for rest in _behind_early_end(text, i + 1, end):
                    inside += _split_segments(rest, glob_words)[0]
                if ch == ">" and inside:
                    inside[0] = inside[0][:3] + (True,)  # it reads what the command writes
                substituted += inside
                # The path bash puts there, behind a `<`: a shell that reads its program from
                # it is still seen.
                cur.append((">" if ch == ">" else "<") + "/dev/fd/63")
                code.append("%s ( %s ) " % (ch, inner_code))
                i = end + 1
                continue

        # CR-M-10 (#1294): `arr=("$x" b)` is a compound assignment, not a subshell, and
        # its elements are values that run nothing ($( ) and backticks were lifted out in
        # stage 1). The literal is kept as an empty `()`. Only a word that starts an
        # assignment qualifies: zsh runs `=(cmd)` (SR-H-10), and the Bash tool shell is zsh.
        # Any `(` inside the literal (`<(`, `>(`, `=(`, nesting) keeps the subshell reading.
        if (ch == "(" and cur and text[i - 1] == "="
                and ASSIGN_WORD_OPEN_RE.match(("".join(cur).split() or [""])[-1])):
            end = _paren_end(text, i, ";&|\n")
            if end is not None and "(" not in text[i + 1:end]:
                cur.append("()")
                code.append("()")
                i = end + 1
                continue

        # Fix round 5 (#1659 SR-M-2): a `(` glued to a word is zsh glob grouping (`/bin/(r)m`,
        # `/bin/ba(s|z)h`) or a bash extglob (`@(r)m`), never a subshell: the group stays in
        # the word, so the word reads as a glob (GLOB_WORD_RE) and keeps its heredoc. Additive:
        # the group's text is still scanned as commands (extra), as it was before. `name()`
        # stays a function definition. A group with a space or an operator inside keeps the
        # old split, with the `(` left on the word so that word still reads as a glob.
        # Fix round 6 (#1659 SR-M-1 / CR-M-1): `(` is a subshell only at command position.
        # After a word that is not a reserved word (`command (r)m`, `sudo (r)m`, `env (v)ite`,
        # `X=1 (r)m`) zsh reads it as a glob that starts the next word, and after a wrapper
        # that word is the command. Such a group is read BOTH ways: the subshell split below
        # (unchanged), and a second pass (glob_words) that keeps the group in the word, so the
        # word the wrapper unwraps to reaches the same glob check as `/bin/(r)m`. The second
        # pass only adds segments, never removes one (`if (x) rm`, `for i (a) rm` keep theirs).
        # Command position = only reserved words so far in the segment (`if (`, `! (`); a
        # reserved word used as an operand (`exec -a then (r)m`, `flock do (r)m`) is not.
        glued = ch == "(" and cur and not text[i - 1].isspace() and text[i - 1] not in ";&|(){}<>=$"
        if ch == "(" and cur and (glued or (
                text[i - 1].isspace()
                and not all(w in SHELL_KEYWORDS for w in "".join(cur).split()))):
            end = _glob_group_end(text, i)
            if end is not None and end > i + 1:
                if glued or glob_words:
                    cur.append(text[i:end + 1])
                    code.append(text[i:end + 1])
                    extra.append(text[i + 1:end])
                    i = end + 1
                    continue
                spaced_group = True
            if end is None and glued:
                cur.append("(")

        # subshell parens: always a boundary (they are shell metacharacters,
        # and $( ) was already lifted out in stage 1)
        if ch in "()":
            flush()
            if ch == ")" and branch is not None and CASE_PATTERN_RE.fullmatch(text, branch, i):
                del segs[branch_segs:]  # `;; *)`: the pattern of the next branch is compared, never run
            code.append(" %s " % ch)
            i += 1
            continue

        # group braces: only when the brace stands alone as a word
        if ch in "{}" and _brace_stands_alone(text, i):
            flush()
            code.append(" %s " % ch)
            i += 1
            continue

        op = None
        for cand in OPERATORS:
            if text.startswith(cand, i):
                op = cand
                break
        # `2>&1`, `>|f`, `&>f`: the words behind a redirection are still arguments
        # (`rm 2>&1 -rf /etc`). `code` sets its `&` and `|` apart, for the callers that ask
        # whether a line holds more than one command.
        redirect = REDIRECT_OP_RE.match(text, i) if ch in "<>&" else None
        if redirect:
            word, i = redirect.group(), redirect.end()
            if ch == "&":
                cur.append("&")
                code.append(" & ")
                both.append(len(cur))
                word = word[1:]
            if word[-1] == "!" and not text[i:i + 1].strip():
                bangs.append(len(cur))
            cur.append(word)
            code.append(re.sub("[&|]", r" \g<0> ", word))
            continue
        if op is not None:
            opens_branch = op == ";;" or CASE_IN_RE.match("".join(cur))
            flush()
            if opens_branch:
                branch, branch_segs = i + len(op), len(segs)
            # `a | (b)`: the paren flushes nothing, so b keeps the pipe; `a |& b` too
            piped[0] = op == "|" or (op == "&" and code[-1:] == [" | "])
            code.append(" %s " % op)
            i += len(op)
            continue

        # A "#" that starts a WORD begins a comment that runs to the end of the line
        # (bash and zsh, non-interactive). Without this a line such as `# pnpm dev`
        # was a segment whose command word was `#`, and the words after it were judged
        # as a launch - a full refusal for a comment (SR-M-18). The newline itself is
        # kept, so the next line is still a separate statement. `a#b`, `$#` and
        # `${#x}` do not start a word with "#" and are untouched.
        if ch == "#" and _STRIP_COMMENTS and _starts_word(text, i):
            j = text.find("\n", i)
            i = n if j < 0 else j
            continue

        cur.append(ch)
        code.append(ch)
        i += 1

    flush()
    segs.extend(substituted)
    for inner in extra:
        segs.extend(_split_segments(inner, glob_words)[0])
    if spaced_group:
        segs.extend([sg for sg in _split_segments(text, True)[0] if sg not in segs])
    return segs, "".join(code)


# ── stage 3: tokenise + unwrap ────────────────────────────────────────────────
def _tokenize(raw):
    try:
        return shlex.split(raw, comments=False), False
    except ValueError:
        # shlex ends `"${v%'"'}"` at its second `"`: the quotes in the pattern go first.
        flat = _CLOSED_PATTERN_RE.sub(lambda m: re.sub("['\"]", "", m[0]), raw)
        if flat != raw:
            return _tokenize(flat)[0], True
        # Unbalanced quote / stray backslash. Fall back to a naive split and SAY
        # SO — a caller that treats a degraded parse as a clean "nothing found"
        # is how a guard goes quiet without anyone noticing.
        return raw.split(), True


def _strip_keywords(tokens):
    i = 0
    while i < len(tokens) and (tokens[i] in SHELL_KEYWORDS or tokens[i] == "repeat"):
        if tokens[i] in ("for", "select") and tokens[i + 2:i + 3] == ["do"]:
            i += 1  # `for s do rm x`: no `;` stands between the name and the body
        elif tokens[i] == "case" and tokens[i + 2:i + 3] == ["in"]:
            return []  # `case $x in *)`: word and pattern are compared, never run
        i += 2 if tokens[i] == "repeat" else 1  # zsh: `repeat 3 rm x`
    return tokens[i:]


def _consume_flags(tokens, spec, code_out):
    while tokens and tokens[0].startswith("-") and tokens[0] not in ("-", "--"):
        flag = tokens.pop(0)
        key = flag.split("=", 1)[0]
        if key not in spec["code_flags"] and flag[1:2] != "-" and flag[:2] in spec["code_flags"]:
            code_out.append(flag[2:])  # CR-M-19: a glued short flag, `npx -c'rm -rf /etc'`
        elif key in spec["code_flags"]:
            if "=" in flag:
                code_out.append(flag.split("=", 1)[1])
            elif tokens:
                code_out.append(tokens.pop(0))
        elif key in spec["value_flags"] and "=" not in flag and tokens:
            tokens.pop(0)
        elif key in spec["number_flags"] and "=" not in flag and tokens \
                and re.fullmatch(r"[\d.]+", tokens[0]):
            tokens.pop(0)
    return tokens


# GNU and BSD short flags of `env` that take a value: -u NAME, -C DIR, -a ARG0, -P PATH.
_ENV_VALUE_LETTERS = "uCaP"
_ENV_VALUE_LONG = ("--unset", "--chdir", "--argv0")


def _env_split(payload):
    # A backslash and an underscore: the separator env -S adds to shell quoting.
    try:
        return shlex.split(payload.replace("\\_", " "))
    except ValueError:
        return payload.split()


def _env_flags(tokens, code_out):
    """Read the flags of `env` the way env does and return the rest of its argv.

    `env -S 'rm -rf /etc'`, `env -S rm -rf /etc`, `env -Srm -rf /etc` and
    `env -iS rm -rf /etc` all run `rm -rf /etc`: the -S value is split and put in
    front of the remaining arguments, which can hold more flags. The value is also
    kept as code, so anything this split reads differently is still judged.
    Returns (rest, unsure): unsure when a flag reshaped argv (-S, -P, -a, --argv0).
    """
    unsure = False
    while tokens and tokens[0].startswith("-") and tokens[0] != "-":
        flag = tokens.pop(0)
        if flag == "--":
            break
        payload = None
        if flag.startswith("--"):
            key, eq, value = flag.partition("=")
            # getopt accepts any unambiguous prefix (`--split`, `--s`).
            if len(key) > 2 and "--split-string".startswith(key):
                payload = value if eq else (tokens.pop(0) if tokens else None)
                unsure = True
            elif not eq and tokens and any(k.startswith(key) for k in _ENV_VALUE_LONG):
                tokens.pop(0)
            if len(key) > 2 and "--argv0".startswith(key):
                unsure = True
        else:
            for i, letter in enumerate(flag[1:], 1):
                if letter == "S" or letter in _ENV_VALUE_LETTERS:
                    value = flag[i + 1:] or (tokens.pop(0) if tokens else None)
                    if letter == "S":
                        payload = value
                    unsure = unsure or letter in "SaP"
                    break
        if payload is not None:
            code_out.append(payload)
            tokens = _env_split(payload) + tokens
    return tokens, unsure


def _unwrap(tokens, assigns):
    """Drop keywords, leading assignments and wrappers; reach the real command.

    Returns (tokens, wrappers, inexact_wrapper, nested_code).
    """
    wrappers = []
    inexact = None
    nested_code = []
    if "]]" in tokens[:-1]:  # zsh: `if [[ a = b ]] rm x` needs no `then`
        rest = tokens[tokens.index("]]") + 1:]
        nested_code.append(" ".join([rest[0], shlex.join(rest[1:])]))
    for _ in range(MAX_DEPTH):
        tokens = _strip_keywords(tokens)
        while tokens:
            m = ASSIGN_RE.match(tokens[0])
            if not m:
                break
            assigns[m.group(1)] = m.group(2)
            tokens.pop(0)
        tokens = _strip_keywords(tokens)
        if not tokens:
            break
        base = os.path.basename(tokens[0])
        # `bash scripts/devops/dev-ttl.sh -- pnpm dev` is our own wrapper run THROUGH an
        # interpreter: the interpreter executes the script file, which then runs the
        # command after `--`. Unwrapped here the segment was `bash`, never a launch,
        # so it got no pin at all while the same command without `bash` was refused
        # (SR-H-15, the 2026-08-05 shape). The interpreter is recorded as a wrapper, so
        # a caller that models only env and dev-ttl.sh refuses it by name.
        if base in ("bash", "sh", "zsh", "dash", "ksh") and len(tokens) > 1:
            # Scan FORWARD for the wrapper token instead of enumerating the interpreter
            # flags that may precede it (-o pipefail, --norc, --, +x, -O extglob,
            # --rcfile F ...). A taxonomy of shell flags is the same re-implementation
            # trap that produced every hole in this area (SR-M-21), and a flag form this
            # list forgot was the PR #485 shape: the launch got no pin at all.
            #
            # The command-carrying flag is NOT handled here, and must not be: whether the
            # payload of `-c` reaches nested scanning cannot depend on where the flag sits
            # relative to the token this loop finds (SR-H-24 took three attempts for exactly
            # that reason - discard, then guard one position, then make it position-independent).
            # It is swept below over the WHOLE token list, so this loop only has to find the
            # wrapper and does not need to know that -c exists. An earlier rule here
            # ("a code flag before the token cancels the unwrap") was removed because the sweep
            # subsumes it: reverting it turned no test red, and a rule nothing tests alone is
            # the trap this file keeps describing.
            j = next((k for k in range(1, len(tokens))
                      if os.path.basename(tokens[k]) == "dev-ttl.sh"), None)
            if j is not None:
                # Whatever this unwrap throws away (or reclassifies as an argument of
                # dev-ttl.sh), no code flag's payload goes with it: sweep the WHOLE
                # interpreter token list first, before and after the token alike.
                nested_code.extend(_interpreter_code_payloads(tokens[1:]))
                wrappers.append(base)
                tokens = tokens[j:]
                continue
        if base == "rtk":
            wrappers.append(base)
            tokens.pop(0)
            tokens = _consume_flags(tokens, _w(), nested_code)  # -v / --skip-env before the subcommand
            sub = tokens[0] if tokens else None
            if sub in RTK_EXEC_SUBCOMMANDS:
                tokens.pop(0)
                shell_mode = any(x == "--shell" or x.startswith("--shell=") for x in tokens)
                tokens = _consume_flags(tokens, _RTK_EXEC_SPEC, nested_code)
                if tokens and tokens[0] == "--":
                    tokens.pop(0)
                if shell_mode and tokens:
                    # one quoted command string run through a shell: scan it as code
                    nested_code.append(" ".join(tokens))
                    if inexact is None:
                        inexact = base
                elif len(tokens) == 1 and re.search(r"[\s;&|<>$`()]", tokens[0]):
                    # `rtk bypass 'rm -rf /etc'`: ONE operand with spaces or shell syntax is a whole
                    # command string, which rtk splits (or runs through sh -c) itself (SR-H-3).
                    # Scan it as code AND re-split it so the real command name is judged.
                    nested_code.append(tokens[0])
                    if inexact is None:
                        inexact = base
                    try:
                        tokens = shlex.split(tokens[0])
                    except ValueError:
                        pass
            elif sub is not None and sub not in RTK_TOOL_SUBCOMMANDS:
                if inexact is None:
                    inexact = base
            continue
        spec = WRAPPER_SPEC.get(base)
        if spec is None:
            break
        if base == "command" and re.match(r"-p?[vV]", tokens[1] if tokens[1:] else ""):
            break  # `command -v X` prints where X is and runs nothing
        wrappers.append(base)
        tokens.pop(0)
        if not spec["exact"] and inexact is None:
            inexact = base
        # Earlier versions read these two wrappers more loosely. Where this reading
        # differs, every position stays judged and a command word holding spaces is
        # also read as code, so no command that was refused before is let through.
        if base == "env":
            tokens, unsure = _env_flags(tokens, nested_code)
            if unsure and inexact is None:
                inexact = base
            while tokens and ASSIGN_RE.match(tokens[0]):
                if re.search(r"\s", tokens[0]):
                    nested_code.append(tokens[0])
                m = ASSIGN_RE.match(tokens.pop(0))
                assigns[m.group(1)] = m.group(2)
            if tokens and re.search(r"\s", tokens[0]):
                nested_code.append(tokens[0])
            continue
        if base == "dev-ttl.sh":
            # What the script itself does: an optional `--ttl N`, an optional `--`,
            # and the rest is the command. `dev-ttl.sh rm -rf /etc -- ls` runs rm.
            if tokens[:1] == ["--ttl"] and tokens[1:2] and tokens[1].isdigit():
                del tokens[:2]
            elif tokens and tokens[0].startswith("--ttl="):
                tokens.pop(0)
            if tokens[:1] == ["--"]:
                tokens.pop(0)
            elif "--" in tokens:
                # Earlier versions read only what follows the first `--`. That reading
                # stays, so its assignments still reach the env that is judged. The
                # script runs all of it, `--` included, so that whole argv is judged
                # as code of its own too.
                k = tokens.index("--")
                nested_code.append(" ".join(shlex.quote(t) for t in tokens))
                tokens = tokens[k + 1:]
            elif tokens[:1] == ["--ttl"]:
                # The script exits on a TTL that is not a number; judge every word anyway.
                inexact = inexact or base
            if tokens and re.search(r"\s", tokens[0]):
                nested_code.append(tokens[0])
            continue
        tokens = _consume_flags(tokens, spec, nested_code)
        if tokens and tokens[0] == "--":
            tokens.pop(0)
        if spec["operands"] == "duration":
            if tokens and re.match(r"^[0-9.]+[smhd]?$", tokens[0]):
                tokens.pop(0)
        else:
            for _ in range(spec["operands"]):
                if tokens and not tokens[0].startswith("-"):
                    tokens.pop(0)
        # flags may follow the wrapper's own operands (`flock /tmp/l -c '…'`)
        tokens = _consume_flags(tokens, spec, nested_code)
        if base == "watch" and tokens:
            # watch runs its words through `sh -c`, so `watch 'pnpm dev; date'` is code
            nested_code.append(" ".join(tokens))
    return tokens, wrappers, inexact, nested_code


# `find … -exec <command> \;` runs <command>. shlex turns `\;` into `;`.
FIND_EXEC_FLAGS = ("-exec", "-execdir", "-ok", "-okdir")


def _find_exec_commands(argv):
    out = []
    i = 0
    while i < len(argv):
        if argv[i] in FIND_EXEC_FLAGS:
            body = []
            i += 1
            # `\;>f` with no other end behind it: the `>` is a redirection that touches the end
            while i < len(argv) and argv[i] not in (";", "+") and not (
                    re.match("[;+]&?>", argv[i]) and not {";", "+"}.intersection(argv[i:])):
                body.append(argv[i])
                i += 1
            if body:
                out.append(" ".join(shlex.quote(t) for t in body))
        i += 1
    return out


# ── git and psql: understood BECAUSE what they execute is extracted ───────────
# Both run commands, so by the rule above neither could stay in UNDERSTOOD on
# trust. Dropping them was not an option either: they are the two commands an
# agent types all day, and an uncertain segment is judged by readings() — which
# would read `git commit -m "fix: pnpm dev startup"` as a launch and
# `git commit -m "block DROP DATABASE crm_db"` as a drop. Those two exact
# refusals are what this PR exists to remove; trading them back for coverage of
# `git -c core.pager=…` would be a circle.
#
# So they take the third route, the one `find` already takes: stay understood,
# and hand over what they execute. `find … -exec X` yields X as a segment
# (_find_exec_commands); the same treatment here means `git -c core.pager='rm
# -rf /etc' log` yields `rm -rf /etc`, judged by every predicate, while
# `git commit -m 'rm -rf /etc'` yields nothing, because a message is not a
# command. That distinction is the entire thesis of this PR, applied one level
# down.
#
# Verified by execution 2026-08-18 in a throwaway repo, payload = touch a marker:
#   alias.<x>=!<cmd>   ▶   rebase -x <cmd>       ▶   difftool --extcmd=<cmd>  ▶
#   ls-remote --upload-pack=<cmd>  ▶   -c sequence.editor=<cmd>  ▶
#   -c core.pager=<cmd>  — marker only under a tty (git skips the pager when
#   stdout is a pipe), which is why it is covered by KEY-BLIND extraction below
#   rather than by a list of pager-ish keys.
#
# `-c` is read KEY-BLIND on purpose: git has dozens of config keys that name a
# program (core.pager, core.editor, core.sshCommand, core.askPass,
# sequence.editor, diff.external, diff.*.textconv, filter.*.clean/smudge,
# credential.helper, alias.*, gpg.program, uploadpack.packObjectsHook,
# protocol.*.command, ssh.variant …) and enumerating them is exactly the losing
# game the wrapper list was. Every `-c` VALUE is parsed as code instead. The
# cost is nil: `git -c user.name='John Doe' commit` yields the segment
# `John Doe`, which no predicate has anything to say about.
GIT_CODE_FLAGS = (
    "-x", "--exec", "--extcmd", "--upload-pack", "--receive-pack",
    "--tree-filter", "--index-filter", "--parent-filter", "--msg-filter",
    "--commit-filter", "--tag-name-filter", "--env-filter",
)
# `<lead> <verb> <command…>` — the subcommands that take a command line as
# positional arguments rather than as a flag value.
GIT_CODE_SUBCOMMANDS = (("submodule", "foreach"), ("bisect", "run"))
# `git clone 'ext::<command> %s'` — the ext:: transport runs the command to speak
# the protocol. Reproduced on this box: with `-c protocol.ext.allow=always` the
# marker appeared; the bare form did NOT, because git ships
# protocol.ext.allow=never and refuses first (round-3 review MED-3, and the
# reviewer measured the same two halves).
#
# Closed anyway rather than filed as accepted risk, for two reasons. The
# mitigation is a DEFAULT, and the same command line that carries the payload
# can carry `-c protocol.ext.allow=always` to switch it off — which is exactly
# the form that reproduced. And a URL is not free text: nothing legitimate in
# this repo clones over ext::, so the false-positive cost that made `git` worth
# modelling in the first place is zero here.
GIT_EXT_URL_RE = re.compile(r"^ext::(.+)$", re.S)


# Commands kept in UNDERSTOOD with their (small, closed, documented) exec
# surface extracted here instead — the same third category as git/psql/find.
#
# WHY NOT JUST REMOVE THEM, like tar and rsync. Because of what their ORDINARY
# arguments are. A removed command is read through readings(), which tries every
# token as a possible command word — and `rg` and `ag` are handed a PATTERN,
# which is free text that quotes commands all day long. Deleting `rg` from the
# list made `rg -n \x27nest start\x27 apps/api` a refusal on the spot (caught by
# test-pre-bash-devserver-ttl-gate.sh, and pinned in the corpus as an `allow`).
# That refusal is the precise bug this PR exists to remove, so the rule is:
#   argv is paths and hosts  -> remove from UNDERSTOOD, readings() covers it;
#   argv is free text        -> keep, and hand over the exec surface here.
# tar, rsync, ssh, scp, zip, launchctl, wget, sort, bat take paths, hosts and
# files, so removing them costs nothing. `git -m`, `psql -c`, `rg <pattern>`
# take prose, SQL and regexes, so they stay and pay the price of being modelled.
EXEC_FLAG_SPEC = {
    # ripgrep runs a preprocessor per file (`--pre`) and a hostname binary.
    "rg": ("--pre", "--hostname-bin"),
    # the silver searcher pipes through a pager of your choosing.
    "ag": ("--pager",),
}


def _flag_value_commands(argv, flags):
    """Values of `flags`, in both `--flag value` and `--flag=value` spelling."""
    out = []
    i = 0
    while i < len(argv):
        tok = argv[i]
        if tok.split("=", 1)[0] in flags:
            if "=" in tok:
                out.append(tok.split("=", 1)[1])
            elif i + 1 < len(argv):
                out.append(argv[i + 1])
                i += 1
        i += 1
    return [c for c in out if c and c.strip()]


def _as_code(tokens):
    """Join tokens back into one command line for re-scanning."""
    if len(tokens) == 1:
        # Already a command line in a single quoted token — re-quoting it would
        # turn `rm -rf /etc` into one word.
        return tokens[0]
    return " ".join(shlex.quote(t) for t in tokens)


def _git_config_code(value):
    """The command hiding in a `-c key=value` pair, if the value carries one."""
    if "=" not in value:
        return []
    body = value.split("=", 1)[1].strip()
    # `alias.x=!sh -c …` — the bang means "this is a shell command", and it is
    # not part of the command word.
    body = body.lstrip("!").strip()
    return [body] if body else []


def _git_exec_commands(argv):
    out = []
    i = 0
    while i < len(argv):
        tok = argv[i]
        if tok == "-c" and i + 1 < len(argv):
            out.extend(_git_config_code(argv[i + 1]))
            i += 2
            continue
        if tok.startswith("-c") and not tok.startswith("--") and len(tok) > 2:
            out.extend(_git_config_code(tok[2:]))
            i += 1
            continue
        i += 1
    # `--config-env=KEY=ENVVAR` is deliberately absent from GIT_CODE_FLAGS: it
    # names an environment variable, whose value is not on this line at all.
    # That is the stated variable-indirection gap, not something to guess at.
    out.extend(_flag_value_commands(argv, GIT_CODE_FLAGS))
    for tok in argv:
        ext = GIT_EXT_URL_RE.match(tok)
        if ext:
            # `%s`/`%G`/`%V` are placeholders git substitutes; they are arguments
            # of the command, and leaving them in changes nothing for any
            # predicate here.
            out.append(ext.group(1))
    for lead, verb in GIT_CODE_SUBCOMMANDS:
        for j in range(len(argv) - 1):
            if argv[j] == lead and argv[j + 1] == verb:
                # Everything after the verb, flags included: `git bisect run
                # rm -rf /etc` means the flags ARE the command s flags, and
                # dropping them turned a recursive rm into a harmless one.
                rest = argv[j + 2:]
                if rest:
                    out.append(_as_code(rest))
                break
    return [c for c in out if c and c.strip()]


# ── an inline environment variable that NAMES A PROGRAM ──────────────────────
# `GIT_EDITOR=<cmd> git commit` runs <cmd>. So do GIT_SEQUENCE_EDITOR with
# `rebase -i`, GIT_SSH_COMMAND with any transport, GIT_EXTERNAL_DIFF with
# `diff`, and PSQL_EDITOR / EDITOR / VISUAL with psql `\e`. Seven forms
# reproduced on this box, payload = touch a marker (psql against the SERVICE
# database, never crm_db); every marker appeared.
#
# THIS IS NOT THE STATED VARIABLE GAP. That gap is about a value the scanner
# cannot see — `C="pnpm dev"; $C`, where the command word itself is computed.
# Here the value is a LITERAL sitting on the same line, `scan.assigns` already
# captured it, and the only thing missing was the link "this variable is run by
# this command". The review drew the line exactly right, and it is the line this
# module already uses everywhere else: does it execute in THIS command? An
# editor variable does, now. `gh alias set` does not — it executes on the NEXT
# invocation, which is why that one stays a stated gap and this one is a bug.
#
# READ BY NAME, NOT BY PAIRING. The alternative was a table of
# variable -> the command that consumes it (GIT_EDITOR belongs to git,
# PSQL_EDITOR to psql). Rejected: that is the wrapper list again, and its
# failure mode is a MISS — an unknown pair, an unknown consumer, or a wrapper in
# between (`env GIT_EDITOR=<cmd> nice git commit`) and the value goes unread.
# Naming is the signal instead, because the convention IS the contract: a
# variable whose name ends in EDITOR / PAGER / COMMAND / ASKPASS / PROGRAM /
# _PROG / _CMD / SHELL holds a program by construction. That covers
# GIT_SSH_COMMAND, which no EDITOR-suffix rule would have caught, and it covers
# the next such variable without anyone adding it.
#
# The false-positive cost is bounded by the same convention: a variable named
# like a program that does not hold one is not a thing. Everything this repo
# actually puts on a command line — DATABASE_URL, API_PORT, PGPASSWORD,
# NODE_OPTIONS, GUARD_TEST_*, CMDSCAN_LIB — is untouched, and so is
# `COMMIT_MSG='... rm -rf /etc ...' git commit`, which stays a narrowing
# because a message is still data.
# THERE ARE THREE NAMING CONVENTIONS, NOT ONE (round-5 review). The suffix rule
# below was the first; the other two carry exactly the same meaning — "this
# variable holds a program" — and both are finite and documented, so they are
# filled in here rather than answered with a new mechanism:
#
#   *_RSH        the remote-shell slot: RSYNC_RSH, CVS_RSH. Reproduced —
#                `RSYNC_RSH=<cmd> rsync data host:/tmp/` created its marker.
#   tool names   the POSIX make / autotools convention, where the variable IS
#                the name of the tool it runs: CC, CXX, LD, AR, MAKE, RANLIB,
#                STRIP, YACC, LEX and their relatives. Reproduced with a real
#                makefile — `CC=<cmd> make -e all`, and the same for CXX and
#                STRIP, all three created markers.
#
# NOT INCLUDED, deliberately, and tracked as backlog 138 instead: LD_PRELOAD,
# DYLD_INSERT_LIBRARIES, IFS. They do not NAME a program — they change how an
# already-named one finds its code, so the value is a library path or a
# separator and there is nothing for a nested parse to read. They need a
# different predicate with a different false-positive profile (LD_LIBRARY_PATH
# is ordinary). Likewise BASH_ENV, ENV, PYTHONSTARTUP, PERL5OPT and
# GIT_TEMPLATE_DIR: those name a FILE, which is the stated file gap, and the
# pre-narrowing hooks missed them too — so there is no divergence from main.
ENV_PROGRAM_SUFFIXES = (
    "EDITOR", "PAGER", "COMMAND", "ASKPASS", "PROGRAM", "_PROG", "_CMD",
    "SHELL", "RSH",
)
# Names that hold a program without saying so in the suffix.
ENV_PROGRAM_EXACT = {
    "VISUAL", "BROWSER", "GIT_SSH", "GIT_EXTERNAL_DIFF", "GIT_PROXY_COMMAND",
    "LESSOPEN", "LESSCLOSE", "FCEDIT", "DIFFPROG", "MANPAGER",
    "NPM_CONFIG_CALL",  # CR-M-21: `npm exec` runs it as `--call` (npm reads it case-blind)
    # POSIX make / autotools: the variable name IS the tool name. A closed,
    # documented list — the whole reason this convention can be enumerated at
    # all, unlike the wrapper list that started this PR.
    "CC", "CXX", "CPP", "LD", "AR", "AS", "NM", "FC", "F77", "MAKE",
    "RANLIB", "STRIP", "YACC", "LEX", "OBJCOPY", "OBJDUMP", "LIBTOOL",
    "INSTALL", "DLLTOOL", "WINDRES", "PKG_CONFIG",
}


def _env_names_a_program(var):
    upper = var.upper()
    if upper in ENV_PROGRAM_EXACT:
        return True
    return any(upper.endswith(suffix) for suffix in ENV_PROGRAM_SUFFIXES)


def _env_exec_commands(assigns):
    """Values of the assignments on THIS line that name a program to run."""
    out = []
    for var, value in assigns.items():
        if not _env_names_a_program(var):
            continue
        # `LESSOPEN='|<cmd> %s'` — the leading pipe is lesspipe syntax for
        # "this is a filter", not part of the command word.
        body = (value or "").strip().lstrip("|").strip()
        if body:
            out.append(body)
    return out


# psql executes two things that are not SQL: the `\!` meta-command hands the
# rest of the line to a shell (reproduced against a live local server — marker
# appeared; it needs a CONNECTION, which is why a probe against a dead port says
# nothing), and `COPY … FROM PROGRAM '<cmd>'` runs a command server-side. Both
# were caught by the coarse rule this PR replaces, so both have to survive it.
# Read from the whole payload, not just `-c`: `psql -f - <<SQL … \! … SQL` is the
# same command in a different shirt.
PSQL_BANG_RE = re.compile(r"\\!\s*(\S.*)")
PSQL_PROGRAM_RE = re.compile(r"\bPROGRAM\s+(['\"])(.+?)\1", re.I)
# psql pipes to a shell from FOUR more metacommands, not just `\!`: when the
# argument of `\o`, `\g`, `\gx` or `\w` begins with `|`, the rest of the line
# IS the command. Round-3 review found all four missing and proved each by
# execution; reproduced here the same way, against the service database — every
# one created its marker file:
#     \o | CMD          (works even through `psql -c`)
#     select 1 \g | CMD  \gx | CMD   \w | CMD   (through stdin)
# This is why "keep psql and model it" obliges the model to be COMPLETE: a
# half-modelled surface is worse than an unmodelled one, because it reads as
# covered. The optional `(format=csv)` block that `\g` accepts before the pipe
# is allowed for, and the alias spellings `\out` / `\write` are included.
PSQL_PIPE_RE = re.compile(
    r"\\(?:o|out|g|gx|w|write)\b[ \t]*(?:\([^)]*\)[ \t]*)?\|[ \t]*(\S.*)"
)


def _pkg_readonly_query(name, argv):
    """True when a package runner is provably doing a read-only QUERY.

    The only grant of confidence to a package runner, and the whole reason the
    runners can stay out of UNDERSTOOD — see PKG_QUERY_SPEC for the criterion a
    subcommand must meet and for the two findings that forced the decision onto
    the WHOLE argument vector rather than the subcommand name.

    It fails closed in every direction. No subcommand, a subcommand outside the
    spec, an operand the spec does not admit, or a single flag outside the
    grammar — any of them returns False, which leaves the segment UNCERTAIN and
    therefore re-read by readings() exactly as before the fix. A grant that
    stopped at the first positional would keep producing one finding per
    subcommand (`audit fix`, `version patch`, and whatever the next release
    adds); this one refuses the token it has never seen.
    """
    # PKG_QUERY_RUNNERS, not PKG_RUNNERS — see the note there (SR-M-1).
    if name not in PKG_QUERY_RUNNERS:
        return False
    value_flags = pkg_value_flags(name)   # the one accessor (CR-M-4)
    subcmd = None
    operands = []
    skip = False
    for tok in argv:
        if skip:
            skip = False
            continue
        if tok.startswith("-") and tok != "-":
            if tok in value_flags:
                skip = True
                continue
            if tok in PKG_BOOL_FLAGS:
                continue
            # `--filter=@crm/api` glues the value on, so the token is recognised
            # by its name half — but only if that half is in the grammar.
            head = tok.split("=", 1)[0]
            if "=" in tok and (head in value_flags or head in PKG_BOOL_FLAGS):
                continue
            return False            # a flag this grammar does not know
        if subcmd is None:
            subcmd = tok
            continue
        operands.append(tok)

    spec = PKG_QUERY_SPEC.get(subcmd)
    if spec is None:
        return False
    if not operands:
        return True
    if spec == "none":
        return False
    if spec == "pkgs":
        # Inert selectors only. A `/`-rooted path or a `..` would be a file the
        # runner might read; neither is needed to query a dependency, and
        # refusing them costs a retry.
        return all(
            tok and not tok.startswith(("-", "/", "."))
            for tok in operands
        )
    return all(tok in spec for tok in operands)


def _psql_exec_commands(payload):
    out = []
    for chunk in payload:
        for line in str(chunk).splitlines():
            m = PSQL_BANG_RE.search(line)
            if m:
                out.append(m.group(1).strip())
            for pipe in PSQL_PIPE_RE.finditer(line):
                out.append(pipe.group(1).strip())
            for pm in PSQL_PROGRAM_RE.finditer(line):
                out.append(pm.group(2).strip())
    return [c for c in out if c]


def _build_segment(raw, tokens, heredocs, running_env, depth, degraded):
    payload = list(tokens) + list(heredocs)
    own = {}
    toks, wrappers, inexact, nested = _unwrap(list(tokens), own)

    env = dict(running_env)
    env.update(own)

    if not toks:
        empty = Segment("", [], payload, wrappers, False, raw, depth, env, True, None, heredocs)
        return empty, nested, {}

    word = toks[0]
    name = os.path.basename(word)
    if name == "chdir":  # the same builtin in zsh and dash
        name = "cd"
    argv = toks[1:]
    # A glob or brace in the command word is expanded at run time too (fix round 3, F1).
    dynamic = SUBST_MARKER in word or "$" in word or is_glob_word(word)

    # `export FOO=bar` really does override the inherited environment for every
    # LATER segment — that is what makes it different from a `VAR=v cmd` prefix,
    # which reaches only the command it is glued to (review MED-5).
    exports = {}
    if name == "export":
        for tok in argv:
            m = ASSIGN_RE.match(tok)
            if m:
                exports[m.group(1)] = m.group(2)
        env.update(exports)

    # `eval "<script>"` — its arguments are concatenated and executed as code.
    # Found by trying to fool the narrowed hooks, not by reading them: without
    # this branch `eval "pnpm dev"` and `eval "rm -rf /etc"` both slipped
    # through, while the old substring rule had caught them.
    if name == "eval" and argv:
        nested.append(" ".join(argv))

    # Fix round 5 (#1659 SR-M-1): the commands whose code is handed over below are named
    # through _command_name, so `SH -c "$X"`, `=bash -c …`, `/BIN/SH -c …` and `GIT -c
    # core.pager=…` have their program scanned like the lowercase name. This only ADDS
    # nested programs; `name` itself (trust, confidence) stays the verbatim basename.
    cname = _command_name(word)

    # `sh -c "<script>"` — the script is code, not an argument. Parse it.
    if cname in INTERPRETERS:
        nested.extend(_interpreter_code_payloads(argv))

    if cname == "find":
        nested.extend(_find_exec_commands(argv))

    # The other two commands that stay UNDERSTOOD only because what they execute
    # is handed over here rather than trusted away (see GIT_CODE_FLAGS above).
    if cname == "git":
        nested.extend(_git_exec_commands(argv))

    if cname == "psql":
        nested.extend(_psql_exec_commands(payload))

    if cname in EXEC_FLAG_SPEC:
        nested.extend(_flag_value_commands(argv, EXEC_FLAG_SPEC[cname]))

    # Only what THIS line introduces: `own` is the inline `VAR=v` prefix plus
    # `env VAR=v`, and `exports` is this segment s own `export VAR=v`. The
    # INHERITED environment is deliberately not re-read — a nested scan inherits
    # seg.env, so re-reading it would extract the same value once per level of
    # nesting for no new information.
    nested.extend(_env_exec_commands(own))
    if exports:
        nested.extend(_env_exec_commands(exports))

    # ── the confidence verdict ────────────────────────────────────────────────
    why = None
    if degraded:
        why = "the line did not parse (unbalanced quotes)"
    elif dynamic:
        why = "the command word is computed (a substitution, a variable or a glob)"
    elif inexact:
        why = "wrapper `%s` has no unambiguous argument grammar" % inexact
    elif not _plausible_command_word(name):
        why = "command word `%s` does not look like a command name" % name
    elif name not in UNDERSTOOD and not _pkg_readonly_query(name, argv):
        why = "command `%s` is not in the understood list" % name

    seg = Segment(name, argv, payload, wrappers, dynamic, raw, depth, env,
                  why is None, why, heredocs)
    return seg, nested, exports


# Commands that execute their argument as code in ANOTHER language. This module
# does not parse python or awk, so their inline code is only ever read the coarse
# way — see readings(..., code=True) and the caller that asks for it.
CODE_CAPABLE = {
    "python", "python3", "perl", "ruby", "php", "node", "deno", "bun",
    "awk", "gawk", "nawk", "mawk", "sed", "osascript", "expect",
    # `brew ruby -e "system(\x27rm -rf /etc\x27)"` — verified by execution, the
    # marker appeared. It is ruby with a homebrew environment around it, so it
    # belongs on this list and not among the wrappers.
    "brew",
}
# Punctuation that separates a quoted command from the code around it:
# `os.system('rm -rf /etc')` hides `rm` behind a paren and a quote, and shlex
# glues the lot into one token.
_CODE_PUNCT = "()[]{},;:'\"`=|&<>"


def _expand_token(tok, code=False):
    """Split a token that itself carries a command line (`su -c 'pnpm dev'`)."""
    if not tok:
        return [tok]
    if code:
        tok = "".join(" " if c in _CODE_PUNCT else c for c in tok)
        parts = tok.split() or [tok]
    elif any(c.isspace() for c in tok):
        try:
            parts = shlex.split(tok, comments=False)
        except ValueError:
            parts = tok.split()
        parts = parts or [tok]
    else:
        parts = [tok]

    # `--rsh=rm -rf /etc`, `-o ProxyCommand=rm -rf /etc`,
    # `--compress-program=rm -rf /etc`: the option that carries the command is
    # glued to its command word, so the word never reaches command position and
    # `_plausible_command_word` rejects it for the `=` it is wearing. Every one
    # of the four leaks left after pruning UNDERSTOOD was this same shape, on a
    # different flag of a different command — a list of flags would have been
    # the wrapper list again, so the split is on the punctuation instead.
    # `!` leads a git alias body (`alias.x=!rm -rf /etc`) and is not part of the
    # command word either.
    out = []
    for part in parts:
        out.append(part)
        if code:
            continue
        # EVERY `=`, not just the first. `tar --checkpoint-action=exec=CMD` puts
        # the command behind a SECOND one, and stopping at the first left
        # `exec=rm`, which is not a command word either — so the command never
        # surfaced anywhere (round-3 review, MED-1). The loop costs nothing (a
        # token has a handful of `=` at most) and covers the whole shape
        # `--flag=subkey=command`, not the one flag that was reported.
        rest = part
        while "=" in rest:
            rest = rest.split("=", 1)[1].lstrip("!")
            if rest and rest != part:
                out.append(rest)
    return out


def readings(seg, code=False, spelled=True):
    """Every "the real command might start HERE" reading of an uncertain segment.

    This is the answer to "what do we do about a parse we cannot trust". Not a
    coarse substring rule (that was the disease), and not a longer wrapper list
    (that only ever covers the wrappers someone remembered) — the SAME
    predicates, applied to every position the command could actually begin at,
    with quoted sub-commands expanded. `script -q /dev/null pnpm dev` blocks
    because one of its readings is literally `pnpm dev`.

    Confident segments never go through here: `grep -n vite` is understood, so
    its `vite` argument is an argument. That is the whole difference between
    this and the substring rule it replaces.

    `spelled=False` leaves `git.exe` unread as `git`; launches() needs that.
    """
    if seg.confident and not code:
        return []
    toks = []
    for tok in ([seg.name] if seg.name else []) + list(seg.argv):
        toks.extend(_expand_token(tok, code))
    out = []
    # Fix round 3 (F1): a glob or brace command word (`/bin/r[m]`, `pn[p]m`, `v?te`) is read
    # as every name this module knows that it may expand to, in the spelled pass only.
    if spelled and seg.name and is_glob_word(seg.name):
        # Backlog 582: a glob with a `/` expands to paths, and a path never runs a builtin
        # (`pnpm --filter "./packages/*" build` is not `alias build`). seg.name is the basename,
        # so the raw text answers; a group may hold the `/` in one alternative (`{a/b,alias}`).
        # Quotes and backslashes go first: `rea"d"* x /read*` still names the builtin.
        raw = re.sub(r"\\\n|['\"\\]", "", seg.raw)
        path = (not re.search(r"[{(]", raw)
                and 0 < raw.count(seg.name) == raw.count("/" + seg.name))
        rest = [t for tok in seg.argv for t in _expand_token(tok, code)]
        out += [Segment(n, rest[:READING_ARGV_WINDOW], seg.payload, seg.wrappers, False,
                        seg.raw, seg.depth, seg.env, True, None)
                for n in sorted(glob_names(seg.name, _glob_universe()))
                if not (path and n in BUILTIN_ONLY)]
    for i, word in enumerate(toks):
        base = _command_name(word) if spelled else os.path.basename(word)
        if not _plausible_command_word(base):
            continue
        # EVERY position is read — the window bounds only how far each reading
        # looks for its arguments. Truncating the position list instead would
        # have created a bypass by padding (`unknowncmd <300 args> pnpm dev`),
        # and no predicate here inspects more than a handful of arguments.
        out.append(Segment(
            base, toks[i + 1:i + 1 + READING_ARGV_WINDOW], seg.payload,
            seg.wrappers, False, seg.raw, seg.depth, seg.env, True, None,
        ))
    return out


def as_if(seg, names):
    """Read a segment whose command word is DYNAMIC as if it were each of `names`.

    `$(echo rm) -rf /etc` resolves nothing in command position, but its arguments
    resolve perfectly — and `-rf /etc` is only ever one thing. The launcher
    predicate has had this reasoning since the first version (its `dynamic`
    branch); the destructive predicates did not, and both versions of the hook
    let this through. Only for genuinely dynamic words: a resolved command word
    is never second-guessed, or `grep -rn /etc` would start blocking.
    """
    if not seg.dynamic:
        return []
    return [
        Segment(n, list(seg.argv), seg.payload, seg.wrappers, False, seg.raw,
                seg.depth, seg.env, True, None)
        for n in names
    ]


def candidates(seg, code=False):
    """The segment itself, plus its conservative re-readings when uncertain.

    `code=True` additionally re-reads the arguments of a CODE_CAPABLE command
    (`python3 -c "…"`, `awk "…"`) through the punctuation split, because their
    argument is a program in a language this module does not parse. Only the
    destructive hook asks for it: there a false positive costs a minute and a
    miss costs the database. The launcher hooks deliberately do NOT — the
    reported false positive that started all of this was literally
    `node -e "console.log('apps/api/dist/main.js')"`, and re-reading that as a
    launch is the bug, not the fix.
    """
    out = [seg] + readings(seg)
    if code:
        # The interpreter is not always in command position. `yarn node -e
        # "require(\x27child_process\x27).execSync(\x27rm -rf /etc\x27)"` puts it
        # one token in, and testing only `seg.name` meant the direct form blocked
        # while the wrapped one did not — found by attacking this fix rather than
        # the one before it. So every READING that names an interpreter gets the
        # punctuation split too, not just the segment.
        for cand in list(out):
            if os.path.basename(cand.name) in CODE_CAPABLE:
                out.extend(readings(cand, code=True))
    return out


def scan(command_line, depth=0, env=None):
    global _STRIP_COMMENTS, _ANSI_ALT, _NAIVE_JOIN, _CLOSED_PATTERN_RE
    if depth == 0:
        _EARLY_ENDS.clear()
    original = command_line or ""
    command_line = join_continuations(command_line or "")
    spans = _heredoc_literal_spans(command_line)
    text, inners = _extract_substitutions(command_line, spans)
    raw_segments, code_view = _split_segments(text)

    # DEVICE 3 of _heredoc_literal_spans: a cheap backstop, NOT a proof. It
    # compares the span's TEXT against the top-level captured bodies, so an
    # identical body elsewhere satisfies it and a body captured inside a nested
    # scan is not in the set — read the SR-M-2 note in _heredoc_literal_spans for
    # what actually bounds the exemption (substitution extraction only removes
    # text, so spans are granted monotonically; and `strip()` against bash's
    # exact match makes this scanner's body a prefix of bash's). The value here is
    # that it needs no prediction of HOW the readings diverge, which matters
    # because the divergence that was reproduced — an opener hidden in a comment —
    # was not predicted either.
    if spans:
        captured = set()
        for _raw, _heredocs, _opened, _piped in raw_segments:
            captured.update(body.strip("\n") for body in _heredocs)
        for start, end in spans:
            if command_line[start:end].strip("\n") not in captured:
                _unused, extra = _extract_substitutions(command_line[start:end])
                inners.extend(extra)
    # dash runs `((cat <<E))` with the lines below as the body. Read behind the check above: a
    # body only dash sees is code for bash.
    if "<<" in text.partition("((")[2]:
        raw_segments += _split_segments(text, math=False)[0]

    segments = []
    assigns = {}
    degraded = False
    truncated = False
    running_env = dict(env or {})

    def recurse(inner, inner_env):
        sub = scan(inner, depth + 1, inner_env)
        segments.extend(sub.segments)
        assigns.update(sub.assigns)
        return sub.code_view, sub.degraded, sub.truncated

    level = []  # this line's own segments, without the nested ones
    # A redirection between the words: both readings, so a word end this module misjudged can
    # only add a segment, never hide one.
    readings = [(raw, moved, heredocs, opened, piped) for raw, heredocs, opened, piped in raw_segments
                for moved in dict.fromkeys((raw, redirects_last(raw)))]
    seen = set()  # the code both readings nest is scanned once
    for raw, moved, heredocs, opened, piped in readings:
        tokens, deg = _tokenize(moved)
        if moved is raw and tokens and STDIN_REDIRECT_RE.match(tokens[0]) and redirects_last(raw) != raw:
            continue  # `> f cmd` starts with no command: only the other reading names one
        degraded = degraded or deg
        seg, nested, exports = _build_segment(
            raw, tokens, heredocs, running_env, depth, deg,
        )
        seg.opened = opened
        seg.piped = piped
        segments.append(seg)
        level.append(seg)
        assigns.update(seg.env)
        # exports outlive their segment; an inline prefix does not.
        running_env.update(exports)
        if depth < MAX_DEPTH:
            for inner in nested:
                key = (raw, inner, tuple(sorted(seg.env.items())))
                if key in seen:
                    continue
                seen.add(key)
                # `DATABASE_URL=… sh -c '<launch>'` really does hand the prefix
                # to the inner command, so the inner scan inherits seg.env.
                view, deg2, trunc2 = recurse(inner, seg.env)
                code_view += "\n" + view
                degraded = degraded or deg2
                truncated = truncated or trunc2
        elif nested:
            truncated = True

    # Backlog 266 / 241: a shell that reads its program on stdin runs the heredoc bodies and
    # here-strings it is fed, so they are scanned as code, with the reader's environment.
    # Every body of the line counts, because _split_segments hands each body to the LAST
    # segment of its line whoever opened it (`bash <<EOF; echo x` gives the body to echo,
    # `cat <<EOF | sh` to sh). A body no shell reads stays data (`cat > f <<'EOF'`).
    fed = {}  # body -> the environment of the first shell that reads it
    # No substitution, and not inside one: a command in it may start the file, or stand around it.
    text_is_data = depth == 0 and not inners and _text_is_data(segments)
    for seg in level:
        seg.text_is_data = text_is_data
        if stdin_program(seg)[0]:
            # Every here-string and heredoc on the line: a pipe can carry one to the
            # shell from another segment (`cat <<<'…' | sh`).
            for body in [x for g in level for x in _strip_redirects(
                    list(g.payload or ()) + list(g.argv)
            )[1] + list(g.heredocs)]:
                fed.setdefault(body, seg.env)
    if fed and depth < MAX_DEPTH:
        for body, body_env in fed.items():
            view, deg2, trunc2 = recurse(body, body_env)
            code_view += "\n" + view
            degraded = degraded or deg2
            truncated = truncated or trunc2
    elif fed:
        truncated = True

    if depth < MAX_DEPTH:
        for inner in inners:
            view, deg2, trunc2 = recurse(inner, running_env)
            code_view += "\n" + view
            degraded = degraded or deg2
            truncated = truncated or trunc2
    elif inners:
        truncated = True

    result = Scan(segments, assigns, code_view, degraded, truncated)
    if depth == 0 and _STRIP_COMMENTS and "#" in command_line and not _PLAIN_COMMENTS.match(original):
        # FAIL CLOSED ON THE COMMENT STRIPPER, AS A PROPERTY OF scan(). The stripper is a
        # parser of its own (it decides where a "#" starts a comment), it is shared by every
        # consumer, and a slip in it hides a command from all of them. Round 5 kept the
        # comment-free reading inside launches(), which covered the two launcher hooks and
        # left pre-bash-safety.sh - which walks scan.segments directly - covered by nothing:
        # `echo ${x:- #}; <destructive>` and `cat <(true)# ; <destructive>` ran in bash and zsh
        # and were allowed. So the second reading is merged here: whoever iterates
        # scan.segments or reads scan.code_view gets it without opting in.
        # A segment that merely BEGINS with "#" is the comment itself and is not merged;
        # the cost is that a comment's text can now be judged (refusal, never silence).
        _STRIP_COMMENTS = False
        try:
            alt = scan(command_line, 0, env)
        finally:
            _STRIP_COMMENTS = True
        have = set(sg.raw for sg in result.segments)
        extra = [sg for sg in alt.segments
                 if sg.raw not in have and not sg.raw.lstrip().startswith("#")]
        result.alt_only = extra
        result.segments = list(result.segments) + extra
        if alt.code_view != result.code_view:
            result.code_view = result.code_view + "\n" + alt.code_view
        result.degraded = result.degraded or alt.degraded
        result.truncated = result.truncated or alt.truncated
    if depth == 0 and not _NAIVE_JOIN and _STRIP_COMMENTS and not _ANSI_ALT and "\\\n" in original:
        # F2/F3, round 2 of #1294: join_continuations() is a lexer of its own (quotes one
        # level deep, its own idea of where a comment starts), and any slip in it hides a
        # command split by a continuation. So a SECOND reading removes every
        # backslash-newline with no lexing at all, and both readings are judged. Merged
        # like the two readings below: it can add segments, never remove one.
        _NAIVE_JOIN = True
        try:
            _merge(result, scan(original.replace("\\\n", ""), 0, env))
        finally:
            _NAIVE_JOIN = False
    bare = original if depth else _math_quotes_off(original)
    if bare != original:
        _merge(result, scan(bare, 0, env))
    closed = _CLOSED_PATTERN_RE
    if any("}" in m[0][:-1] for m in closed.finditer(command_line)):
        _CLOSED_PATTERN_RE = re.compile("(?!)")
        try:
            # `zsh -c` runs nothing of a text that ends in an open quote. Asked only when shlex can tell:
            # no `$( )`, backtick or `$'…'`, and no quote in a `${ }` but one last pattern (`${v%'"}'}`).
            rest = re.sub(r"""\$\{[^}'"]*'[^']*'\}""", "", command_line)
            if depth or re.search(r"""`|\$['(]|\\\s*\Z""", command_line) or re.search(r"""\$\{[^}]*["']""", rest) or not any(
                _tokenize(s[0])[1] for s in _split_segments(command_line)[0]
            ):
                _merge(result, scan(command_line, depth, env))
        finally:
            _CLOSED_PATTERN_RE = closed
    flat = _flat_defaults(command_line)
    if flat != command_line:
        # This reading is the right one, so its order counts: `cd /` in front of `rm -rf *`.
        first = scan(flat, depth, env)
        _merge(first, result)
        result = first
    # Twice: a quote in the text of a heredoc shifts the first, a `<<` that opens none the second.
    for ansi in () if _ANSI_ALT else dict.fromkeys((_ansi_c_alt(command_line), _ansi_c_alt(command_line, True))):
        if ansi is None:
            continue
        # SR-H-25: bash's reading of `$'...'` is merged like the comment-keeping one
        # above, so it can add segments to judge and never removes one.
        _ANSI_ALT = True
        try:
            alt = scan(ansi, depth, env)
        finally:
            _ANSI_ALT = False
        _merge(result, alt)
    return result


def _merge(result, alt):
    """Add the segments only `alt` has; a segment that merely begins with "#" is a comment."""
    have = set(sg.raw for sg in result.segments)
    result.segments = list(result.segments) + [
        sg for sg in alt.segments
        if sg.raw not in have and not sg.raw.lstrip().startswith("#")]
    if alt.code_view != result.code_view:
        result.code_view = result.code_view + "\n" + alt.code_view
    result.degraded = result.degraded or alt.degraded
    result.truncated = result.truncated or alt.truncated


# ── the shared "is this a dev-server launch" predicate ────────────────────────
# Same surface the two launcher hooks matched with their shared LAUNCHER regex —
# nest start / vite / pnpm|npm|yarn|turbo dev / node ... dist/main — but decided
# on the COMMAND WORD instead of on a substring.
PKG_RUNNERS = {"pnpm", "npm", "yarn", "turbo", "bun"}
# Package-manager subcommands that are definitely not "run a script".
PKG_NON_RUN = {
    "add", "remove", "rm", "install", "i", "update", "up", "why", "list", "ls",
    "audit", "publish", "store", "config", "link", "unlink", "init", "create",
    "licenses", "outdated", "pack", "prune", "rebuild", "root", "setup", "test",
    "build", "lint", "typecheck", "format",
}
# ...and it is consulted ONLY for PKG_QUERY_RUNNERS. For `turbo` the operand of
# any subcommand is itself a TASK NAME — measured on turbo 2.11.7,
# `turbo why dev` runs the `why` task AND the `dev` task — so "the first
# positional is a subcommand, the rest are inert selectors" is simply false for
# it, and `yarn` 1.22.22 falls through to `yarn run <script>` for most of these
# names. See PKG_QUERY_RUNNERS.
PKG_QUERY_RUNNERS = {"pnpm", "npm"}

# ── the ONE narrow grant of confidence to a package runner (2026-10-21) ───────
# WHY A SEPARATE, SMALLER TABLE THAN PKG_NON_RUN. `pnpm why vite` was refused
# (four times on 2026-10-21, in four shapes), and the refusal text claimed the
# hook "only looks at the command in launcher position". It did not: `pnpm` is
# absent from UNDERSTOOD, so the segment is UNCERTAIN, so readings() re-reads it
# from every position and one of those readings is `vite`. PKG_NON_RUN — which
# has held `why`, `ls`, `audit`, `outdated` all along — was never consulted,
# because confidence is decided BEFORE the launcher predicate runs.
#
# THE ROUTE NOT TAKEN, and why. The obvious repair is to put pnpm/npm/yarn into
# UNDERSTOOD. That is the round-3 mistake with a new name: membership there is
# not a hint, it sets confident=True and short-circuits readings() ENTIRELY, and
# the list leaked once already for promising "does not execute its argument"
# while holding `tar`, `rsync`, `ssh`, `nc`, `psql`, `git`. A package runner
# executes its argument too (`exec`, `dlx`, `x`, and `run <script>` where the
# script launches), so blanket confidence would make the guard only as good as
# an enumeration of every route from a runner to a launcher — and a gap there is
# a false negative, which costs the owner's database (PR #485, 2026-08-05: an
# API on :3000 against the live DB for two minutes).
#
# So the grant is decided from the COMPLETE argument vector and fails closed on
# the first token it does not recognise. Not from the subcommand name: a name is
# not a behaviour, and two findings proved it in one review round —
#
#   `npm version` / `pnpm version` sounds like a query and is not one. It
#   rewrites package.json, commits, tags, and RUNS the project's `preversion`,
#   `version` and `postversion` scripts — the exec surface this design exists to
#   refuse, reached through a door marked "tell me the version".
#
#   `pnpm audit` IS a query; `npm audit fix` and `pnpm audit --fix` rewrite the
#   lockfile and can trigger an install. Same subcommand name, both behaviours.
#
# THE CRITERION, so that adding a subcommand is a test rather than an intuition.
# A subcommand earns a place here only if ALL FOUR hold, each checked against
# that subcommand's own `--help`, not against what its name suggests:
#   1. it cannot run project-defined code (no lifecycle script, no `exec`-alike);
#   2. it does not write package.json, the lockfile, or node_modules;
#   3. it cannot trigger an install or a fetch of anything that then runs;
#   4. its operands are inert selectors (package names / search terms), not
#      verbs that change what it does.
# `version` fails 1 and 2. `audit` passes all four only with an empty operand
# list, which is why its entry below admits no operands and no extra flags.
#
# The grant also requires the whole option region, before AND after the
# subcommand, to be inside the grammar below. ONE unrecognised token — a flag
# like `--fix` or `-c`, a verb like `fix`, anything a future release adds — and
# the segment stays UNCERTAIN and goes through readings() exactly as before.
#
# AND THE GRANT IS KEYED ON PKG_QUERY_RUNNERS, NOT PKG_RUNNERS (SR-M-1). The
# criterion below was checked against pnpm and npm; it was keyed on all five
# runners, which asserted of `turbo`, `yarn` and `bun` something nobody had
# verified — and for two of them it is false. Measured: `turbo why dev` runs the
# `why` task and the `dev` task (turbo 2.11.7), so for turbo criteria 1 and 4
# fail outright; `yarn` 1.22.22 falls through to `yarn run <script>` for 7 of the
# 15 names. Sixteen `turbo|yarn <granted> dev` shapes flipped BLOCK -> ALLOW.
#
# They were inert only because turbo.json happens to define none of the fifteen
# and no manifest script collides — i.e. the gate was CORRECT ONLY BECAUSE OF
# FACTS IT DOES NOT READ. Add a turbo task named `info`, or a script named `ls`,
# and the guard goes quiet with nothing to notice; and since the grant sets
# confident=True, readings() is disabled on that segment too, so the fallback is
# gone as well. turbo/yarn/bun therefore stay UNCERTAIN and are re-read.
#
# Operand policy per subcommand: "pkgs" = inert selectors are allowed;
# "none" = the bare form only; a frozenset = exactly those literal words.
PKG_QUERY_SPEC = {
    "why": "pkgs",
    "ls": "pkgs",
    "list": "pkgs",
    "info": "pkgs",
    "view": "pkgs",
    "search": "pkgs",
    "outdated": "pkgs",
    "help": "pkgs",
    "licenses": frozenset({"list"}),   # `pnpm licenses list`
    "audit": "none",                   # bare only: `fix` / `--fix` write
    "whoami": "none",
    "ping": "none",
    "doctor": "none",
    "root": "none",
    "bin": "none",
}
PKG_READONLY_SUBCMDS = frozenset(PKG_QUERY_SPEC)
# WHY BOTH TABLES EXIST, since they overlap on 7 of 15 names and the launcher
# predicate consults them with `or`. They answer different questions and only one
# of them gates confidence:
#   PKG_NON_RUN       — "this subcommand does not run a package script". Older,
#                       wider, used ONLY by is_dev_server_launch, and NOT
#                       sufficient for a grant: `version` and `audit fix` are
#                       non-run in that loose sense and still execute things.
#   PKG_QUERY_SPEC    — "this subcommand is a vetted print-and-exit query, with
#                       its operand policy". The ONLY table that grants
#                       confidence, and the only one with a stated criterion.
# The overlap is therefore not duplication to be collapsed: shrinking PKG_NON_RUN
# to the query set would make the predicate refuse `pnpm install`, and widening
# the query set to PKG_NON_RUN is the hole SR-M-1 and CR-H-1 were about.
# The grant and the launcher predicate must be keyed on the SAME runner set, or a
# segment could be trusted by one and judged by the other.
assert PKG_QUERY_RUNNERS <= PKG_RUNNERS, "a query runner must be a known runner"
assert not ({"turbo", "yarn", "bun"} & PKG_QUERY_RUNNERS), (
    "turbo/yarn operands are task or script names, not inert selectors")
# Flags of the runners themselves, as a COMPLETE grammar for the option region
# in front of the subcommand. Unknown flag -> no grant (see above).
PKG_BOOL_FLAGS = {
    "-r", "--recursive", "--silent", "-s", "--prod", "-P", "--dev", "-D",
    "--no-color", "--json", "--long", "--parseable", "--global", "-g",
    "--offline", "--prefer-offline", "--frozen-lockfile",
    "--workspace-root", "--stream", "--aggregate-output", "--help", "-h",
    "--version", "-v", "--depth", "--workspaces", "-ws",
}
# `--depth` is BOOLEAN here on purpose, although `pnpm list --depth 2` really
# does take a value AFTER the subcommand. Its grammar is position-dependent, and
# of the two readings only this one fails closed: as a boolean, a `--depth 2`
# written BEFORE the subcommand leaves `2` in subcommand position, which is in no
# query table, so the grant is refused. As a value flag it would swallow the next
# token — `pnpm --depth vite ls` would read as a granted `ls`. Fail closed on the
# ambiguous position; `pnpm ls --depth 2 <pkg>` still grants, because there the
# flag follows the subcommand and `2` is just another inert operand.
# NOT "-r": for pnpm it is --recursive and takes no value, so listing it made the script name
# after it (`pnpm -r dev`) vanish as its "value" (SR-H-14). `-r` as node --require is
# NODE_VALUE_FLAGS below, which is a different table on purpose.
PKG_VALUE_FLAGS = {"--filter", "-F", "-C", "--dir", "--workspace"}

# ── ONE value-flag grammar per runner, for BOTH consumers (CR-H-1, CR-M-4) ────
# `-w` is the finding that forced this. It is BOOLEAN for pnpm (`--workspace-root`)
# and VALUE-TAKING for npm (`--workspace <name>`) — the same token, two grammars,
# which is exactly the shape of the round-2 lesson about one global VALUE_FLAGS
# set turning `env -i pnpm dev` into "run `dev`". Measured: `npm -w info start`
# was refused on base and allowed on head, and real npm 10.7.0 ran the `start`
# script in a workspace named `info`. Reachable only when a workspace is named
# like a granted subcommand — i.e. correct only because of a fact the guard does
# not read, which is the same reasoning that narrowed turbo and yarn out.
#
# AND THERE WAS A SECOND TABLE. The grant read `PKG_VALUE_FLAGS |
# PKG_QUERY_VALUE_FLAGS` while the launcher predicate read `PKG_VALUE_FLAGS`, so
# two readings answered one question and the stricter one happened to cover the
# gap. Two grammars for one question is how the next `-w` arrives, so there is
# now ONE accessor and both consumers call it.
_PKG_VALUE_FLAGS_BY_RUNNER = {
    "npm": PKG_VALUE_FLAGS | {"-w", "--prefix", "--loglevel", "--registry",
                              "--omit", "--include"},
    "pnpm": PKG_VALUE_FLAGS | {"--loglevel", "--registry", "--reporter"},
}


def pkg_value_flags(name):
    """The authoritative value-flag set for a package runner.

    Runners with no entry (turbo, yarn, bun) keep the shared base: they never
    receive the query grant anyway, so widening their grammar would only change
    the launcher predicate's reading for no gain.
    """
    return _PKG_VALUE_FLAGS_BY_RUNNER.get(name, PKG_VALUE_FLAGS)
# Scripts that boot a server. `start` is `node dist/main` for the api and `vite preview`
# for the web app - both listen on the owner live default ports - and ci.yml
# and sw-smoke.spec.ts both boot the api that way, so an agent mirroring CI would otherwise
# get no pin at all (SR-H-14).
DEV_SCRIPT_RE = re.compile(r"^(dev|start|preview)(:[A-Za-z0-9_.-]+)?$")
NODE_VALUE_FLAGS = {
    "-e", "--eval", "-p", "--print", "-r", "--require", "--import",
    "--experimental-loader", "--loader", "--conditions", "--max-old-space-size",
}
DIST_MAIN_RE = re.compile(r"(^|/)dist/main(\.[cm]?js)?$")

# The old coarse regex, kept for ONE purpose: deciding a DYNAMIC command word
# (`$(echo pnpm) dev`) conservatively. Never used to decide a resolvable one.
LEGACY_LAUNCHER_RE = re.compile(
    r"(^|[/\s])nest(\.js)?\s+start"
    r"|(^|[/\s])vite(\s|$)"
    r"|(^|\s)(pnpm|npm|yarn|turbo)(\s+(-\S+|--filter\s+\S+|run))*\s+dev(:start)?(\s|$)"
    r"|node\s[^;|&]*dist/main"
)


def is_dev_server_launch(seg):
    """Return a human label if this segment actually boots a dev server."""
    name = seg.name

    if seg.dynamic:
        # Command word behind a substitution/variable (`$(echo pnpm) dev`,
        # `$RUNNER dev`). Nothing here can resolve it, so decide conservatively:
        # the old coarse test on this segment, PLUS "an argument that looks like
        # a dev script / the built API". Strictly wider than the pre-narrowing
        # behaviour, so a dynamic launcher cannot become an allow.
        if LEGACY_LAUNCHER_RE.search(seg.raw):
            return "dynamic command"
        for tok in seg.positionals():
            if DEV_SCRIPT_RE.match(tok) or DIST_MAIN_RE.search(tok):
                return "dynamic command (%s)" % tok
        return None

    if name == "vite":
        return "vite"

    if name in ("nest", "nest.js"):
        pos = seg.positionals()
        if pos and pos[0] == "start":
            return "nest start"
        return None

    if name in PKG_RUNNERS:
        pos = seg.positionals(pkg_value_flags(name))   # same accessor (CR-M-4)
        if not pos:
            return None
        if pos[0] in ("exec", "dlx", "x"):  # NOT run-script: it is an alias of run
            # `pnpm exec vite` — the real command follows.
            inner = pos[1:]
            if inner and os.path.basename(inner[0]) == "vite":
                return "%s exec vite" % name
            return None
        # "The first positional is a subcommand and the rest are inert" holds
        # only for PKG_QUERY_RUNNERS. For turbo every operand is a task name
        # (`turbo why dev` runs BOTH tasks, measured on 2.11.7) and yarn falls
        # through to `yarn run <script>`, so for them nothing is skipped and the
        # dev-script sweep below sees the whole positional list (SR-M-1).
        if name in PKG_QUERY_RUNNERS and (
                pos[0] in PKG_NON_RUN or pos[0] in PKG_READONLY_SUBCMDS):
            return None
        for tok in pos:
            if DEV_SCRIPT_RE.match(tok):
                return "%s %s" % (name, tok)
        return None

    if name == "node":
        pos = seg.positionals(NODE_VALUE_FLAGS)
        # Only the SCRIPT argument counts. `node -e "...dist/main..."` prints a
        # string; it does not boot the API.
        if pos and DIST_MAIN_RE.search(pos[0]):
            return "node %s" % pos[0]
        return None

    return None


def launches(scan_result):
    """[(Segment, label)] for every segment that boots a dev server.

    An uncertain segment contributes its readings() instead of itself, so the
    returned Segment is the one that carries the launch — its `.wrappers` and
    `.env` are the ones the caller must judge (the TTL gate asks whether the
    LAUNCHING segment was wrapped; the live-db guard asks what environment the
    LAUNCHING segment gets).

    Only the first hit in a segment is judged, so a reading of a spelled name comes
    last. An argument `pnpm.cmd` must not take the place of the launch after it.
    """
    out = []
    alt_raws = set(sg.raw for sg in getattr(scan_result, "alt_only", ()))
    for seg in scan_result.segments:
        for cand in [seg] + readings(seg, spelled=False) + readings(seg):
            label = is_dev_server_launch(cand)
            if label:
                if not seg.confident:
                    label = "%s — %s" % (label, seg.why)
                if seg.raw in alt_raws:
                    label = "%s [comment-free reading]" % label
                out.append((cand, label))
                break
    return out


_GLOB_UNIVERSE = []


def _glob_universe():
    """Every command name some consumer judges by name: what a glob command word is read as."""
    if not _GLOB_UNIVERSE:
        _GLOB_UNIVERSE.append(frozenset(
            UNDERSTOOD | STDIN_SHELLS | STDIN_SHELL_STARTERS | CODE_CAPABLE | PKG_RUNNERS
            | set(WRAPPER_SPEC) | {"vite", "nest", "node", "eval", "exec", "source", "rm",
                                   "rmdir", "git", "dropdb", "psql", "watch"}))
    return _GLOB_UNIVERSE[0]
