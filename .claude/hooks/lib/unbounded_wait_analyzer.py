# The analyzer of pre-bash-unbounded-wait.sh (pre:bash:unbounded-wait).
# Run by that hook as a file, with the hook payload (JSON) in HOOK_INPUT. Exit 0 = allow,
# 2 with the decision JSON on stdout = block; anything else is a crash, which the hook allows.
import functools, json, os, re, shlex, sys

# The refusal text is not ASCII. Without this line a locale that is not UTF-8 (the default on
# Windows) crashes the print, and the hook allows the wait.
sys.stdout.reconfigure(encoding="utf-8")

try:
    payload = json.loads(os.environ.get("HOOK_INPUT", ""))
    cmd = payload.get("tool_input", {}).get("command", "")
except Exception:
    sys.exit(0)
if not isinstance(cmd, str) or not cmd.strip():
    sys.exit(0)


class ParseError(Exception):
    pass


# ---- lexer -----------------------------------------------------------------
OPS = sorted(
    ["&&", "||", "|&", ";;&", ";;", ";&", "<<<", "<<-", "<<", ">>", ">&", "<&",
     "&>>", "&>", ">|", "<>", ";", "&", "|", "(", ")", "<", ">"],
    key=len, reverse=True,
)
REDIR = {"<<<", "<<-", "<<", ">>", ">&", "<&", "&>>", "&>", ">|", "<>", "<", ">"}
INPUT_REDIR = {"<<<", "<<-", "<<", "<&", "<>", "<"}


def skip_single(s, i, ansi_c=False):
    # $'…' knows a backslash escape, '…' does not
    body = r"(?:[^'\\]|\\.)*'" if ansi_c else r"[^']*'"
    m = re.compile(body, re.S).match(s, i + 1)
    if not m:
        raise ParseError("unterminated '")
    return m.end()


def skip_backtick(s, i):
    j = i + 1
    while j < len(s):
        if s[j] == "\\":
            j += 2
            continue
        if s[j] == "`":
            return j + 1
        j += 1
    raise ParseError("unterminated `")


def skip_double(s, i):
    j = i + 1
    while j < len(s):
        c = s[j]
        if c == "\\":
            j += 2
            continue
        if c == '"':
            return j + 1
        if s.startswith(("$(", "${"), j):
            j = skip_expansion(s, j, True)
            continue
        if c == "`":
            j = skip_backtick(s, j)
            continue
        j += 1
    raise ParseError('unterminated "')


SUBSTITUTIONS = []  # (start, end) of the text of each `$(…)` that lex() has passed

# `"${v%…}"` and the like: in bash a ' inside this pattern quotes, in zsh it is a plain
# character. PATTERN_QUOTES picks the reading; the command is analysed in both.
PATTERN_OP = re.compile(r"\{!?(?:\w+|[@*?$!-])(?:\[[^]]*\])?[%#/^,]")


def skip_expansion(s, i, in_double=False):
    if s[i + 1] == "(":
        return skip_commands(s, i + 1)
    return skip_balanced(s, i + 1, "{", "}", in_double)


def skip_commands(s, i):
    # `$(…)`, `arr=(…)`: a # comment and a heredoc body in it are no quotes. `$((1<<2))` has neither.
    end = arithmetic_end(s, i, PATTERN_QUOTES)
    if not end:
        end = command_end(s, i + 1, PATTERN_QUOTES)
        if end and s[i - 1:i] == "$":
            SUBSTITUTIONS.append((i + 1, end - 1))
    return end or skip_balanced(s, i, "(", ")")


@functools.lru_cache(maxsize=None)
def command_end(s, i, _pattern_quotes):
    try:
        return lex(s, i, True)
    except ParseError:
        return 0


def skip_balanced(s, i, op, cl, in_double=False):
    single = not in_double or (PATTERN_QUOTES and PATTERN_OP.match(s, i))
    depth = 0
    j = i
    while j < len(s):
        c = s[j]
        if c == "\\":
            j += 2
            continue
        if s.startswith("$$", j):  # the process id: no `$` is left for a quote behind it
            j += 2
            continue
        if single and s.startswith("$'", j):
            j = skip_single(s, j + 1, True)
            continue
        if c == "'" and single:
            j = skip_single(s, j)
            continue
        if c == '"':
            j = skip_double(s, j)
            continue
        if c == "`":
            j = skip_backtick(s, j)
            continue
        if s.startswith(("$(", "${"), j):
            j = skip_expansion(s, j, in_double)
            continue
        if c == op and (op == "(" or j == i):  # a { inside ${…} is a character
            depth += 1
        elif c == cl:
            depth -= 1
            if depth == 0:
                return j + 1
        j += 1
    raise ParseError("unbalanced " + op)


def read_word(s, i):
    j = i
    while j < len(s):
        c = s[j]
        if c in " \t\r\n;&|<>)":
            break
        if c == "(":
            # `arr=(a b)` — the parenthesised list belongs to the assignment
            if j > i and s[j - 1] == "=":
                j = skip_commands(s, j)
                continue
            break
        if c == "\\":
            j += 2
            continue
        if s.startswith("$$", j):
            j += 2
            continue
        if s.startswith("$'", j):
            j = skip_single(s, j + 1, True)
            continue
        if c == "'":
            j = skip_single(s, j)
            continue
        if c == '"':
            j = skip_double(s, j)
            continue
        if c == "`":
            j = skip_backtick(s, j)
            continue
        if s.startswith(("$(", "${"), j):
            j = skip_expansion(s, j)
            continue
        j += 1
    return j


def unquote(word):
    try:
        parts = shlex.split(word)
    except ValueError:
        return word
    return parts[0] if len(parts) == 1 else word


BEFORE_COMMAND = {"do", "then", "else", "elif", "if", "while", "until", "{", "!", "time"}


@functools.lru_cache(maxsize=None)
def arithmetic_end(s, i, _pattern_quotes):
    """The place behind the `))` when a `((` at i opens arithmetic, as bash decides it; else 0."""
    if not s.startswith("((", i):
        return 0
    try:
        e = skip_balanced(s, i + 1, "(", ")")
    except ParseError:
        return 0
    return e + 1 if s.startswith(")", e) else 0


def lex(s, i=0, nested=False):
    """The tokens of s; nested: the place behind the `)` that closes what was open at i."""
    depth = 0
    cases = []  # the open `case` commands: "word", "pattern", "(pattern" or "branch"
    cmdpos = True
    arithmetic = 0  # up to here `<<` is a shift
    toks = []  # (kind, text, start, end)
    pending_heredocs = []  # (delimiter, strip_tabs)
    expect_delim = None
    n = len(s)
    while i < n:
        c = s[i]
        if c in " \t\r":
            i += 1
            continue
        if c == "\\" and i + 1 < n and s[i + 1] == "\n":
            i += 2
            continue
        if c == "\n":
            toks.append(("op", "\n", i, i + 1))
            i += 1
            cmdpos = True
            # heredoc bodies start on the line after their operator; skip them
            for delim, strip in pending_heredocs:
                while i < n:
                    e = s.find("\n", i)
                    line = s[i:] if e < 0 else s[i:e]
                    i = n if e < 0 else e + 1
                    if (line.lstrip("\t") if strip else line) == delim:
                        break
            pending_heredocs = []
            continue
        if c == "#":
            e = s.find("\n", i)
            i = n if e < 0 else e
            continue
        op = next((o for o in OPS if s.startswith(o, i)), None)
        if op:
            toks.append(("op", op, i, i + len(op)))
            cmdpos = op not in REDIR
            if i >= arithmetic:
                arithmetic = arithmetic_end(s, i, PATTERN_QUOTES)
            state = cases[-1] if cases else ""
            if "pattern" in state and op == "(":
                cases[-1] = "(pattern"
            elif "pattern" in state and op == ")":
                # `a)`, `(a) `; zsh knows `(a|b)*)` too
                cases[-1] = "pattern" if state == "(pattern" and not s[i + 1:i + 2].isspace() else "branch"
            else:
                depth += {"(": 1, ")": -1}.get(op, 0)
            if cases and op in (";;", ";&", ";;&"):
                cases[-1] = "pattern"
            if nested and depth < 0:
                return i + 1
            if op in ("<<", "<<-") and i >= arithmetic:
                expect_delim = op == "<<-"
            i += len(op)
            continue
        j = read_word(s, i)
        if j == i:  # defensive: never loop in place
            j = i + 1
        word = s[i:j]
        if cmdpos and word == "case" and "pattern" not in cases[-1:]:
            cases.append("word")
        elif cases[-1:] == ["word"] and word == "in":
            cases[-1] = "pattern"
        elif cases and cmdpos and word == "esac" and toks[-1][1] not in ("|", "("):
            cases.pop()
        cmdpos = cases[-1:] == ["pattern"] and word == "in" or cmdpos and word in BEFORE_COMMAND
        toks.append(("w", word, i, j))
        if expect_delim is not None:
            # `<<EOF` before a CRLF: the shell takes the CR into the delimiter
            pending_heredocs.append((unquote(word) + "\r" * (s[j : j + 1] == "\r"), expect_delim))
            expect_delim = None
        i = j
    if nested:
        raise ParseError("unbalanced (")
    return toks


# ---- walk: keywords and simple commands, in order -------------------------
KEYWORDS = {"while", "until", "for", "select", "do", "done", "if", "then",
            "else", "elif", "fi", "case", "esac", "{", "}", "!", "time", "in"}
ASSIGN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*(\[[^]]*\])?\+?=")


class Cmd:
    def __init__(self, name, start, piped):
        self.name = name
        self.args = []
        self.redirs = []
        self.start = start
        self.end = start
        self.piped = piped


def walk(toks):
    events = []
    cur = None
    cmdpos = True
    piped = False
    want_target = False
    for_header = False
    case_state = None  # None | "header" | "pattern"

    def finish():
        nonlocal cur
        if cur is not None:
            events.append(("cmd", cur))
            cur = None

    for kind, text, st, en in toks:
        if kind == "op":
            if text in REDIR:
                if cur is not None:
                    # `2>&1`, `0<f`: a digit glued to the operator is its fd,
                    # not an operand of the command
                    if cur.args and cur.args[-1].isdigit() and cur.end == st:
                        cur.args.pop()
                    cur.redirs.append(text)
                want_target = True
                continue
            finish()
            if text in (";;", ";&", ";;&"):
                case_state = "pattern"
            elif text == ")" and case_state == "pattern":
                case_state = None
            if text in ("|", "|&"):
                piped = True
            elif text != "(":
                piped = False
            cmdpos = True
            continue

        if want_target:
            want_target = False
            continue
        if for_header:
            if text == "do":
                for_header = False
                events.append(("kw", "do", st, en))
                cmdpos = True
            continue
        if case_state == "header":
            if text == "in":
                case_state = "pattern"
            continue
        if case_state == "pattern":
            if text == "esac":
                events.append(("kw", "esac", st, en))
                case_state = None
                cmdpos = False
            continue
        if cur is None and cmdpos:
            if text in KEYWORDS:
                events.append(("kw", text, st, en))
                if text in ("for", "select"):
                    for_header = True
                elif text == "case":
                    case_state = "header"
                elif text in ("done", "fi", "esac", "}"):
                    cmdpos = False
                continue
            if ASSIGN.match(text):
                continue
            cur = Cmd(text, st, piped)
            cur.end = en
            piped = False
            cmdpos = False
            continue
        if cur is not None:
            cur.args.append(text)
            cur.end = en
    finish()
    return events


# ---- effective command name (behind wrappers) ------------------------------
PLAIN_WRAPPERS = {"nohup", "nice", "command", "builtin", "exec", "setsid",
                  "stdbuf", "env", "sudo", "caffeinate"}
TIMEOUT_WRAPPERS = {"timeout", "gtimeout"}


def effective(c):
    """(name, args, under_timeout) for a command, looking through wrappers."""
    words = [unquote(c.name)] + [unquote(a) for a in c.args]
    under_timeout = False
    for _ in range(4):
        while words and ASSIGN.match(words[0]):
            words.pop(0)
        if not words:
            return "", [], under_timeout
        base = os.path.basename(words[0])
        if base in TIMEOUT_WRAPPERS:
            words.pop(0)
            while words and words[0].startswith("-"):
                flag = words.pop(0)
                if flag in ("-s", "-k", "--signal", "--kill-after") and words:
                    words.pop(0)
            if words and re.match(r"^[0-9.]+[smhd]?$", words[0]):
                words.pop(0)
                under_timeout = True
            continue
        if base in PLAIN_WRAPPERS:
            words.pop(0)
            while words and (words[0].startswith("-") or ASSIGN.match(words[0])):
                words.pop(0)
            continue
        break
    if not words:
        return "", [], under_timeout
    return os.path.basename(words[0]), words[1:], under_timeout


# ---- loop reconstruction ---------------------------------------------------
def loops_of(events):
    loops, stack = [], []
    for ev in events:
        if ev[0] == "kw":
            _, kw, st, en = ev
            if kw in ("while", "until"):
                stack.append({"kind": kw, "start": st, "cond_start": en,
                              "state": "cond", "cond": [], "body": []})
            elif kw in ("for", "select"):
                stack.append({"kind": "for", "start": st, "cond_start": en,
                              "state": "cond", "cond": [], "body": []})
            elif kw == "do" and stack and stack[-1]["state"] == "cond":
                stack[-1]["state"] = "body"
                stack[-1]["cond_end"] = st
                stack[-1]["body_start"] = en
            elif kw == "done" and stack and stack[-1]["state"] == "body":
                L = stack.pop()
                L["body_end"] = st
                L["end"] = en
                loops.append(L)
        else:
            for L in stack:
                L[L["state"]].append(ev[1])
    return loops


DEADLINE_RE = re.compile(r"\b(EPOCH)?SECONDS\b|\bdate\s+(-u\s+)?['\"]?\+%s")
COUNTER_RES = [
    re.compile(r"\b([A-Za-z_]\w*)(?:\+\+|--)(?![\w-])"),
    re.compile(r"(?<![\w+])\+\+([A-Za-z_]\w*)"),
    re.compile(r"\b([A-Za-z_]\w*)\s*[-+]=\s*[\$\w]"),
    re.compile(r"\b([A-Za-z_]\w*)=\$\(\(\s*\$?\{?\1\}?\s*[-+]"),
    re.compile(r"\b([A-Za-z_]\w*)\s*=\s*\$?\{?\1\}?\s*[-+]\s*\d"),
    re.compile(r"\b([A-Za-z_]\w*)=(?:\$\(|`)\s*expr\s+\$\{?\1\}?\s*[-+]"),
]
TASK_FILE_RE = re.compile(r"/tasks/[^\s'\"/;|&()]+\.(status|exit)\b")
FOLLOW_FLAG = re.compile(r"^(-[A-Za-z0-9]*[fF][A-Za-z0-9]*|--follow(=.*)?)$")


def has_word(var, text):
    return re.search(r"(?<![\w-])\$?\{?" + re.escape(var) + r"\b", text) is not None


# ---- bounds: a deadline or counter must GATE an exit, not merely appear -----
# The first version accepted "`$SECONDS` somewhere in the body" plus "`break`
# somewhere in the body" as a bound. CR-M-1 on PR #719 reproduced two loops that
# wait for ever and passed:
#     while true; do echo "elapsed=$SECONDS"; if [ -f X ]; then break; fi; sleep 5; done
#     n=0; while true; do n=$((n+1)); echo "poll #$n"; if [ -f X ]; then break; fi; sleep 5; done
# The deadline/counter is only LOGGED there; the exit depends on X alone. Now a
# bound counts only where it decides something: in the loop condition, or in the
# guard of a `break`/`exit`/`return` — the `&&`/`||` list in front of it plus the
# conditions of every `if`/`elif` around it.
SEP_OPS = {";", "\n", "&", ";;", ";&", ";;&", "(", ")"}


def exit_guards(toks, s, lo, hi):
    """Guard text for every break/exit/return whose token lies in [lo, hi)."""
    guards = []
    if_stack = []
    case_stack = []
    case_start = None
    cond_start = None
    list_start = lo
    cmdpos = True
    want_target = False
    for kind, text, st, en in toks:
        if st < lo or en > hi:
            continue
        if kind == "op":
            if text in REDIR:
                want_target = True
                continue
            if text in SEP_OPS:
                list_start = en
            cmdpos = True
            continue
        if want_target:
            want_target = False
            continue
        if not cmdpos:
            continue
        if text in ("if", "elif"):
            if text == "elif" and if_stack:
                if_stack.pop()
            cond_start = list_start = en
            continue
        if text == "then":
            if cond_start is not None:
                if_stack.append(s[cond_start:st])
                cond_start = None
            list_start = en
            continue
        if text == "fi":
            if if_stack:
                if_stack.pop()
            list_start = en
            cmdpos = False
            continue
        if text in ("else", "do", "done", "{", "}", "while", "until"):
            list_start = en
            continue
        if text in ("!", "time"):
            continue
        # `case "$(date +%s)" in …) break;; esac` — the subject is the guard
        if text == "case":
            case_start = en
            continue
        if case_start is not None:
            if text == "in":
                case_stack.append(s[case_start:st])
                case_start = None
            continue
        if text == "esac":
            if case_stack:
                case_stack.pop()
            cmdpos = False
            continue
        if text in ("break", "exit", "return"):
            guards.append(s[list_start:st] + "\n" + "\n".join(if_stack + case_stack))
        cmdpos = False
    return guards


FUNC_DEF_RE = re.compile(
    r"(?:\bfunction\s+([A-Za-z_][\w-]*)\s*(?:\(\))?|\b([A-Za-z_][\w-]*)\s*\(\))\s*\{(.*?)\}",
    re.S,
)


def bound_vars(toks, lo, hi, full, s):
    """Counters incremented in the loop, plus variables assigned FROM a deadline
    or a counter (`now=$(date +%s)`, `left=$((max - n))`), transitively, plus
    functions defined in the command whose body checks a deadline
    (`timed_out() { [ $SECONDS -ge 600 ]; }`) — so calling one counts too."""
    names = set()
    for rx in COUNTER_RES:
        names.update(m.group(1) for m in rx.finditer(full))
    for m in FUNC_DEF_RE.finditer(s):
        if DEADLINE_RE.search(m.group(3)):
            names.add(m.group(1) or m.group(2))
    assigns = []
    for kind, text, st, en in toks:
        if kind == "w" and lo <= st and en <= hi and ASSIGN.match(text):
            name = re.match(r"[A-Za-z_]\w*", text).group(0)
            assigns.append((name, text.split("=", 1)[1]))
    for _ in range(3):
        for name, rhs in assigns:
            if name not in names and (
                DEADLINE_RE.search(rhs) or any(has_word(v, rhs) for v in names)
            ):
                names.add(name)
    return names


def bounded(L, s, toks, cond_text, body_text):
    names = bound_vars(toks, L["start"], L["end"], cond_text + "\n" + body_text, s)

    def decides(text):
        return bool(DEADLINE_RE.search(text)) or any(has_word(v, text) for v in names)

    if decides(cond_text):
        return True
    return any(decides(g) for g in exit_guards(toks, s, L["body_start"], L["body_end"]))


def snippet(text, limit=140):
    one = " ".join(text.split())
    return one if len(one) <= limit else one[: limit - 1] + "…"


def analyse(s, outer_bounded, depth, reasons):
    del SUBSTITUTIONS[:]
    toks = lex(s)
    inner_end = 0
    for a, b in sorted(SUBSTITUTIONS):  # the outermost ones: each finds those inside it
        if a >= inner_end:
            inner_end = b
            inner = []
            try:
                analyse(s[a:b], outer_bounded, depth, inner)
            except ParseError:
                pass
            # `x=$(cat)`: what its stdin is depends on the command around it
            reasons += [r for r in inner if r[0] != "STDIN-CAT"]
    events = walk(toks)
    cmds = [e[1] for e in events if e[0] == "cmd"]
    follow_fed = False
    for c in cmds:
        name, args, _ = effective(c)
        if name == "tail" and any(FOLLOW_FLAG.match(a) for a in args):
            follow_fed = True

    for L in loops_of(events):
        cond_text = s[L["cond_start"]:L["cond_end"]]
        body_text = s[L["body_start"]:L["body_end"]]
        whole = s[L["start"]:L["end"]]
        m = TASK_FILE_RE.search(cond_text + "\n" + body_text)
        if m:
            reasons.append((
                "UNREACHABLE-TASK-FILE",
                "the loop waits for the file `%s`. The harness does NOT create such files — it writes "
                "only `<id>.output`, and reports the task completion itself, "
                "with a notification. The condition can never be met: on 2026-09-25 two "
                "such loops lived for 11.5 hours. Loop: `%s`" % (m.group(0).lstrip("/"), snippet(whole)),
            ))
            continue
        if L["kind"] == "for" or outer_bounded:
            continue
        names = [effective(c)[0] for c in L["cond"] + L["body"]]
        has_sleep = "sleep" in names
        cond_names = [effective(c) for c in L["cond"]]
        const_true = (len(cond_names) == 1 and cond_names[0][0] in ("true", ":")
                      and not cond_names[0][1])
        if L["kind"] == "while" and not (has_sleep or const_true):
            continue
        if (L["kind"] == "while" and cond_names and cond_names[0][0] == "read"
                and not follow_fed):
            continue
        if bounded(L, s, toks, cond_text, body_text):
            continue
        reasons.append((
            "UNBOUNDED-LOOP",
            "the `%s` loop has no limit: no `timeout N` around it, no deadline "
            "(`$SECONDS` / `date +%%s` in the condition), no iteration counter. If "
            "the expected thing never happens — and on 2026-09-24 the expected Stryker line "
            "never appeared at all — the loop lives until a human kills it. "
            "Loop: `%s`" % (L["kind"], snippet(whole)),
        ))

    for c in cmds:
        name, args, under_timeout = effective(c)
        if name in ("bash", "sh", "zsh", "dash", "ksh") and depth < 3:
            for k, a in enumerate(args):
                if re.match(r"^-[A-Za-z]*c[A-Za-z]*$", a) and k + 1 < len(args):
                    try:
                        analyse(args[k + 1], outer_bounded or under_timeout,
                                depth + 1, reasons)
                    except ParseError:
                        pass
                    break
            continue
        if name != "cat" or under_timeout or outer_bounded or c.piped:
            continue
        if any(r in INPUT_REDIR for r in c.redirs):
            continue
        operands = [a for a in args if a == "-" or not a.startswith("-")]
        if operands and operands != ["-"] * len(operands):
            continue
        reasons.append((
            "STDIN-CAT",
            "`%s` with no file reads stdin. Usually the harness supplies "
            "`< /dev/null`, but if the command has a heredoc (`<<EOF`) or its own "
            "`<` redirect, it does not: stdin stays the harness pipe, which "
            "nobody will close, and `cat` waits forever. On 2026-09-21 such a `cat` in "
            "a compound command hung for 25 hours." % snippet(s[c.start:c.end], 60),
        ))


reasons = []
for PATTERN_QUOTES in (True, False):
    try:
        analyse(cmd, False, 0, reasons)
    except ParseError:
        pass
    except RecursionError:
        reasons.append(("UNBOUNDED-LOOP", "the command nests too deep to be read"))

if not reasons:
    sys.exit(0)

seen, lines = set(), []
for code, text in reasons:
    key = (code, text)
    if key in seen:
        continue
    seen.add(key)
    lines.append("  [%s] %s" % (code, text))

msg = """🚫 UNBOUNDED WAIT: the command can wait forever.

%s

A hand-made wait outlives the agent that started it: the task stays
"Running" in the background-task panel for hours and days, and the owner notices it, not
you. Three cases in a row (2026-09-21, 09-24, 09-25) — all exactly like that.

How to wait correctly:
  • a long command — start it with the Bash tool with run_in_background: true and
    wait for the harness notification that it finished. The harness itself reports when the process
    ended, with the exit code; the output is in `<id>.output`. There is nothing
    to poll, and `.status` / `.exit` files do not exist.
  • if you really need a loop, give it a deadline. Portable (bash and zsh,
    the owner's macOS has NO `timeout`):
        SECONDS=0
        until [ -f X ] || [ "$SECONDS" -ge 600 ]; do sleep 10; done
    or a counter:
        for i in $(seq 1 60); do [ -f X ] && break; sleep 10; done
    The exit condition must also catch the process ending, not only the success
    line: the line may never appear.
  • `cat` — pass a file, a heredoc or a pipe. If stdin really is fed by
    something the hook cannot see, write it explicitly: `cat /dev/stdin`.

Rule: .claude/rules/common/light-track.md (Zombie prevention)""" % "\n".join(lines)

print(json.dumps({"decision": "block", "reason": msg}, ensure_ascii=False))
sys.exit(2)
