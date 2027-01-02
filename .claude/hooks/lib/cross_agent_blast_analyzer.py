# The analyzer of pre-bash-cross-agent-blast.sh (pre:bash:cross-agent-blast).
# Run by that hook as a FILE: `python3 -I -B <this file>`, the command on stdin,
# CWD / AGENT_ID / CMDSCAN_LIB in the environment; one `CODE|text` reason per line
# on stdout. It is not a `python3 -c` argument because Windows caps a whole command
# line at 32767 characters: the body outgrew that, failed to launch (bash rc 126)
# and the fail-closed branch of the hook refused every Bash call.
import fnmatch, functools, importlib.util, itertools, os, posixpath, re, shlex, signal, subprocess, sys, types

# A hook that runs out of its time (600 s, the default) lets the command run unread. So the signal
# ends this process long before, and the hook refuses when the analyzer did not finish.
if hasattr(signal, "setitimer"):
    signal.setitimer(signal.ITIMER_REAL, float(os.environ.get("CROSS_AGENT_BLAST_DEADLINE") or 45))

# The hook reads the reasons below as UTF-8. On Windows a pipe gets the locale code
# page (cp1251/cp1252) instead, and -I makes python ignore PYTHONIOENCODING /
# PYTHONUTF8, so every Cyrillic reason reached the refusal as mojibake. Set it here.
# stdin too: a Cyrillic command arrives as UTF-8; its error handler is kept as it was.
sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")
sys.stdin.reconfigure(encoding="utf-8", errors=sys.stdin.errors)

# The shared reading of a line continuation (SR-M-1 of #1294); loaded by absolute path,
# as pre-bash-safety.sh does. A load failure kills the analyzer, and the hook refuses.
_spec = importlib.util.spec_from_file_location(
    "cmdscan", os.path.join(os.environ["CMDSCAN_LIB"], "cmdscan.py"))
cmdscan = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(cmdscan)
# The ownership ledger (paths, scratch roots, is_owned, the pre-command snapshot) is shared
# with the PostToolUse recorder post-bash-worktree-ledger.sh, so it lives in one module.
_spec = importlib.util.spec_from_file_location(
    "worktree_ledger", os.path.join(os.environ["CMDSCAN_LIB"], "worktree_ledger.py"))
wl = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(wl)
to_posix, tmp_norm = wl.to_posix, wl.tmp_norm


def cmd_name(word):
    """Git Bash on Windows runs git.exe and pnpm.cmd as git and pnpm."""
    return re.sub(r"\.(exe|cmd|bat)$", "", os.path.basename(word), flags=re.I)


raw_cmd = sys.stdin.read()
agent_id = os.environ.get("AGENT_ID", "").strip()

# ---- FOREIGN-CWD: an agent resumed in the tree of another agent (backlog 171) ----
# The harness can resume an isolated agent in a sibling's directory; on #648 a QA agent ran
# half of its checks there. The state is certain only when my own `agent-<my agent_id>` is
# on disk beside the one I stand in: an `Agent(cwd=...)` dispatch into an existing tree has
# none, and stays allowed. Every command is refused, a read too (it would describe the
# wrong tree), except one that begins with a literal `cd <my tree> &&`. The rest of that one
# is judged below as a command run from there, and a step back is refused (`rescued`).
# The id is read as the wrapper's pre-filter reads it (TREE_ID there): change both.
beside = re.match(r"(.*/\.claude/worktrees)/agent-([A-Za-z0-9]{8,})", to_posix(os.environ.get("CWD", "")))
rescued = ""  # the tree of the other agent, when the command first left it
if beside and agent_id and not agent_id.startswith(beside.group(2)):
    try:
        names = os.listdir(wl.native_path(beside.group(1)) or beside.group(1))
    except OSError:
        names = []
    mine = [beside.group(1) + "/" + d for d in names
            if re.fullmatch(r"agent-[A-Za-z0-9]{8,}", d) and agent_id.startswith(d[len("agent-"):])]
    enter = re.match(r"\s*cd[ \t]+(\x22[^\x22]*\x22|\x27[^\x27]*\x27|[^\s;&|()<>\x22\x27]+)[ \t]*&&", raw_cmd)
    to = enter.group(1).strip("\x22\x27") if enter else ""
    # `cd <mine> && x & rm y`: the background part ends at the `&`, and `rm` runs here again.
    # only a body that the shared reader is sure about goes: in doubt an `&` stays and refuses
    bare = raw_cmd
    for start, end in reversed(cmdscan._heredoc_literal_spans(raw_cmd)):
        bare = bare[:start] + bare[end:]
    if not re.search(r"[$<>]\(|\$\{|\x60", bare):  # quotes nest in these
        bare = re.sub(r"\\.|\x22(?:\\.|[^\x22\\])*\x22|\$\x27(?:\\.|[^\x27\\])*\x27|\x27[^\x27]*\x27"
                      r"|(?<![^\s;&|()])#[^\n]*", "", bare, flags=re.S)
    if re.search(r"[$\x60*?\[{~\\]", to) or re.search(r"(?<![&<>|])&(?![&>])", bare):
        to = ""
    to = to and posixpath.normpath(posixpath.join(beside.string, to))
    if mine and not (to and any(tmp_norm(to + "/").startswith(tmp_norm(t + "/")) for t in mine)
                     and os.path.isdir(wl.native_path(to) or to)):
        print("FOREIGN-CWD|you run in %s, another agent's worktree, and your own is %s. The harness "
              "resumed you in the wrong directory (agent-isolation.md rules 7 and 8). Do not go on "
              "here: stop and report it. To save your work first, begin the command with `cd %s && ` "
              "and put no part of it in the background."
              % (beside.group(), mine[0], mine[0]))
        sys.exit(0)
    if mine:
        rescued = beside.group()
        raw_cmd = raw_cmd[enter.end():]
        os.environ["CWD"] = to

cmd = cmdscan.join_continuations(raw_cmd)
# The joiner is a lexer of its own (quotes one level deep, its own comment rule), so a
# slip in it hides a command split by a continuation (F2/F3, round 2 of #1294). Judge a
# second reading too, with every backslash-newline removed and nothing lexed: every
# predicate below works per segment or per match, so appending it can only add work.
if "\\\n" in raw_cmd:
    cmd += "\n" + raw_cmd.replace("\\\n", "")
cwd = to_posix(os.environ.get("CWD", ""))

# ---- identity: which worktree am I? -----------------------------------------
# own_wt  — absolute path of my own worktree (or "" if I am not in one)
# own_seg — its directory name, the token compared against other paths
# repo_root — the shared checkout that hosts .claude/worktrees/
own_wt = own_seg = repo_root = ""
in_t3 = False
m = re.match(r"^(?P<root>.*?)/\.claude/worktrees/(?P<seg>[^/]+)", cwd)
if m:
    repo_root = m.group("root")
    own_seg = m.group("seg")
    own_wt = f"{repo_root}/.claude/worktrees/{own_seg}"
else:
    # A T3 worktree lives outside the checkout, so only git can name that checkout.
    m = re.match(r"^(?P<wt>.*?/\.t3/worktrees/[^/]+/(?P<seg>[^/]+))", cwd, re.I)
    if m:
        in_t3 = True
        own_wt = m.group("wt")
        own_seg = m.group("seg")
        try:
            common = subprocess.run(
                ["git", "-C", os.environ.get("CWD", ""), "rev-parse",
                 "--path-format=absolute", "--git-common-dir"],
                capture_output=True, text=True, timeout=5,
                # An inherited GIT_DIR would name another repository (#1297 SR-M-1).
                env={k: v for k, v in os.environ.items() if not k.startswith("GIT_")},
            ).stdout.strip()
        except (OSError, subprocess.SubprocessError):
            common = ""
        common = to_posix(common)
        if common.endswith("/.git"):
            repo_root = common[:-len("/.git")]


# ---- identity: the scratchpad is SHARED, so the path cannot say whose it is --
# A read-only agent gets no worktree (agent-isolation.md rule 2), so own_wt above
# is empty for every reviewer — and a reviewer that needs to RUN something makes
# its own checkout under the session scratchpad (rule 4). Until 2026-10-17
# removing that checkout was reported as WORKTREE-REMOVE "not your worktree":
# correct by the letter of the predicate, wrong in substance, six times in one
# session, and the stale checkouts accumulated.
#
# THE FIRST FIX FOR THAT WAS WRONG, AND HOW IT WAS WRONG IS THE USEFUL PART. It
# treated "under my session scratchpad" as "mine", on the premise that the
# harness issues a scratchpad per agent. It does not. Measured 2026-10-18 under
# one session id: ONE flat directory, 190 entries, with the checkouts of about
# ten different agents side by side (checkout, co2, co3, cr-1017,
# cr-pr1021-checkout, cr1016-own ...). So that widening let any agent of the
# session remove any sibling checkout — the PR #544 incident reintroduced
# between siblings, demonstrated by a reviewer with rc 0 on a security
# reviewer checkout.
#
# Note also that the rule's example at the time, "$SCRATCH/checkout", was a
# SHARED name in a shared directory: two agents of one session that both follow
# it literally collide (the PR #493 class). The rule now uses mktemp.
#
# own_scratch therefore means only "inside the shared scratchpad", never "mine".
# It bounds where a record can be honoured; it never grants anything by itself.
# (Computed by wl.Ctx below, with the caller's own session root as the second form.)

# ---- ownership: the only per-agent token the payload carries -----------------
# cwd is shared between siblings (above) and so is session_id. The one field that
# differs per agent is agent_id, which the harness fills from the subagent tool
# context and leaves empty on the main thread (utils/hooks.ts createBaseHookInput
# in the Claude Code source: "Hooks use agent_id presence to distinguish subagent
# calls from main-thread calls").
#
# So ownership of a scratch path is not read off the path at all. It is RECORDED,
# after the fact, by the PostToolUse companion post-bash-worktree-ledger.sh: when a
# `git worktree add` (literal, variable, behind `cd X &&` — any form) really created a
# tree below this caller's scratch root, one line "<agent_id or ->\t<session_id>\t<path>"
# goes into the ledger. This hook only snapshots the worktree list before the command
# (wl.write_pending, at the end) and reads the ledger at remove time (ctx.is_owned):
# a subagent may remove what is recorded against its agent_id; the main thread (no
# agent_id) may remove what is recorded in its own session — its own checkouts and
# those its native subagents stranded (backlog 228, 322). A sibling (other agent_id)
# and another session stay refused. Rules and stated gaps: lib/worktree_ledger.py.
#
# Why that is a check and not a claim: the keys are supplied by the harness, not by
# the command, and the line is written by a hook after git ran, not by the caller.
# A caller writing the ledger itself is refused as LEDGER-WRITE (backlog 423).
# A re-dispatched agent is a new agent_id and so cannot remove the checkout of its
# own previous instance: rule 6 working as intended (its main thread can).
ctx = wl.Ctx(os.environ.get("CWD", ""), agent_id, os.environ.get("SESSION_ID", ""))
own_scratch = ctx.own_scratch

reasons = []

# ---- the tokenizer of record: cmdscan.scan ------------------------------------
# It reads quotes, heredocs and nested code (exec, bash -c, eval, $( ), backticks,
# find -exec, wrappers), so its segments are judged too: `bash -c "pkill -f node"` and
# `echo $(pkill -f node)` passed the quote-blind split below. A shell that reads a
# heredoc or a here-string on stdin (`bash <<EOF`, `cat <<EOF | sh`) runs that body, so
# the body is scanned as code. Bounded: 64 scans; past it, or past the cmdscan depth,
# the code was not read and the command is refused as NESTED-OPAQUE.
REDIRECT_TOKEN = cmdscan.STDIN_REDIRECT_RE
FD_PATH = re.compile(r"^(?:/dev/fd/|/proc/self/fd/)(\d+)$")
SCRIPT_WORD = re.compile(r"^\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(\S+)")


def stdin_feed(argv, fd):
    """The last redirection of `fd` in argv: "heredoc" (`<<`, `<<<`), "redir" (`<`, `<&`,
    `<>`, `<(...)`, whose source is unknown here) or None (inherited)."""
    feed = None
    for a in argv:
        m = re.match(r"^(\d*)(<<<|<<-?|<>|<&|<)", a)
        if m and int(m.group(1) or 0) == fd:
            feed = "heredoc" if m.group(2).startswith("<<") else "redir"
    return feed


def stdin_reader(seg):
    """(reads code from a fd, here-strings it runs, runs a script file, the fd) for a segment."""
    if seg.name not in cmdscan.INTERPRETERS and seg.name not in ("source", "."):
        # `./s.sh`, `scripts/x.sh`, `./deploy`: a file this command may have just written
        # (cmdscan keeps only the basename in seg.name, so the word is read from raw)
        w = SCRIPT_WORD.match(seg.raw)
        return False, [], bool(w) and ("/" in w.group(1) or seg.name.endswith(".sh")), 0
    argv, strings, i = [], [], 0
    while i < len(seg.argv):
        a = seg.argv[i]
        m = REDIRECT_TOKEN.match(a)
        if not m:
            argv.append(a)
        elif m.group(0).endswith("<<<"):
            rest = a[m.end():]
            if rest:
                strings.append(rest)
            elif i + 1 < len(seg.argv):
                i += 1
                strings.append(seg.argv[i])
        elif m.end() == len(a):
            i += 1  # the target of `> file` / `< file`, or the word after `<< ` (a delimiter)
        i += 1
    if seg.name in ("source", "."):
        ops = argv[1:] if argv[:1] == ["--"] else argv
        program, is_code = (ops[0] if ops else None), False
    else:
        program, is_code, flags = cmdscan.shell_program(argv)[:3]
        if any(f[:1] == "-" and f[1:2] != "-" and "s" in f[1:] for f in flags):
            program = None  # `bash -s x y`: x y are positional parameters, code comes on stdin
        if program is None and any(f in ("--version", "--help") for f in flags):
            return False, [], False, 0  # prints and exits, reads no code
    if is_code:
        return False, [], False, 0  # bash -c is read by cmdscan
    fdm = FD_PATH.match(program or "")
    if program is not None and not fdm and program not in ("-", "/dev/stdin"):
        return False, [], True, 0  # a script operand reads its own file
    return True, strings, False, int(fdm.group(1)) if fdm else 0


def heredoc_pass_through(p):
    """`cat <<EOF | sh`: a cat with no file operand prints exactly its heredoc. Any other
    source (`printf x <<EOF | sh`, `cat s.sh <<EOF | sh`) prints what the text does not show."""
    if cmd_name(p.name) != "cat" or stdin_feed(p.argv, 0) != "heredoc":
        return False
    i = 0
    while i < len(p.argv):
        a = p.argv[i]
        m = REDIRECT_TOKEN.match(a)
        if m:
            i += 1 if a[m.end():] else 2  # `<<EOF` / `<< EOF`, `2>&1` / `> f`
            continue
        if a != "-" and not a.startswith("-"):
            return False
        i += 1
    return True


# cmdscan hands every heredoc body of a line to the LAST segment of that line, whoever
# opened it (`bash <<EOF; cat` gives the body to cat). So when a scan holds a shell that
# reads code, every body of that scan is scanned as code, whichever segment carries it.
# The shell is BLIND (NESTED-OPAQUE) when its code comes from a pipe, `<`, `<(...)` or a
# fd with no heredoc of its own: code made at run time, which no reading of the text can
# judge (`echo x | bash`, `bash <(curl ..)`, `echo x | bash 3<<EOF`). Its own heredoc is
# one it opened on that fd (`bash <<EOF`), or, for a pipe, one the segment before it
# opened on stdin (`cat <<EOF | sh`). A shell with nothing on stdin reads nothing.
# The first operand of `trap` is code the shell runs later, so it is scanned as code too.
def trap_code(g):
    ops = g.argv[1:] if g.argv[:1] == ["--"] else g.argv
    return [ops[0]] if g.name == "trap" and len(ops) > 1 and ops[0][:1] != "-" else []


SSH_VALUE_FLAGS = "BbcDEeFIiJLlmOoPpQRSWw"


def ssh_command(args):
    """The command line ssh hands to the shell of the host, "" when it opens a login shell, in two
    readings: `h '>/dev/null bash x'` is one quoted word, and looks like a redirection."""
    plain = cmdscan._strip_redirects(args)[0]
    quoted = any(re.search(r"[\s;&|()`$]", re.sub(r"^\d*&?[<>]+[&|]?", "", a)) for a in args if a not in plain)
    return [_ssh_command(a) for a in ([args, plain] if quoted else [plain])]


def _ssh_command(args):
    for word in ("host", "command"):  # options may stand on both sides of the host
        while args and args[0][:1] == "-" and args[0] != "--":
            at = next((k for k, ch in enumerate(args[0]) if k and ch in SSH_VALUE_FLAGS), 0)
            args = args[2 if at and at == len(args[0]) - 1 else 1:]
        args = args[1:] if args[:1] == ["--"] else args
        args = args[1:] if word == "host" else args
    return " ".join(args)


def scan_all(work, over_ssh=False):
    """(segments, opaque, runs_file) of these command lines and of the code they nest."""
    scanned, opaque, runs_file = [], False, False
    for _ in range(64):
        if not work:
            break
        sc = cmdscan.scan(work.pop())
        opaque = opaque or sc.truncated
        shell_reads = blind = False
        prev = {}  # depth -> the segment before, at that depth
        for g in sc.segments:
            scanned.append(g)
            reads, strings, runs, fd = stdin_reader(g)
            if reads:
                shell_reads = True
                feed = stdin_feed(g.argv, fd)
                if feed == "redir" or (feed is None and fd != 0):
                    blind = True
                elif feed is None and g.piped and not strings:
                    p = prev.get(g.depth)
                    blind = blind or p is None or not heredoc_pass_through(p)
            runs_file = runs_file or runs
            work += strings + trap_code(g)
            if over_ssh and cmd_name(g.name) == "ssh":
                work += ssh_command(g.argv)
            prev[g.depth] = g
        if shell_reads:
            work += [b for g in sc.segments for b in g.heredocs]
        opaque = opaque or blind
    return scanned, opaque or bool(work), runs_file


scanned, opaque, runs_file = scan_all([cmd])

# ---- split into command segments --------------------------------------------
# Decisions are made on the FIRST TOKEN of a segment, so a pattern quoted as an
# ARGUMENT (grep "pkill", echo "rm -rf") never trips a predicate. A heredoc body is
# data for its command (the scan above judges the one a shell runs), so it is cut out
# before this quote-blind split: `cat <<EOF` with a line `pkill -f node` is a note.
# Only for a consumer that treats its stdin as data: `xargs rm <<EOF` turns the body into
# arguments (its owner is rm), so that body stays in the text every predicate reads.
# Not stripped: inside $( ) (its output can be run: `eval "$(cat <<EOF`), `git apply` /
# `git am` (the body is a patch naming the files it writes), and when the command also
# runs a script file (`cat > s.sh <<EOF ... EOF; bash s.sh` runs the body).
DATA_SINKS = {"cat", "tee", "gh", "git", "jq", "grep", "wc", "head", "tail", "sort"}


def git_subs(argv):
    """The git subcommand, read with and without the redirections (`git 2>&1 apply`)."""
    return {git_sub(argv), git_sub(cmdscan._strip_redirects(argv)[0])}


def git_sub(argv):
    """The git subcommand: the first word after the global options (-C / -c take a value)."""
    i = 1 if argv[:1] == ["git"] else 0
    while i < len(argv) and argv[i].startswith("-"):
        i += 2 if argv[i] in ("-C", "-c", "--git-dir", "--work-tree", "--namespace") else 1
    return argv[i] if i < len(argv) else None


def written_file_named_again(g):
    """The body goes to a file (`> f`, `>> f`, `tee f`) whose name the command uses again:
    `cat > deploy <<EOF ...; sudo ./deploy` may run it, so the body is not data."""
    files = cmdscan.write_targets(g.argv)
    if cmd_name(g.name) == "tee":
        files += [a for a in g.argv if not a.startswith("-") and not REDIRECT_TOKEN.match(a)]
    rest = cmd
    for body in g.heredocs:
        rest = rest.replace(body, "", 1)
    if files and any(s is not g for s in scanned):
        return True  # `make`, `git commit`, `npm run` read Makefile / a hook / a script by convention
    if files and re.search(r"[*?\[$`]", rest):
        return True  # `./*eploy`, `$f`, `$(ls)` may name the file without spelling it
    for f in files:
        base = posixpath.basename(f.rstrip("/"))
        if base and len(re.findall(r"(?<![\w.-])%s(?![\w.-])" % re.escape(base), rest)) > 1:
            return True
    return False


QUOTED = re.compile(r"\\.|(>>?\s*)?(\$\x27(?:[^\x27\\]|\\.)*\x27|\x27[^\x27]*\x27|\"(?:[^\"\\]|\\.)*\")", re.S)


def unquoted(text):
    return QUOTED.sub(lambda m: m.group(0) if m.group(0)[0] == chr(92) or m.group(1) else " ", text)


naive = cmd
for g in scanned:
    # stripped only when this segment opened every body it carries (see cmdscan above);
    # opened counts real openers, so a quoted `\x27<<X\x27` argument does not count
    if cmd_name(g.name) not in DATA_SINKS or g.opened != len(g.heredocs):
        continue
    if runs_file or g.depth > 0 or (cmd_name(g.name) == "git" and git_subs(g.argv) & {"apply", "am"}):
        continue
    if written_file_named_again(g):
        continue
    for body in g.heredocs:
        if body.strip():
            naive = naive.replace(body, "", 1)
# Only single-quoted spans are blanked: `$( )` and backticks still run inside double
# quotes (`eval "$(cat <<EOF ...)"`), so a double-quoted span is skipped over, kept whole.
SINGLE_QUOTED = re.compile(r"\\.|\"(?:[^\"\\]|\\.)*\"|(\$\x27(?:[^\x27\\]|\\.)*\x27|\x27[^\x27]*\x27)", re.S)
# ...and only inside a top-level command known to read its arguments as data. Any other
# command may run a quoted argument as code (`ssh host \x27x; pkill -f node\x27`, `git -c
# core.pager=...`, `git rebase -x`, `git grep -O`, `rg --pre`, `sort --compress-program`),
# so its quotes stay in the split. sed counts only when no script word holds an `e` at all
# and no -f script file is named: `sed` may be GNU sed from PATH, whose `e` command and s///e
# flag run code, and its syntax is too loose to recognise (fail-closed).
QUOTE_DATA = {"sed", "grep", "echo", "printf", "gh", "jq", "cat", "head", "tail", "wc"}
QUOTE_DATA_GIT = {"commit", "tag", "log", "show", "diff", "status", "notes"}


def sed_may_exec(argv):
    # a short-option cluster can carry the script (`-ne...`) and long options abbreviate
    # (`--expr=`, `--fi`), so any option word with an e or f counts (fail-closed)
    for a in argv:  # cmdscan argv holds no command name
        if a.startswith("-") and ("e" in a.lstrip("-") or "f" in a.lstrip("-")):
            return True
        if not a.startswith("-") and "e" in a:  # the script, or a file name
            return True
    return False


def quotes_are_data(g):
    n = cmd_name(g.name)
    if g.depth or g.wrappers or g.dynamic:
        return False
    if n == "git":
        return git_subs(g.argv) <= set(QUOTE_DATA_GIT) and not any(
            a.startswith(("-c", "--config", "--exec")) for a in g.argv)
    if n == "sed" and sed_may_exec(g.argv):
        return False
    return n in QUOTE_DATA


split_src = naive
for g in scanned:
    if quotes_are_data(g) and g.raw and g.raw in split_src:
        split_src = split_src.replace(
            g.raw, SINGLE_QUOTED.sub(lambda m: " " if m.group(1) else m.group(0), g.raw), 1)
segments = re.split(r"(?:\|\||&&|[;\n|&])", split_src)


# Wrappers that RUN another command. Without unwrapping them, the effective
# command sits in an argument position and every predicate below misses it:
# `find <other worktree> | xargs rm` was a real, reproduced miss (CR-M-1 on
# PR #553). Unwrapping is safe for the false-positive budget because a
# predicate still additionally requires a foreign path to be referenced.
# dev-ttl.sh is the project TTL wrapper: `dev-ttl.sh [--ttl N] -- <command>` (round 3 of #1294).
WRAPPERS = {"xargs", "sudo", "env", "nice", "nohup", "command", "stdbuf", "timeout", "rtk", "dev-ttl.sh", "watch"}
RTK_EXEC = {"bypass", "proxy", "err", "test", "run", "summary"}
# watch long options (procps-ng src/watch.c longopts) -> the short letter of those taking a
# required value, "" for the rest (differences takes its optional value only after =)
WATCH_LONG = {
    "color": "", "no-color": "", "differences": "", "help": "", "interval": "n", "beep": "",
    "errexit": "", "follow": "", "chgexit": "", "equexit": "q", "exec": "", "precise": "",
    "no-rerun": "", "shotsdir": "s", "no-title": "", "no-wrap": "", "version": "",
}
# Wrapper flags that consume the NEXT token as their value.
VALUE_FLAGS = {"-I", "-i", "-n", "-P", "-d", "-E", "-s", "-L", "-a", "-u", "-p"}

# Shell keywords that sit in command position without BEING the command. The
# body of a loop splits as `do <cmd>`, so without stripping these the first
# token is `do` and EVERY predicate below misses — verified 2026-09-02 for
# pkill, killall and git worktree remove alike. The 2026-09-02 incident was
# written exactly this way: `for w in $(...); do git worktree remove "$w"; done`.
# `}` alone closes a group and is no program: `{ x; } > f`.
KEYWORDS = {"do", "then", "else", "elif", "if", "while", "until", "!", "time", "}"}


def first_token(seg):
    seg = seg.strip()
    if not seg:
        return "", []
    seg = seg.lstrip("(){ \t")
    # bash runs ANSI-C quoted `$(q)pkill(q)` as pkill; shlex leaves `$pkill` (round 3 of #1294).
    seg = cmdscan.redirects_last(cmdscan._ansi_c_alt(seg) or seg)
    try:
        parts = shlex.split(seg, comments=True)
    except ValueError:
        parts = seg.split()

    for _ in range(4):  # bounded: `sudo env xargs rm` and the like
        # drop leading env assignments (FOO=bar cmd) and shell keywords (do cmd)
        while parts and (re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", parts[0]) or parts[0] in KEYWORDS):
            parts.pop(0)
        if not parts or cmd_name(parts[0]) not in WRAPPERS:
            break
        wrapper = cmd_name(parts.pop(0))
        if wrapper == "dev-ttl.sh":
            if parts and parts[0] == "--ttl":
                parts = parts[2:]
            elif parts and parts[0].startswith("--ttl="):
                parts.pop(0)
            if parts and parts[0] == "--":
                parts.pop(0)
            continue
        if wrapper == "watch":
            # procps-ng watch: getopt_long(argv, "+bCcefd::ghq:n:prs:twvx", WATCH_LONG). n, q, s
            # take a value (glued, or the next word); d takes only a glued one, so in -dn the n
            # is the value of -d. The program is then sh -c of the remaining words.
            while parts and parts[0].startswith("-") and parts[0] not in ("-", "--"):
                flag = parts.pop(0)
                takes = ""
                if flag.startswith("--"):
                    # getopt_long takes a unique prefix (--int 2 is --interval 2); a value after
                    # = is glued; an ambiguous or unknown name makes watch refuse to run
                    name = flag[2:]
                    hits = [o for o in WATCH_LONG if o.startswith(name)] if name else []
                    if "=" not in name and (name in WATCH_LONG or len(hits) == 1):
                        takes = WATCH_LONG[name if name in WATCH_LONG else hits[0]]
                else:
                    for at, ch in enumerate(flag[1:], 1):
                        if ch == "d":
                            break  # the rest of the cluster is its optional value
                        if ch in "nqs":
                            takes = ch if at == len(flag) - 1 else ""  # else the value is glued
                            break
                if parts and takes:
                    # always the next word, as getopt does: watch parses +2, " 2", 2,5 as numbers,
                    # and for a value it rejects it exits before running anything (SR-M-5, CR-H-1)
                    parts.pop(0)
            if parts and parts[0] == "--":
                parts.pop(0)
            try:
                parts = shlex.split(" ".join(parts), comments=True)
            except ValueError:
                parts = " ".join(parts).split()
            # the segment was split at ; before quotes were read, so a quoted program holding
            # a ; arrives with the opening quote glued to its first word; a subshell keeps its (
            while parts:
                parts[0] = parts[0].lstrip("(){ \t\x27\"")
                if parts[0]:
                    break
                parts.pop(0)
            continue
        while parts and parts[0].startswith("-"):
            flag = parts.pop(0)
            if flag in VALUE_FLAGS and parts:
                parts.pop(0)
        # rtk is a proxy: `rtk git status` is `git status`. Its exec subcommands (bypass, proxy,
        # err, test, run, summary) run the rest of the line, optionally as one shell string
        # (--shell SH, run -c STR). Unwrap them and judge the real command (SR-H-1, PR 1157).
        if wrapper == "rtk":
            while parts and parts[0].startswith("-") and parts[0] not in ("-", "--"):
                parts.pop(0)
            if parts and parts[0] in RTK_EXEC:
                parts.pop(0)
                payload = None
                shell_mode = False
                while parts and parts[0].startswith("-") and parts[0] not in ("-", "--"):
                    flag = parts.pop(0)
                    key = flag.split("=", 1)[0]
                    if key == "--shell":
                        shell_mode = True
                        if "=" not in flag and parts:
                            parts.pop(0)
                    elif key in ("-c", "--command"):
                        payload = flag.split("=", 1)[1] if "=" in flag else (parts.pop(0) if parts else "")
                if parts and parts[0] == "--":
                    parts.pop(0)
                if payload is None and shell_mode and parts:
                    payload = " ".join(parts)
                if payload is None and len(parts) == 1 and re.search(r"[\s;&|<>]", parts[0]):
                    payload = parts[0]
                if payload is not None:
                    try:
                        parts = shlex.split(payload)
                    except ValueError:
                        parts = payload.split()
        # `timeout 60 rm ...` — the duration sits where the command would be
        if wrapper == "timeout" and parts and re.match(r"^[0-9.]+[smhd]?$", parts[0]):
            parts.pop(0)

    if not parts:
        return "", []
    return cmd_name(parts[0]), parts[1:]


# The split cuts `sed 's/a: /b: /; s/c/d/' f` at the quoted `;`, and `/` looks like a path. The
# half of a sed that cmdscan read whole is left out; its whole words follow below.
seds = [g.raw.strip() for g in scanned if cmd_name(g.name) == "sed"]
# The split cuts the escaped `;` that ends a `find -exec` too: the backslash left is no path.
toks = [first_token(re.sub(r"(?<=\s)\\$", "", s)) for s in segments
        if not any(r != s.strip() and s.strip() and r.startswith(s.strip()) for r in seds)]
toks += [first_token(g.raw) for g in scanned]
toks += [(cmd_name(g.name), list(g.argv)) for g in scanned if g.name]
# `git worktree 2>&1 remove x`: a redirection may stand between any two words. Added, not
# replaced: a quoted `'>'` is an ordinary word, and the ledger predicate reads the targets.
toks += [(n, plain) for n, a in toks for plain in [cmdscan._strip_redirects(a)[0]] if plain != a]
if opaque:
    reasons.append(
        "NESTED-OPAQUE|the command nests code (bash -c, $( ), eval, a heredoc for a shell) "
        "deeper than this hook reads, so it cannot say what that code kills or removes. "
        "Run the inner command on its own."
    )


# ---- literal or not? ---------------------------------------------------------
# A token the shell will expand is a token whose value this hook cannot know:
# resolving it would mean RUNNING it. That is a hard limit, not a bug to fix.
# What IS a bug is pretending the limit does not exist — see WORKTREE-OPAQUE.
# `~` is the exception: expanduser is deterministic and runs as the same user,
# so a tilde path can be resolved honestly instead of being called opaque.
NONLITERAL = re.compile(r"[$`*?\[]")


def resolve(tok, base=None):
    """Absolute path for a LITERAL token, relative to base (default cwd). Caller must reject
    non-literals first."""
    t = to_posix(os.path.expanduser(tok))
    if not t.startswith("/"):
        t = posixpath.join(base or cwd, t)
    return posixpath.normpath(t).rstrip("/")


def tree_of(gitdir):
    """The worktree a git dir belongs to. `<main>/.git/worktrees/<name>` is the git dir of a linked one,
    and its file `gitdir` names that tree; one that cannot be read counts as the main checkout."""
    if re.search(r"/\.git/worktrees/[^/]+$", gitdir or ""):
        try:
            with open(posixpath.join(wl.native_path(gitdir) or gitdir, "gitdir"), encoding="utf-8") as f:
                return posixpath.dirname(resolve(f.read().strip(), gitdir))
        except (OSError, ValueError):
            pass
    return gitdir and re.sub(r"/\.git(?:/.*)?$", "", gitdir)


def kill_broadcast(args):
    """`kill -9 -1` signals every process the user owns, `kill 0` the whole process group."""
    if args[:1] and args[0] in ("-l", "-L"):
        return False  # lists signal names, signals nothing
    i = 0
    if args[:1] in (["-s"], ["-n"]):
        i = 2
    elif args[:1] and args[0].startswith("-") and args[0] != "--":
        i = 1  # the signal: `kill -1 1234` is SIGHUP to 1234
    # kill reads a pid as a number: `-01`, `+0`, `-0` and " -1" are -1 and 0 too
    return any(re.fullmatch(r"\s*[+-]?\d+\s*", a) and int(a) in (-1, 0)
               for a in args[i:] if a != "--")

# ---- predicate 1: broadcast process kill (backlog 72 / PR #547) -------------
for name, args in toks:
    # taskkill /IM and /FI are the Windows pkill. /PID names one process, so it stays allowed.
    if name in ("pkill", "killall") or (name == "kill" and kill_broadcast(args)) or (
        name == "taskkill" and any(re.match(r"^[/-]+(im|fi)(:|$)", a, re.I) for a in args)
    ):
        reasons.append(
            "BROADCAST-KILL|`%s` matches by pattern/name and kills the processes of ANY "
            "agent, not only yours. This is exactly how PR #547 twice killed the dev API "
            "of a coder working in parallel." % name
        )
        break

# ---- predicate 1b: the owner's orphan sweep (SR-M-1 of #1658) ----------------
# scripts/devops/sweep-orphan-worktrees.sh removes every old scratch checkout of every
# session: the cross-agent removal this hook exists to stop, done by indirection (its
# own `git worktree remove` runs inside the script, where no hook sees it). The script
# refuses on an agent marker in its environment, but `env -i` / `env -u` clears those,
# so it is also refused here. Every caller of this hook is an agent: the owner runs the
# script from a plain terminal. Decided on the NAME, as BROADCAST-KILL. A command that names
# the script as a word of its own (a glob or a brace list that gives the name counts) is
# refused unless it only reads the word (READERS), and so is a command line handed to ssh, a
# reader piped into a shell, and a program or script word the shell fills in (`$S`, `$1`,
# `{}`) from a value that names the script. The limits are in the hook's header.
# A command name made only of `*` runs the first file of its directory, which is not this
# script: it is not refused (backlog 582), since every doc-comment line of a program in a
# heredoc starts with one. `bash *` stays refused.
OWNER_SWEEP = ("sweep-orphan-worktrees.sh", "sweep-orphan-worktrees")
SCRIPT_RUNNERS = {"bash", "sh", "zsh", "dash", "ksh", "source", ".", "exec"}
# The last form is `${S#./}` after its directory part was cut off.
FILLED_IN = re.compile(r"\$\{[^}]*\}|\$\([^)]*\)|\$[A-Za-z_]\w*|\$[0-9@*]|`[^`]*`|\{\}|^[^{]*\}")
FIND_NAME_TESTS = ("-name", "-iname", "-path", "-ipath", "-wholename", "-iwholename")
# What only reads, moves or edits the files it is given, or keeps the word in a variable.
READERS = (cmdscan.UNDERSTOOD - cmdscan.INTERPRETERS - {"alias"}) | set(
    "sed awk sort less more bat vi vim nano code shellcheck shfmt [ [[ let declare typeset "
    "local readonly read mapfile readarray pushd popd trap "  # trap: its code is read as commands
    "nvim tac hexdump md5sum cksum cmp sdiff envsubst dos2unix fd rsync tar graphify codegraph ast-grep "
    "command".split())
GIT_RUNS = {"rebase", "submodule", "config", "filter-branch", "clone", "difftool"}  # git subcommands that run a command
# A reader's option that takes a command, or a line of the editor's own commands.
# Short options may be joined (`-tC`), and git takes a long one cut short (`--upl`).
RUNS_OPTION = dict.fromkeys(("vi", "vim"), r"-\w*[cSs]|--cmd|\+(?!/)") | dict.fromkeys(("less", "more"), r"\+.*!") | {
    "sort": "--co", "bat": "--pager", "mapfile": r"-\w*C", "readarray": r"-\w*C",
    "git": r"-\w*O|--op|--up?(=|$)|--upl|--rec(e|=|$)|--e(x(ec?)?)?(=|$)"}
# The same for programs whose option takes a command that need not name the file (`fd <name> -x bash`).
RUNS_ANYTHING = {"fd": r"-\w*[xX]|--exec", "rsync": r"-\w*[eM]|--rs|--rem", "sdiff": "--d",
                 "nvim": r"-\w*[cSsl]|--cmd|\+(?!/)",
                 "tar": r"-\w*[IF]|[ctxru][a-z]*[IF][a-z]*$|--(to-c|us|ch|inf|new|rsh)"}
PKG_EXEC = {"pnpm", "npm", "npx", "yarn", "bunx", "exec", "dlx"}


def spellings(word):
    """The words a brace list in `word` gives (`{a,b}.sh`), without its directory; any name when
    there are too many to read."""
    # a basename may have cut a list: `{bash,a/b.sh}` arrives as `b.sh}`
    return [posixpath.basename(x) for w in cmdscan.brace_alternatives(word) or ["*"] for x in re.split("[{},]", w) + [w]]


def names_owner_sweep(word):
    # `\*` is a literal star (a regex cut at its `|` leaves `\* `); an escape that eval or
    # bash -c removes is gone from the segments cmdscan read. `\\*` keeps its glob.
    word = re.sub(r"\\(\\|[*?\[])", lambda m: m.group(0) if m.group(1) == "\\" else "[%s]" % m.group(1), word or "")
    # macOS opens the file in any letter case, and `find -iname` finds it
    return any(b and fnmatch.fnmatchcase(n, b.lower()) for b in spellings(to_posix(word)) for n in OWNER_SWEEP)


def parses_only(args):
    """`bash -n <script>` checks the syntax and runs nothing, unless a later word is `+n`: so
    the script must be a literal, or a filled-in word with nothing behind it that cannot hold
    a `+n` itself (`$@`, an array, or any variable of a command that spells a `+` option)."""
    args = cmdscan._strip_redirects(args)[0]
    if args[:1] != ["-n"] or len(args) < 2 or re.search(r"^[-+]|\{.*(,|\.\.)", args[1]):
        return False
    if not re.search(r"[$`{]", args[1]):
        return True
    return len(args) == 2 and not re.search(r"\$\{?[@*]|\[[@*]\]", args[1]) and not re.search(r"\+[A-Za-z$`{'\"\\]", cmd)


def only_reads(g):
    """Does the command of this segment do no more than read, move or edit the files it names?"""
    name, args = cmd_name(g.name), list(g.argv)
    if re.match(cmdscan.KEYWORDS_RE + r"(?!(for|select)\s+\w+\s+do\s)(for|select|case|\[\[)\s", g.raw):
        return True  # cmdscan leaves the keyword out, and the next word looks like the command
    if name in PKG_EXEC:  # an option may take the next word: only the ones known here may stand before the program
        args = args[next((i + 1 for i, a in enumerate(args) if a in ("exec", "dlx")), 0):]
        args = list(itertools.dropwhile(re.compile("-y|--yes|--no|--no-install|-s|--silent|--").fullmatch, args))
        name, args = args[0] if args else "", args[1:]
        if name in ("rg", "ag") and any(re.match(r"--(pre|hostname-bin|pager)(=|$)", a) for a in args):
            return False  # cmdscan reads the command of these options only without the package runner
    if {"LESSOPEN", "TAR_OPTIONS"}.intersection(g.env):
        return False  # a program that less or tar starts
    option = RUNS_OPTION.get(name)
    if option and any(re.match(option, a) and any(map(names_sweep, words_of((a if a[0] == "+" else a + " " + b).replace("!", " "))))
                      for a, b in zip(args, args[1:] + [""])):
        return False
    if name in RUNS_ANYTHING and any(re.match(RUNS_ANYTHING[name], a) for a in args):
        return False
    if name == "sg":  # ast-grep; on Linux another `sg` runs a command: `sg [-l] group [-c] command`
        own = " ".join(itertools.takewhile(lambda a: not names_sweep(a), args))
        return bool(re.match(r"scan --|(run )?(?=-).*(?<!\S)(-p|--pattern)", own)) and not re.search(r"(?<!\S)(-c|--command|-(?!\S))", own)
    if name == "open":  # in the text editor; plain `open` starts what the Mac has for the file
        return args[:1] in (["-t"], ["-e"]) and not any(re.match(r"-\w*[ab]", a) for a in args[1:])
    if name == "git":
        return not GIT_RUNS.intersection(args) and not {"bisect", "run"}.issubset(args) and not any(
            names_sweep(w) for f, a in zip(args, args[1:]) if f == "-c" for w in words_of(a))
    if name == "perl":  # without a program of its own it starts the shell of the script's first line
        flag = r"-[acnlpstuwTUW0-9]*"  # an option not known here may take the next word: no reader
        words = itertools.dropwhile(lambda a: re.fullmatch(flag + r"(i.*)?|-M[\w:=,]+", a), args)
        return bool(re.match(flag + "[eE]", next(words, "")))
    return name in READERS or not name or (name in SCRIPT_RUNNERS and parses_only(args))


def words_of(text):
    return re.split(r"[\s;&|()<>`\x22\x27=]+", text or "")


@functools.lru_cache(maxsize=None)
def names_sweep(word):
    """Is this word the script, or a glob that is about it?

    `*.sh` alone is any directory's scripts: it is this one's in `devops`. A glob in another
    literal directory (`scripts/devops/tests/*sweep*`) is not."""
    if not names_owner_sweep(word):
        return False
    base, folder = posixpath.basename(word), posixpath.basename(posixpath.dirname(word)).lower()
    if not re.search(r"[*?\[{]", base):
        return True
    if re.fullmatch(r"\w[\w.-]*", folder) and folder != "devops":
        return False
    return bool(re.sub(r"\[[^]]*\]|[*?]|\.\w*$", "", base)) or folder == "devops" or (in_devops and "/" not in word)


def variable(filled):
    """The variable a filled-in part reads, None when it is no plain variable (`$1`, `{}`, `$(...)`)."""
    m = re.match(r"\$\{?([A-Za-z_]\w*)", filled)
    return m.group(1) if m and "__CMDSCAN" not in filled else None


def can_be_sweep(word, runs=False):
    """Can the shell turn `word` into the script? A value nobody can know counts where it runs."""
    if names_owner_sweep(word) if runs else names_sweep(word):
        return True
    parts = [variable(m.group()) for m in FILLED_IN.finditer(word)] if named else []
    return any(v in carriers or (runs and v is None) for v in parts) and names_owner_sweep(FILLED_IN.sub("*", word))


def runs_sweep(g):
    """Does this segment hand the script to anything but a reader?"""
    name, args = cmd_name(g.name), list(g.argv)
    if g.name[:1] == "<" or re.match(r"\s*(done|fi|esac|\}|\))\s*0?<", g.raw):
        # `done < script`, `} <script`: the commands of the loop or group read it
        body = everything[:everything.index(g)]
        if re.match(r"\s*done", g.raw):  # the reader leaves out where a group starts
            body = list(itertools.dropwhile(lambda s: not re.match(
                r"[\s!{(]*((do|then|else|elif|if|while|until|time)[\s!{(]+)*(while|until|for|select)\b", s.raw), body)) or body
        if any("__CMDSCAN_SUBST__" in s.raw for s in body):  # what it runs is listed after them
            body += [s for s in everything if s.depth > g.depth]
        return any(map(can_be_sweep, words_of(g.raw))) and any(map(reads_program, body))
    if can_be_sweep(g.name, runs=True):
        return bool(posixpath.basename(g.name).strip("*"))
    if name in SCRIPT_RUNNERS or name == "eval":
        program = cmdscan.shell_program(args)[0] if name in cmdscan.INTERPRETERS else " ".join(args)
        return not parses_only(args) and (
            any(names_owner_sweep(a) or can_be_sweep(a) for a in [x.lstrip("0<") for x in args])
            or any(can_be_sweep(w, runs=True) for w in (program or "").split()[:1]))
    if name == "ssh":  # its command line is read with the other commands
        args = [a for f, a in zip([""] + args, args) if f[:1] == "<" or a[:1] == "<" or "Command=" in a]
    elif only_reads(g):
        return False
    return any(can_be_sweep(w) for a in args + list(g.env.values()) for w in [a] + words_of(a))


def reads_program(g):
    """Does this segment run what it is given on standard input? `xargs -I` keeps it from its command."""
    if "xargs" in map(cmd_name, g.wrappers) and xargs_holes(g.raw) and not re.search(r"\s(-a|--arg-file)", g.raw):
        return False
    if cmd_name(g.name) != "ssh":
        return cmdscan.stdin_program(g)[0]
    return any(not c or any(map(reads_program, cmdscan.scan(c).segments)) for c in ssh_command(g.argv))


def xargs_holes(raw):
    """The words `xargs -I%` / `-J %` / `-iX` / `--replace=X` replaces in this segment."""
    try:
        words = shlex.split(raw)
    except ValueError:
        words = raw.split()
    found = []
    while "xargs" in map(cmd_name, words):
        words = words[[cmd_name(w) for w in words].index("xargs") + 1:]
        for k, w in enumerate(words):
            m = re.match(r"-[A-Za-z0-9]*?[IJ](.*)|-[A-Za-z0-9]*?i(.+)|--r[a-z]*=(.+)", w, re.S)
            if m:
                found.append(m.group(1) or m.group(2) or m.group(3) or "".join(words[k + 1:k + 2]))
    return found


remote, far_opaque, _ = scan_all(
    [c for g in scanned if cmd_name(g.name) == "ssh" for c in ssh_command(g.argv)], over_ssh=True)
everything = scanned + remote
in_devops = any(
    posixpath.basename(a.rstrip("/")).lower() == "devops"
    for g in everything if g.name in ("cd", "pushd", "find") for a in g.argv
)
values = []  # (variable, a text it gets); cmdscan leaves the words of an array out, so they come from the text
for name, body in re.findall(r"(\w+)\+?=\(([^()]*)\)", cmd):
    values.append((name, re.sub(r"[\x22\x27]", "", body)))
for g in everything:
    values += list(g.env.items()) + re.findall(r"\$\{(\w+):?=([^}]*)\}", g.raw)
    values += [(m.group(1), m.group(2)) for a in g.argv for m in [re.match(r"(\w+)\+?=(.*)", a, re.S)] if m]
    loop = re.match(cmdscan.KEYWORDS_RE + r"(?:for|select)\s+(\w+)(\s+in\b)?", g.raw)
    if loop:
        values.append((loop.group(1), " ".join(g.argv[1:]) if loop.group(2) else "$1"))  # without `in` it takes the arguments
    if g.name in ("read", "mapfile", "readarray") or (g.name == "printf" and "-v" in g.argv):
        values += [(a, "$1") for a in g.argv]
finds_any = any(
    g.name == "find" and re.search(r"-(exec|ok)", " ".join(g.argv)) and not any(a in FIND_NAME_TESTS for a in g.argv)
    for g in everything)  # it runs a command on every file under the start path
named = finds_any or any(names_sweep(w) for g in everything for a in g.argv for w in [a] + words_of(a)) or any(
    names_sweep(w) for _, text in values for w in [text] + words_of(text))
carriers = {"REPLY", "MAPFILE", "reply", "_"} | {  # `$_`: the last word of the command before
    v for v, text in values for w in [text] + words_of(text)
    if names_sweep(w) or (FILLED_IN.search(w) and names_owner_sweep(FILLED_IN.sub("*", w)))}
# The word `xargs -I` replaces is a hole like the `{}` of find, also in the code of a `sh -c` under it.
holes = [re.escape(h) for h in {h for g in everything for h in xargs_holes(g.raw)} if h]
if holes and named:
    fill = lambda w: w if names_owner_sweep(w) else re.sub("|".join(holes), "{}", w)
    everything += [
        types.SimpleNamespace(name=n, argv=[fill(a) for a in g.argv], env={}, raw=g.raw, piped=False, wrappers=[], depth=g.depth)
        for g in [s for s in scanned if s.depth or xargs_holes(s.raw)] + remote for n in {g.name, fill(g.name)}]

seen = False  # a command before this one names the script
for g in everything:
    if runs_sweep(g) or (seen and g.piped and reads_program(g)) or (named and far_opaque):
        reasons.append(
            "OWNER-SWEEP|scripts/devops/sweep-orphan-worktrees.sh removes the old scratch "
            "checkouts of EVERY session, live siblings included. It is the owner's, run from "
            "a plain terminal (docs/runbooks/human-only.md section 14). Report a stranded "
            "checkout to your session main thread instead. Writing a file whose text matched? "
            "Use the Edit or Write tool."
        )
        break
    seen = seen or any(names_sweep(w) for a in g.argv for w in [a] + words_of(a))

# git -c alias.x=... x / --config-env: the alias, not the word after it, is what runs
# (`git -c alias.wr="worktree remove" wr <tree>`, `git -c alias.x="!sh" x`)
for name, args in toks:
    if name == "git" and any(
        a.lower().startswith(("-calias.", "--config-env"))  # config sections ignore case
        or (a == "-c" and k + 1 < len(args) and args[k + 1].lower().startswith("alias."))
        for k, a in enumerate(args)
    ) or (name == "git" and re.search(r"\bGIT_CONFIG_(?:COUNT|KEY_\d+|PARAMETERS)\b", cmd)):
        reasons.append(
            "NESTED-OPAQUE|`git -c alias.*` / `--config-env` defines what the subcommand runs, "
            "so the word after it says nothing about what happens. Run the real git "
            "subcommand directly."
        )
        break

def junction_check(t, t_abs):
    """Backlog 400: on Windows `git worktree remove --force` deleted THROUGH a junction into
    another checkout. So even my own tree is refused while it holds a directory link that
    leads out of it. Windows only: POSIX git unlinks a symlink without following it, and
    scratch checkouts with a symlinked node_modules are routine here."""
    if os.name != "nt":
        return
    tree = wl.native_path(t_abs)
    if tree and not os.path.isdir(tree):
        return  # nothing on disk to delete through
    links = wl.foreign_links(tree) if tree else None
    if links is None:
        reasons.append(
            "WORKTREE-JUNCTION|`git worktree remove %s`: I could not walk the tree to check it "
            "for junctions that lead out of it (unreadable, or too large to walk), so I cannot "
            "tell what --force would delete through. Remove the junctions yourself first "
            "(rmdir <link> removes a junction, not its target)." % t)
    elif links:
        reasons.append(
            "WORKTREE-JUNCTION|`git worktree remove %s`: the tree holds a junction or directory "
            "link that leads OUT of it (%s). On Windows the remove deletes through it: on backlog "
            "400 this wiped every tracked file of packages/shared in another checkout. Run "
            "`rmdir <link>` on each (removes the link, not its target), then remove the tree."
            % (t, ", ".join(links[:3])))


# ---- predicate 2: unregistering a worktree that is not mine (backlog 75/#544) -
for name, args in toks:
    if name != "git" or "worktree" not in args:
        continue
    # `git -C <dir> worktree remove .`: relative targets are read from <dir>, not cwd
    gdir, i, gdir_literal = cwd, 0, True
    while i < len(args) and args[i].startswith("-"):
        if args[i] == "-C" and i + 1 < len(args):
            gdir_literal = gdir_literal and not NONLITERAL.search(args[i + 1])
            gdir = resolve(args[i + 1], gdir)
        i += 2 if args[i] in ("-C", "-c", "--git-dir", "--work-tree", "--namespace") else 1
    if not gdir_literal:
        reasons.append(
            "WORKTREE-OPAQUE|`git -C <dir> worktree ...` with a non-literal <dir>: I cannot "
            "tell which tree the command runs in. Pass the directory as a literal."
        )
        break
    sub = ""
    for a in args[args.index("worktree") + 1:]:
        if not a.startswith("-"):
            sub = a
            break
    if sub and NONLITERAL.search(sub):
        reasons.append(
            "WORKTREE-OPAQUE|`git worktree %s` — the subcommand is NOT a literal, "
            "so I do not know whether it reads (`list`) or destroys "
            "(`remove`/`prune`). Write the subcommand explicitly." % sub
        )
        break
    if sub == "prune":
        reasons.append(
            "WORKTREE-PRUNE|`git worktree prune` unregisters ALL "
            "worktrees whose directories git considers gone — including foreign "
            "live ones. You do not see other agents and cannot judge whether their "
            "worktree is abandoned (PR #544)."
        )
        break
    if sub == "add":
        # Observation only — `add` creates a tree, it destroys nothing, so no predicate
        # fires here. Recording moved to the PostToolUse companion (backlog 227): a pre
        # hook that recorded BEFORE git ran left a line for a failed add, and could not
        # read a variable target (234) or a target behind `cd` (300). This hook now only
        # snapshots the worktree list (wl.write_pending, at the end, when nothing is
        # refused); post-bash-worktree-ledger.sh records what git really created.
        continue  # a later worktree command on the line is judged too
    if sub in ("remove", "move"):
        targets = [a for a in args[args.index("worktree") + 1:]
                   if not a.startswith("-") and a != sub and not REDIRECT_TOKEN.match(a)]
        if sub == "move":
            targets = targets[:1]  # `git worktree move <tree> <new-path>`: the tree is the first
        if not targets:
            # `xargs git worktree remove <<EOF` / `... | xargs git worktree remove`:
            # the path arrives on stdin, so whose tree it is cannot be read here
            reasons.append(
                "WORKTREE-OPAQUE|`git worktree remove` without a literal path: the path "
                "comes from stdin (xargs, a pipe, a heredoc), so I cannot tell whose tree "
                "it is. Pass each path as a literal argument, one command per tree."
            )
        if re.search(r"\b(?:xargs|find)\b", cmd):  # cmdscan unwraps both, so read the text
            # `xargs -I{} git worktree remove {}`, `find .. -exec git worktree remove {} ;`:
            # any word may be the placeholder (`-I /x/ph`), filled in at run time
            reasons.append(
                "WORKTREE-OPAQUE|`git worktree remove` under xargs / find: the path is "
                "filled in at run time, so I cannot tell whose tree it is. Pass each path "
                "as an absolute literal, one command per tree."
            )
            targets = []
        stagers = {"ln", "mv", "cp", "rsync", "install", "ditto"}
        if targets and any(cmd_name(n or "") in stagers for n, _ in toks):
            # the ownership check below reads the path as it is NOW; an `ln` (or a `mv`/`cp`
            # of a link made earlier) on the same line could turn my tree into a link to a
            # sibling's before git resolves it
            reasons.append(
                "WORKTREE-OPAQUE|`git worktree %s` in the same command as ln/mv/cp/rsync/"
                "install/ditto: a link put in place by this command could point the path at "
                "another tree after I checked it. Run the remove as a command of its own." % sub
            )
            targets = []
        for t in targets:
            # Third outcome: OWN / FOREIGN / UNKNOWN. Before this existed the
            # token "$w" was joined onto cwd, landed inside own_wt, and hit the
            # `continue` below — so "I could not check" was recorded as "I
            # checked, it is yours". That is how the 2026-09-02 cleanup loop
            # removed two live reviewer checkouts while the LITERAL form of the
            # same command was refused.
            if NONLITERAL.search(t):
                reasons.append(
                    "WORKTREE-OPAQUE|`git worktree remove %s` — the path is NOT a "
                    "literal (variable / substitution / glob). I cannot expand "
                    "it: that would mean executing it. So I do not "
                    "know WHOSE directory it is, and I may not stay silent — silence "
                    "here looks the same as \"checked, all clean\". Expand the path yourself "
                    "and pass it as an explicit literal (`echo %s`): I will let yours through and "
                    "name a foreign one. Removing a batch? One at a time." % (t, t)
                )
                continue
            t_abs = resolve(t, gdir)
            if own_wt and (t_abs == own_wt or t_abs.startswith(own_wt + "/")):
                junction_check(t, t_abs)
                continue  # removing my own worktree is fine
            t_tmp = tmp_norm(t_abs)
            # my cwd's scratch root, or my own session's root (the main thread's cwd is
            # its worktree); being below it grants nothing without a ledger line
            in_scratch = bool(ctx.scratch_root(t_tmp))
            # git's find_worktree tries a SUFFIX match first: a relative `co-A` names the
            # one worktree whose path ends in /co-A, wherever cwd is. Each tree git could
            # pick that way must be mine too, not only the path joined onto cwd.
            # Case-folded: git compares with fspathcmp, which ignores case under
            # core.ignorecase (the macOS default); folding always only finds more twins.
            suffix = t.rstrip("/").casefold()
            twins = [] if t.startswith(("/", "~")) or not suffix else [
                p for p in (wl.list_worktrees(gdir) or ())
                if p != t_tmp and (p.casefold() == suffix or p.casefold().endswith("/" + suffix))]
            if in_scratch and ctx.is_owned(t_tmp) and all(ctx.is_owned(p) for p in twins):
                junction_check(t, t_abs)
                continue  # recorded against THIS agent_id, or (main thread) my session
            if in_scratch:
                reasons.append(
                    "WORKTREE-UNRECORDED|`git worktree remove %s` — this path is in "
                    "the SHARED session scratchpad (it holds the checkouts of every agent "
                    "of the session, not only yours), and I have no record that "
                    "YOU created it. So I do not know whose it is. A record is made "
                    "after a successful `git worktree add` in this session (a literal "
                    "path or one from a variable — either way). A foreign one is stale? "
                    "Tell the session main thread: it can remove the checkouts "
                    "of its subagents; the owner removes the rest with the script "
                    "scripts/devops/sweep-orphan-worktrees.sh." % t
                )
                continue
            reasons.append(
                "WORKTREE-REMOVE|`git worktree remove %s` — this is NOT your worktree "
                "(yours: %s). On PR #544 exactly this command wiped the worktree "
                "of a reviewer waiting for the next round and threw the reviewer into the shared "
                "checkout." % (t, own_wt or own_scratch or "<not in a worktree>")
            )
        continue

# ---- predicate 3: mutating another agent tree or the shared checkout --------
# (backlog 27 / PR #493, backlog 100 / PR #551)
MUTATORS = {
    "rm", "rmdir", "mv", "cp", "tee", "truncate", "dd", "chmod", "chown",
    "ln", "install", "patch", "touch", "mkdir", "unlink", "rsync",
}
MUTATING_GIT = {
    "checkout", "restore", "reset", "clean", "stash", "apply", "revert",
    "merge", "rebase", "commit", "add", "rm", "mv", "switch", "cherry-pick", "am",
}


def is_mutating(name, args):
    if name in MUTATORS:
        return True
    if name == "sed" and any(re.match(r"-[a-dg-zA-Z]*[iI]|--i", a) for a in args):
        return True
    # `find <path> -delete` and `find <path> -exec rm {} \;` — the mutation is
    # an ARGUMENT of find. Only a mutating -exec payload counts, so
    # `find <path> -exec grep ...` stays allowed.
    if name == "find":
        if "-delete" in args:
            return True
        for i, a in enumerate(args):
            if a in ("-exec", "-execdir", "-ok") and i + 1 < len(args):
                if cmd_name(args[i + 1]) in MUTATORS:
                    return True
    if name == "git":
        return git_sub(args) in MUTATING_GIT  # `git -C <dir> clean`: -C takes a value
    return False


def sed_programs(name, args, live=r"[*?\[{(~$`<]"):
    """Indexes of the words of a `sed` that are its program, not a file (backlog 582): the
    word after `-e`, or the first operand when no option before it could carry a program.
    Only a word that is a program in GNU and in BSD sed. They differ in two ways: BSD takes the
    word after a bare `-i` as its suffix (`-i -e FILE`), and reads no option after an operand
    (`p a -e FILE`). Any option shape not listed ends the reading. An unquoted glob or expansion
    anywhere in the command exempts nothing: it may put a file in the program's place."""
    if name != "sed" or re.search(live, unquoted(cmd)):
        return set()
    found, first, suffix_empty = set(), None, False
    for i, a in enumerate(args):
        suffix = i > 0 and args[i - 1] == "-i" and i - 1 not in found
        if i in found:
            continue
        if re.fullmatch(r"-[nErsuz]*e", a) and not suffix:
            found.add(i + 1)
        elif a.startswith("-") and not re.fullmatch(r"-[nErsuz]+|-i.*", a):
            break
        elif a and not a.startswith("-"):
            # After a bare `-i` it is GNU's program and BSD's suffix, a file in neither. After
            # `-i ''` it is BSD's program but GNU's first file: exempt only when it is no path out.
            # `/^msgid/d` is none: nothing opens a path whose first folder does not exist. Python on
            # Windows does not see Git Bash's `/tmp` or `/c`: there a plain name counts as a folder.
            # `5a\` and a line of text: a `..` in the text is a word of it. So it is in a whole
            # `s#../a#b#`; there Windows is left out, it takes `x/..` away without a look at `x`.
            text = re.match(r"[^/\n]*[aic]\\\n[^/]*" + (
                r"|s([#|,@!%:;+])(?=(?:(?!\1)[^\\\n]|\\.)*\1(?:(?!\1)[^\\\n]|\\.)*\1[gpIi\d]*\Z)[^/]*/" if os.name == "posix" else ""), a)
            top = re.match("/([^/]*)", a)
            missing = top and not os.path.lexists(top.group()) and (os.name == "posix" or re.search(r"[^\w.-]", top[1]))
            if not suffix_empty or text and not os.path.lexists(text.group()) or not re.search(r"(^|/)\.\.(/|$)" if missing else r"^[/.~]|(^|/)\.\.(/|$)", a):
                first = i
            break
        elif not a:
            if not suffix:
                break
            suffix_empty = True
    if first is not None and all(re.fullmatch(r"-[nErsuz]+|-i.*", a) for a in args if a.startswith("-")):
        found.add(first)
    return {i for i in found if i < len(args) and not args[i].startswith("-")}


def opens_no_path(word):
    """A quoted `/^msgid "a b"$/d`: an address, whatever else the command holds. No folder has the
    name of its first part, and nothing in it can expand or climb to another folder."""
    top = re.match(r"/([^/]*[^/\w.-][^/]*)", word)
    return bool(top) and not os.path.lexists(top.group()) and word not in unquoted(cmd) and any(q + word + q in cmd for q in "\x22\x27") and not re.search(
        r"\$[\w{(]|\x60|(^|/)\.\.(/|$)", word)


def path_words(name, args):
    """The words of a mutator that may name a path. A sed program may write a file itself
    (`w <file>`, `s/a/b/w <file>`): the text after each `w` of it is judged as that file."""
    skip = sed_programs(name, args)
    if name == "sed":
        skip |= {i for i, x in enumerate(args) if opens_no_path(x)}
    return [x for i, x in enumerate(args) if i not in skip and not x.startswith("-")] + [
        m for x in args if name == "sed" for m in re.findall(r"(?=[wW][ \t]*(\S*\w[^\n]*))", x)]


mutating = any(is_mutating(n, a) for n, a in toks)
# a redirect into a path is a mutation regardless of the command doing it. A quoted
# word is data unless it is the target itself (`sed "s|a|b 2>\&1|"` redirects nothing),
# so quoted spans are blanked first; nested code is read through the scanned segments.
# An escaped character outside quotes is matched first and kept, so `\x27` or `\"` there
# opens no span: `echo \x27 > f \x27` still redirects into f. `$\x27...\x27` is ANSI-C
# quoted, where a backslash escapes the closing quote too.


WRITES_TO = re.compile(r">>?(?:&?[|!]|&(?![\d-]))?[^\S\n]*([^\s;|&()]+)")
redirect_targets = WRITES_TO.findall(
    "\n".join([unquoted(naive)] + [unquoted(g.raw) for g in scanned]))

# ---- predicate 4: writing the ownership ledger by hand (backlog 423) ---------
# The ledger and the pending snapshots sit in the session scratchpad, which every
# sibling can write. A line appended by hand ("<my id>\t<sess>\t<victim path>") would
# make a sibling's tree "mine". Decided by NAME: a mutator or a redirect whose target
# word names the ledger file or the pending directory. Reading it (cat, grep) is not
# gated. Interpreter writes, a path held in a variable and the Write/Edit tools are
# stated gaps (lib/worktree_ledger.py).
LEDGER_WORD = re.compile(r"(?:^|[/=])\.cross-agent-(?:worktree-owners|pending)(?:/|$)", re.I)  # APFS folds case
LEDGER_NAMES = (".cross-agent-worktree-owners", ".cross-agent-pending")


NONLITERAL_CD = re.compile(r"[$`*?\[{]")
GLOB_SCAN_CAP = 5000  # paths one glob may yield before it counts as "cannot evaluate"


def _glob_hits_ledger(pattern):
    """Expand a glob as bash does (no dotglob: python's glob also skips a leading dot unless
    the pattern spells it). True: it reaches the ledger family; False: it does not (an
    unmatched glob stays literal in bash); None: past the cap, cannot say.
    The ledger family counts as PRESENT in every scratch root even when it is not on disk
    yet: this hook writes `.cross-agent-pending/` after it decides and the post hook creates
    the ledger, so `git worktree add X; echo > $S/.cross-agent-p*/*` would expand at run
    time to a snapshot that did not exist when it was judged."""
    import fnmatch, glob as globmod
    for n, m in enumerate(globmod.iglob(pattern)):
        if n >= GLOB_SCAN_CAP:
            return None
        if any(c in LEDGER_NAMES for c in m.split("/")):
            return True
    comps = pattern.split("/")
    for i in range(1, len(comps)):
        c = comps[i]
        if not c.startswith(".") or not any(fnmatch.fnmatchcase(x, c) for x in LEDGER_NAMES):
            continue  # without dotglob only a pattern spelling the leading dot reaches it
        prefix = "/".join(comps[:i]) or "/"
        for n, d in enumerate(globmod.iglob(prefix) if re.search(r"[*?\[]", prefix) else [prefix]):
            if n >= GLOB_SCAN_CAP:
                return None
            for e in {tmp_norm(posixpath.normpath(d)), tmp_norm(os.path.realpath(d))}:
                r = wl.root_of(e)  # by realpath too: a link to a root reaches its ledger
                if r and r[0] == e:
                    return True
    return False


def names_ledger(word, bases):
    """The word names the ledger or the pending dir, also through quotes split inside the
    word, backslashes, or a glob/brace the shell would expand to it (`.cross-agent-w*`,
    `{/x/.cross-agent-worktree-owners,y}`). A word with too many brace alternatives fails
    closed. The pattern rule comes first: a component that could match a ledger name by
    fnmatch. Only such a glob may then be CLEARED by expanding it on the filesystem from
    each directory in `bases` (cwd and literal `cd` targets; None when the shell does not
    expand this word or the line could change the disk first): `rm -rf ./.c*` outside a
    scratch root matches no ledger. A variable, `**`, more than two glob components or
    more than GLOB_SCAN_CAP paths keep the refusal. A component that is ONLY glob characters
    (`*`) does not count there: a shell does not match a leading dot with it unless dotglob
    is set, and refusing `rm -rf *` everywhere is not this predicate's job (stated gap)."""
    import fnmatch
    w = re.sub(r"[\x22\x27\\]", "", word)
    var = re.compile(r"\$\{[^{}]*\}|\$\w+")
    has_var = bool(var.search(w)) or "`" in w
    # a parameter expansion may hold any text: read it as `*` (`${X}.cross-agent-w*` matches)
    w = var.sub("*", w)
    alts = cmdscan.brace_alternatives(w)
    if alts is None:
        return True  # more alternatives than this expands: fail closed
    for alt in alts:
        if LEDGER_WORD.search(alt) or ("{" in alt and ".cross-agent-" in alt.lower()):
            return True  # a brace left after expansion is a parse this may get wrong: fail closed
        if not re.search(r"[*?\[]", alt):
            continue
        could = False
        for comp in re.split(r"[/=]", alt):
            if not re.search(r"[*?\[]", comp) or re.fullmatch(r"[*?]*", comp):
                continue
            if any(fnmatch.fnmatchcase(n, comp) for n in LEDGER_NAMES):
                could = True
        if not could:
            continue  # the pattern cannot reach a ledger name: no filesystem walk at all
        # The disk may clear it only when the walk is small and cannot be fooled: no `**`
        # (zsh recurses) and at most two glob parts.
        if (has_var or bases is None or "**" in alt
                or sum(1 for c in alt.split("/") if re.search(r"[*?\[]", c)) > 2):
            return True
        a = os.path.expanduser(alt) if alt.startswith("~") else alt
        pats = [a] if a.startswith("/") else [posixpath.join(b, a) for b in bases]
        verdicts = [_glob_hits_ledger(x) for x in pats]
        if True in verdicts or None in verdicts:
            return True
    return False


# Redirect targets re-read per segment through shlex: redirect_targets above comes from
# unquoted(), which blanks a quoted span, so `>> .cross-'agent'-worktree-owners` reached
# this predicate as `.cross-`. shlex joins the split quotes back into one word and keeps
# a `>` inside a quoted word part of that word, not a redirect. g.raw holds no heredoc
# body (cmdscan keeps bodies in g.heredocs), so a segment with one is read like any other.
# `$'...'` is re-spelled in plain quoting first (shlex does not know it). Any punctuation
# token holding `>` is a redirect (`>`, `>>`, `>|`, `&>`, `<>`, `2>` split as `2` `>`, `;>>`).
# Text shlex cannot read fails closed when it mentions the ledger family at all.
def _shlex_redirect_targets(g):
    text = cmdscan._ansi_c_alt(g.raw) or g.raw
    try:
        lex = shlex.shlex(text, posix=True, punctuation_chars=True)
        lex.whitespace_split = True
        words = list(lex)
    except ValueError:
        flat = re.sub(r"[\x22\x27\\]", "", text)
        return [".cross-agent-pending/"] if ".cross-agent-" in flat.lower() else []
    # shlex leaves the `!` of zsh's `>!` as a word, or on the file name
    return [w for i in range(len(words) - 1) if ">" in words[i] and not words[i].strip("<>|&;()")
            for w in [words[i + 1].lstrip("!")] + (words[i + 2:i + 3] if words[i + 1] == "!" else []) if w]


raw_targets = [t for g in scanned for t in _shlex_redirect_targets(g)]
# Where a relative glob is expanded: cwd, then each literal `cd`/`pushd` target resolved in
# order. The disk may answer only when nothing on the line can change the expansion before
# it runs: one segment besides literal `cd`s (a `mkdir`/`ln`/script earlier on the line
# could create what the glob then reaches). Otherwise None: the pattern rule decides.
glob_bases = [ctx.cwd or cwd]
for view in ([first_token(s) for s in segments], [first_token(g.raw) for g in scanned]):
    if sum(1 for n, _ in view if cmd_name(n or "") not in ("cd", "pushd")) > 1:
        glob_bases = None
for n, a in [first_token(g.raw) for g in scanned] if glob_bases else ():
    if cmd_name(n or "") in ("cd", "pushd"):
        d = a[0] if a else "~"
        if NONLITERAL_CD.search(d) or d.startswith("-") or len(a) > 1:
            glob_bases = None  # `cd -`, `cd -P x`, a variable: the directory is unknown
            break
        glob_bases.append(posixpath.normpath(posixpath.join(glob_bases[-1], os.path.expanduser(d))))
# Only a glob the SHELL expands may be judged on disk. A quoted or escaped one reaches the
# program as a pattern (`find -name '.cross-agent-w*' -exec ...`): the pattern rule decides.
UNQ = "\n".join([unquoted(cmd)] + [unquoted(g.raw) for g in scanned])


@functools.lru_cache(maxsize=None)  # one word can stand in a command thousands of times
def bases_for(word):
    hit = re.search(r"(?:^|[\s=;|&(<>])" + re.escape(word) + r"(?=$|[\s;|&)<>])", UNQ, re.M)
    return glob_bases if hit else None


ledger_hits = [t.strip("\x22\x27") for t in redirect_targets + raw_targets
               if names_ledger(t, bases_for(t))]
for n, a in toks:
    if is_mutating(n, a):
        # a sed program may write a file itself (`w <file>`): one that names the ledger stays.
        # `sed '11s/.*/x/' $F`: a `$F` can make the program a file, but with no unquoted glob in the
        # command its quoted `*` stays a plain character, so it names no ledger file
        skip = {i for i in sed_programs(n, a, r"[*?\[{(~`<]") if "cross-agent" not in a[i].lower()}
        ledger_hits += [x for i, x in enumerate(a) if i not in skip and names_ledger(x, bases_for(x))]
if ledger_hits:
    reasons.append(
        "LEDGER-WRITE|the command writes to the worktree ownership ledger (%s). Only the "
        "hooks maintain it: a line appears by itself after a successful `git worktree add`. "
        "A line added by hand would make a foreign checkout \"yours\" (backlog 423)."
        % ", ".join(sorted(set(ledger_hits))[:3])
    )

if mutating or redirect_targets:
    # read without heredoc bodies: a note that names a worktree path is not a mutation of it
    seen = "\n".join([naive] + [g.raw for g in scanned]).replace(chr(92), "/")
    referenced = set(re.findall(r"/\.claude/worktrees/([^/\s\"\x27;|&()]+)", seen))
    referenced |= set(re.findall(r"/\.t3/worktrees/[^/\s\"\x27;|&()]+/([^/\s\"\x27;|&()]+)", seen))
    foreign = sorted(s for s in referenced if s != own_seg)
    if foreign:
        reasons.append(
            "FOREIGN-WORKTREE|the command mutates another agent's tree "
            "(.claude/worktrees/%s; yours — %s). On PR #551 a reviewer did exactly this: "
            "rolled back a file in the LIVE worktree of a working coder for a redness "
            "check." % (", ".join(foreign), own_seg or "<not in a worktree>")
        )
    elif repo_root:
        # mutation aimed at the shared checkout itself (not via .claude/worktrees/)
        # The redirect regex reads raw text, so a quoted target keeps its quotes.
        cand = [t.strip("\x22\x27") for t in redirect_targets]
        for n, a in toks:
            if is_mutating(n, a):
                # the git dir of my own worktree is inside the shared checkout, and only git may write there
                cand += [w for w in path_words(n, a) if cmd_name(n) != "git" or not own_wt
                         or os.path.realpath(tree_of(to_posix(w))).lower() != os.path.realpath(own_wt).lower()]
        hits = []
        for c in map(to_posix, cand):
            if not c.startswith("/"):
                continue
            c_norm = posixpath.normpath(c)
            if c_norm.lower().startswith(repo_root.lower() + "/") and "/.claude/worktrees/" not in c_norm:
                hits.append(c)
        if hits:
            reasons.append(
                "SHARED-CHECKOUT|the command mutates the SHARED checkout by absolute "
                "path (%s), not your worktree (%s). This is the recurring "
                "MAIN contamination (zone-of-write.md FM-2)."
                % (", ".join(sorted(set(hits))[:3]), own_wt)
            )
    if in_t3 and not foreign:
        # T3 keeps every worktree of a project side by side, so a directory above
        # mine (`rm -rf ~/.t3/worktrees`, `rm -rf ..`) holds the trees of others too.
        # A relative path is read from cwd, also after a `cd`: the `cd` can fail, and then the
        # command runs here. After a `cd` out of the worktree, write such a path in full.
        cand = [t.strip("\x22\x27") for t in redirect_targets]
        for n, a in toks:
            if is_mutating(n, a):
                cand += path_words(n, a)
        def braces(s):
            # bash brace expansion, so `{..,x}/t3-y` and `..{/t3-y,}` are judged as each word it makes.
            m = re.search(r"\{([^{}]*,[^{}]*)\}", s)
            if not m:
                return [s]
            return [y for alt in m.group(1).split(",")
                    for y in braces(s[:m.start()] + alt + s[m.end():])][:64]
        up = []
        for c, w in [(c, y) for c in cand for y in braces(c)]:
            # `~+` is $PWD and `~-` is $OLDPWD; expanduser leaves both alone.
            # An escaped character is that character (`\\n`, a backtick): to_posix would read its
            # backslash as a separator, and one in front as the root directory.
            w = re.sub(r"^\\+(?=\.|[^\\/]*$)|\\(?=\x60)", "", w)
            w = re.sub(r"^~\+(?=/|$)", cwd, re.sub(r"^~-(?=/|$)", "$OLDPWD", w))
            p = to_posix(os.path.expandvars(os.path.expanduser(w) if w.startswith("~") else w))
            # A glob or an unknown variable (`../*`, `$X/y`) is judged by the directory
            # of its literal prefix; with no literal prefix, by the current directory.
            g = re.search(r"[*?\[$\x60]", p)
            if g:
                pre = p[:g.start()]
                # `..$X` is `..` itself when X is empty.
                p = pre if pre.endswith("/") or posixpath.basename(pre) in (".", "..") else posixpath.dirname(pre)
            p = posixpath.normpath(posixpath.join(cwd, p or ".")).lower().rstrip("/")
            mine = own_wt.lower().rstrip("/")
            if mine.startswith(p + "/") or (
                    (p + "/").startswith(posixpath.dirname(mine) + "/")
                    and p != mine and not p.startswith(mine + "/")):
                up.append(c)
        if up:
            reasons.append(
                "FOREIGN-WORKTREE|the command changes a directory above or next to "
                "your T3 worktree (%s), where the worktrees of other agents are. Yours: %s."
                % (", ".join(sorted(set(up))[:3]), own_wt)
            )

# ---- which tree each git command acts on ---------------------------------------
def under(p, top):
    return bool(p and top) and (p == top or p.startswith(top.rstrip("/") + "/"))


# `[[ a > b ]]` and `(( n > 3 ))` compare, they write no file, but cmdscan reads a redirect there.
# Only a plain one that stands where a command starts is taken out. Text that can hold code or shift the
# quotes (`$(`, a heredoc) keeps the command as it is, and then the comparison still counts as a write.
COMPARISON = re.compile(
    r"\\.|\x22(?:\\.|[^\x22\\])*\x22|\x27[^\x27]*\x27|(?<![^\s;&|()])#[^\n]*"
    r"|(?P<lead>(?:\A|;|\n|&&|\|\|)[ \t]*(?:(?:if|elif|while|until|then|do|else|for|time|!|\{)[ \t]+)*)"
    r"(?:\[\[\s(?:[^()\x22\x27\x60;\n\\]|\x22[^\x22\\]*\x22|\x27[^\x27]*\x27){0,2000}?\s\]\](?=[\s;&|)]|\Z)"
    r"|\(\([^()\x22\x27\x60\n\\]{0,2000}\)\))", re.S)
judged_text, judged = cmd, scanned
if re.search(r"\[\[|\(\(", cmd) and not re.search(r"[$<>]\(|\$[{\x27]|\x60|<<", cmd):
    judged_text = COMPARISON.sub(lambda m: m.group() if m["lead"] is None else m["lead"] + ":", cmd)
    judged = scan_all([judged_text])[0]

OPERATOR = re.compile(r"\s*(&&|\|\|?|&|;|)\s*")
PUNCTUATION = re.compile(r"[\s;&|(){}]*")


def without_bodies(text, at, bodies):
    """`text` without the heredoc bodies below the line of `at`, None when they do not stand there."""
    start = text.find("\n", at) + 1
    end = start
    for body in bodies:
        lines = body.split("\n") if body or text.startswith("\n", end) else []
        m = re.compile("".join(r"\t*%s\n" % re.escape(x) for x in lines) + r"[^\n]+(?:\n|\Z)").match(text, end)
        if not start or not m:
            return None
        end = m.end()
    return text[:start] + text[end:]


@functools.lru_cache(maxsize=None)
def operators():
    """((operator, the text since the segment before) for each judged segment, the command without
    substitutions and heredoc bodies, whether every body is out of it). The operator is "" for a new line
    or the start, None when the text does not show it (nested code, a reordered reading)."""
    joined = cmdscan.join_continuations(judged_text)
    rest = cmdscan._extract_substitutions(joined, cmdscan._heredoc_literal_spans(joined))[0]
    out, at, before, cuts, placed_raw = [], 0, None, 0, set()
    for g in judged:
        op, gap = None, ""
        if not g.depth:
            m = OPERATOR.match(rest, at)
            far = PUNCTUATION.match(rest, at).end()
            found = rest.find(g.raw, at)
            if found == m.end():
                op = m.group(1)
            elif found >= 0:
                gap = rest[at:far if rest.startswith(g.raw, far) else found]
                found = at + len(gap)
            elif before is not None and g.raw == before[0]:
                op = before[1]  # a second reading of the same segment
            elif g.raw in placed_raw and PUNCTUATION.fullmatch(rest, at):
                op = ""  # the text is used up: a second reading of the whole command
            before = (g.raw, op)
            if found >= 0:
                placed_raw.add(g.raw)
                at = found + len(g.raw)
                cut = without_bodies(rest, at, g.heredocs) if g.heredocs else rest
                if cut is not None:
                    rest, cuts = cut, cuts + len(g.heredocs)
        out.append((op, gap))
    return out, rest, len(re.findall(r"(?<!<)<<(?!<)", rest)) == cuts


BLOCKS = {"{": "}", "(": ")", "if": "fi", "for": "done", "while": "done", "until": "done", "select": "done"}


def steps():
    """For each judged segment the [token, held] pairs between it and the one before (operators and
    brackets, or None for text this cannot read), and whether it stands in a block. A token is held when its
    block is joined by `&&` to what is before (`cd a && { x; y; }`) and holds no `cd`: all of it runs where
    the block starts."""
    out, inside, flat, opened, last = [], [], [], [], None
    gaps, text, sound = operators()
    sound = sound and not re.search(r"\bcase\b|\bfunction\b|\bcoproc\b|\(\s*\)|(?<!\S)#", text)
    for g, (op, gap) in zip(judged, gaps):
        plain = gap and PUNCTUATION.fullmatch(gap) and not re.search(r"\(\s*\)", gap)
        if g.depth:
            marks = []
        elif op is not None:
            marks = [op or "\n"]
        elif plain:
            marks = re.findall(r"&&|\|\|?|&|;|\n|[(){}]", re.sub(r"(&&|\|)\s+", r"\1 ", gap))
        else:
            marks, sound = re.findall(r"[()]", gap) + [None], False
        out.append([[t, False] for t in marks])
        at = len(flat)
        flat += out[-1]
        words = [] if g.depth else g.raw.split()
        for i, t in enumerate([*marks, *words]):
            if i < len(marks) and t not in ("{", "}", "(", ")"):
                last = t
            elif t in BLOCKS:
                opened.append([BLOCKS[t], last == "&&", min(at + i + 1, len(flat)), False])
                last = None
            elif t in BLOCKS.values():
                kind, joined, start, moves = opened.pop() if opened else (None, False, 0, True)
                sound = sound and kind == t
                for pair in flat[start:min(at + i, len(flat))] if sound and joined and not moves else ():
                    pair[1] = True
                last = None
            elif t not in ("then", "do", "else", "elif", "!", "time"):
                last = None
                break
        if cmd_name(g.name or "") in ("cd", "pushd", "popd"):
            for block in opened:
                block[3] = True
        inside.append(any(b[0] != ")" for b in opened))
    for _, joined, start, moves in opened:  # closed after the last segment
        for pair in flat[start:] if joined and not moves else ():
            pair[1] = True
    return out if sound else [[[t, False] for t, _ in pairs] for pairs in out], inside


UNKNOWN_DIR = re.compile(r"[$\x60]|^~[-+\d]|^[-+]\d*$")
HERE = re.compile(r"(?:~\+|\$(?:PWD|\{PWD\}))(?=/|\Z)")
BACK = re.compile(r"-\Z|(?:~-|\$(?:OLDPWD|\{OLDPWD\}))(?=/|\Z)")


def step(word, base):
    """The directory `cd word` enters from base; None when the text does not say. A glob stays in it
    as text: the folder above it is what the predicates below compare."""
    word = HERE.sub(".", word, count=1) if HERE.match(word) else word
    if UNKNOWN_DIR.search(word) or base is None and not to_posix(word).startswith(("/", "~")):
        return None
    return resolve(word, base)


def few(dirs):
    """Each directory once. A chain of `cd a; cd b; ...` doubles the candidates at every step, so
    past 64 only the ends stay: every `cd` worked, or none did."""
    dirs = list(dict.fromkeys(dirs))
    return dirs if len(dirs) <= 64 else dirs[:32] + dirs[-32:]


ENTERED = set()  # every directory a `cd` names, also one that a later `cd` leaves


def env_dir(g):
    """The word of `env -C <dir>` before the command, else None."""
    words = g.raw.split() if "env" in g.wrappers else []
    try:
        words = shlex.split(g.raw) if words else []
    except ValueError:
        pass
    at = next((i + 1 for i, w in enumerate(words) if cmd_name(w) == "env"), len(words))
    while at < len(words) and (words[at].startswith("-") or "=" in words[at]):
        a, after = words[at], (words[at + 1:] + [""])[0]
        m = re.match(r"--c[a-z]*(?:=(.*))?\Z|-[i0v]*C(.*)", a, re.S)
        if m:
            return m.group(1) or m.group(2) or after
        at += 2 if a in ("-u", "--unset", "-P", "-S", "--split-string") else 1
    return None


@functools.lru_cache(maxsize=None)
def placed(reading="any"):
    """(candidate directories, segment) for every segment but `cd`/`pushd`/`popd`, in order:
    the last literal `cd`/`pushd` before it (`popd` restores), else cwd; None when a
    non-literal `cd` or `cd -` hides it. cmdscan flattens `( )`, so `(cd a); git x` would
    read as running in `a`: when the line has a parenthesis, the dir before each `cd` stays
    a candidate too (refuse if any candidate refuses). The two other readings also follow a nested
    `cd`, and leave a `cd` at the `)` of its group. "written" takes every `cd` as done. For "sure" it can
    fail, so only what `&&` joins to it surely runs there (`cd /nope; rm x` runs here), and a `)` that
    may close no group (`case`, a comment, text not found) keeps both directories. It also follows `cd -`.
    `env -C <dir>` adds its directory: a redirect on that line still starts from the shell's own."""
    gaps, text, clean = operators()
    strict, exact = reading == "sure", reading != "any" and clean  # a heredoc body can hold a `)`
    out, paren, groups = [], not exact and ("(" in cmd or ")" in cmd), []
    bases, stack, inner, doubt, after_cd, old = [cwd], [], [], [], False, [cwd]
    for g, (op, gap), marks in zip(judged, gaps, steps()[0]):
        loose = strict and ("#" in gap or re.search(r"\bcase\b", text))
        for t, held in marks:
            if t == "(" and exact:
                groups.append((bases, doubt, old))
            elif t == ")" and groups:
                left = few(bases + doubt) if loose else []
                bases, doubt, old = groups.pop()
                bases = few(bases + left)
            elif strict and not held and t not in ("&&", "{", "}", "(", ")") and not (t == "|" and not after_cd):
                bases, doubt = few(bases + doubt), []
        paren = paren or strict and not g.depth and op is None and not gap and "(" in cmd
        name = cmd_name(g.name or "")
        entered = []
        if name in ("cd", "pushd"):
            words = cmdscan._strip_redirects(list(g.argv))[0]
            words = [a for a in words if a == "-" or not a.startswith("-")] or ["~" if name == "cd" else "-"]
            back = BACK.match(words[0]) if strict else None
            entered = ([step("." + words[0][back.end():], b) for b in old] if back
                       else [step(words[0], b) for b in bases + inner])
        if reading == "written":
            ENTERED.update(d for d in entered if d)
        if g.depth:
            inner = few(inner + entered) if reading != "any" else []
            out.append((few(bases + inner), g))
            continue
        inner = []
        after_cd = name in ("cd", "pushd", "popd")
        old = bases if after_cd else old
        if name == "popd":
            bases = stack.pop() if stack else bases  # an empty stack: popd fails, dir unchanged
        elif after_cd:
            if name == "pushd":
                stack.append(bases)
            doubt = few(doubt + bases)
            stays = paren or strict and (op in ("|", "||", None) or re.match(r"\s*(?:(?:[a-z]+|\{)\s+)*!\s", g.raw))
            bases = few(entered + (bases if stays else []))
        else:
            to = env_dir(g)
            inner = few(bases + [step(to, b) for b in bases]) if to is not None else []
            out.append((inner or bases, g))
    return out


@functools.lru_cache(maxsize=None)
def git_runs(reading="any"):
    """(candidate git dirs, subcommand, its args) for every git segment, in order. The dir
    is `-C <literal>`, else the one placed() gives; None when a non-literal `-C` hides it. A
    `--git-dir`/`--work-tree` (or GIT_DIR=, GIT_WORK_TREE= before git or exported) adds the tree it names; only
    both together replace the dir, since one alone leaves the other to be found from it. Redirect tokens are dropped. Wrappers and assignments
    (`env X=1 git`, `command git`) are already unwrapped by cmdscan."""
    out = []
    for bases, g in placed(reading):
        if cmd_name(g.name or "") != "git":
            continue
        whole = [a for a in g.argv if not REDIRECT_TOKEN.match(a)]
        plain = cmdscan._strip_redirects(g.argv)[0]  # also without the word after `> `
        given = ["--%s=%s" % (k, g.env[v]) for k, v in (("git-dir", "GIT_DIR"), ("work-tree", "GIT_WORK_TREE"))
                 if g.env.get(v)]
        for args in [whole] + [plain] * (plain != whole):
            args, gdirs, i, repo, tree = given + args, list(bases), 0, None, None
            while i < len(args) and args[i].startswith("-"):
                if args[i] == "-C" and i + 1 < len(args):
                    gdirs = [step(args[i + 1], d) for d in gdirs]
                elif args[i].startswith(("--git-dir", "--work-tree")):
                    word = args[i].partition("=")[2] if "=" in args[i] else (args[i + 1:] + [""])[0]
                    if args[i].startswith("--work-tree"):
                        tree = word
                    else:
                        repo = word
                i += 2 if args[i] in ("-C", "-c", "--git-dir", "--work-tree", "--namespace") else 1
            # git reads both paths from the directory after every `-C`, also a later one
            trees = [step(tree, d) for d in gdirs] if tree is not None else []
            repos = [tree_of(step(repo, d)) for d in gdirs] if repo is not None else []
            gdirs = list(dict.fromkeys(([] if trees and repos else gdirs) + trees + repos))
            out.append((gdirs, args[i] if i < len(args) else "", args[i + 1:]))
    return out


def git_out(gdir, *argv):
    native = wl.native_path(gdir)  # native Windows python cannot run git -C /c/...
    if native is None:
        return None
    try:
        r = subprocess.run(["git", "-C", native, *argv], capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=10,
                           env={k: v for k, v in os.environ.items() if not k.startswith("GIT_")})
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
    return r.stdout if r.returncode == 0 else None


def norm(p):
    return tmp_norm(posixpath.normpath(to_posix(p.strip())))


# ---- predicate 5: two worktrees on one branch ref (backlog 104, 143) ----------
# `git checkout -B b` / `switch -C b` / `branch -f b` force-move b. When ANOTHER worktree has
# b checked out, its HEAD moves with the ref while its files stay behind, and the next commit
# there lands on top of the other agent's work. PROBED 2026-12-15 on git 2.54: git refuses
# all three itself ("already used by worktree"), but `checkout --ignore-other-worktrees -B b`
# succeeds, and the incidents of 2026-08/09 ran on a git that let `-B` through. A search for
# a marker, not a resolution: a non-literal branch name, or a git dir / listing this hook
# cannot read, is allowed (stated gap; git's own check still applies). Options are read the
# way git's parse-options reads them: short groups (`-fB b`, `-qBb`) and unique long-option
# prefixes (`--force-c b`, `--forc`).
def long_is(a, full, shortest):
    name = a.partition("=")[0]
    return len(name) >= len(shortest) and full.startswith(name)


def short_flag(args, letter, takes):
    """The value of short option `letter` in args (own word, group tail, or next word),
    "" when it is present with no value, None when absent. `takes` lists the letters
    whose value ends a group."""
    k = 0
    while k < len(args):
        a = args[k]
        if a == "--":
            return None
        if a.startswith("-") and not a.startswith("--") and len(a) > 1:
            for j, ch in enumerate(a[1:]):
                if ch == letter:
                    tail = a[2 + j:]
                    return tail if letter in takes and tail else (
                        (args[k + 1] if k + 1 < len(args) else "") if letter in takes else "")
                if ch in takes:
                    k += 0 if a[2 + j:] else 1  # the next word is that option's value
                    break
        k += 1
    return None


def forced_branch(sub, args):
    if sub == "checkout":
        return short_flag(args, "B", "bB") or None
    if sub == "switch":
        for k, a in enumerate(args):
            if a == "--":
                break
            if a.startswith("--") and long_is(a, "--force-create", "--force-"):
                return a.partition("=")[2] or (args[k + 1] if k + 1 < len(args) else None)
        return short_flag(args, "C", "cC") or None
    if sub == "branch":
        longs = [a for a in args if a.startswith("--")]
        force = short_flag(args, "f", "u") is not None or any(long_is(a, "--force", "--forc") for a in longs)
        other = any(short_flag(args, ch, "u") is not None for ch in "dDmMcC") or any(
            long_is(a, full, full[:5]) for a in longs for full in ("--delete", "--move", "--copy"))
        if force and not other:
            pos = [a for a in args if not a.startswith("-")]
            return pos[0] if pos else None
    return None


for gdirs, sub, rest in git_runs():
    b = forced_branch(sub, rest)
    if not b or NONLITERAL.search(b):
        continue
    for gdir in [d for d in gdirs if d]:
        listing, top = git_out(gdir, "worktree", "list", "--porcelain"), git_out(gdir, "rev-parse", "--show-toplevel")
        if listing is None or top is None:
            continue
        holder, wt = None, None
        for line in listing.split("\n"):
            if line.startswith("worktree "):
                wt = norm(line[len("worktree "):])
            elif line == "branch refs/heads/" + b and wt != norm(top):
                holder = wt
        if holder:
            reasons.append(
                "SHARED-BRANCH-REF|`git %s` force-moves branch `%s`, which the worktree at %s has "
                "checked out. Two trees on one ref: that tree's HEAD moves with it while its files "
                "stay behind, and the next commit there lands on top of yours (backlog 104, 143). "
                "Take your own branch from the tip instead: `git switch -c <own-name> origin/%s`."
                % (sub, b, holder, b))
            break
    if reasons and reasons[-1].startswith("SHARED-BRANCH-REF|"):
        break


# ---- predicate 6: an agent moving a directory it shares (backlog 312) ----------
# A read-only agent gets no worktree (agent-isolation.md rule 2): it runs in the directory
# of the thread that dispatched it. A checkout there moves THAT thread's HEAD. Measured on
# PR #1102: the orchestrator was left on a reviewer's `refs/pr/1102` and built a commit on
# the wrong base. Decided per git dir, not by cwd alone. Never shared: a scratch root (any
# session's: it is not a dispatcher's directory, and whose tree it is stays the ledger's
# question) and my own `.claude/worktrees/agent-<my agent_id>` (the harness slug: `agent-<id>`,
# older builds `agent-<first 8>`). Shared: anything else when I have no tree of my own (cwd
# not in my agent tree, not in a scratch root, not outside CLAUDE_PROJECT_DIR, the last
# meaning an explicit `cwd=`); and, for everyone, CLAUDE_PROJECT_DIR, the repository's main
# checkout and any other `.claude/worktrees/` or `.t3/worktrees/` tree. The main thread (no agent_id) is never gated
# here. A git dir hidden by a non-literal `cd`/`-C` is allowed (stated gap, as for ordinary
# mutators). Not covered: `gh pr checkout`, delegate_task children (they carry no agent_id),
# and the HEAD movers outside this list (merge, rebase, pull, stash).
project_dir = norm(os.environ.get("CLAUDE_PROJECT_DIR", "")).rstrip("/")
project_dir = "" if project_dir in (".", "") else project_dir
slug = re.search(r"/\.claude/worktrees/agent-([A-Za-z0-9]{8,})(?:/|$)", ctx.cwd)
own_tree = ctx.cwd[:slug.end(1)] if slug and agent_id.startswith(slug.group(1)) else ""
no_tree = not (own_tree or own_scratch or (project_dir and not under(ctx.cwd, project_dir)))


@functools.lru_cache(maxsize=None)
def shared_tops():
    """The checkouts an agent shares: the project directory and the repository's main checkout.
    CLAUDE_PROJECT_DIR can be unset or name a T3 worktree, so git is asked too."""
    tops = {project_dir, norm(repo_root) if repo_root else ""}
    for d in {project_dir, ctx.cwd} - {""}:
        found = (git_out(d, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir") or "").split("\n")
        if len(found) < 2:
            continue
        top, main = norm(found[0]), norm(re.sub(r"/\.git$", "", found[1]))
        given = d == ctx.cwd and not (no_tree or own_tree or own_scratch)  # `cwd=` into a clone of its own
        tops |= {top} if d == ctx.cwd and no_tree else set()
        tops |= {main} if not (given and main == top) else set()
    return tops - {"", "."}


def in_shared(d):
    """Letter case is ignored: on macOS `/Repo` and `/repo` are one directory. git answers with the
    path behind a link, so that spelling counts too."""
    return any(under(x.lower(), t.lower()) for x in {d, norm(os.path.realpath(d))} for t in shared_tops())


for gdirs, sub, rest in (git_runs() if agent_id else []):
    if sub not in ("checkout", "switch", "reset", "restore"):
        continue
    if any(a in ("-h", "--help") for a in rest) or (sub in ("checkout", "switch") and not rest):
        continue
    shared = [d for d in gdirs if d and not wl.root_of(tmp_norm(d)) and not under(tmp_norm(d), own_tree)
              and (no_tree or in_shared(tmp_norm(d))
                   or re.search(r"/\.(?:claude|t3)/worktrees/", tmp_norm(d), re.I))]
    if shared:
        reasons.append(
            "SHARED-CWD-CHECKOUT|`git %s` would move the HEAD, index or files of %s, a directory "
            "you share with the thread that dispatched you or with another agent, not a tree of "
            "your own (agent-isolation.md rules 2 and 4). On backlog 312 exactly this left the "
            "orchestrator on a reviewer's PR head with no notice, and its next commit was built on "
            "the wrong base. Make your own checkout and run it there: `git worktree add --detach "
            "<your scratchpad>/<own-name> <sha>`, then `git -C <that path> %s ...`."
            % (sub, shared[0], sub))
        break


# ---- predicate 8: a read-only agent writing into a tree it shares (backlog 400) --
# These roles have no Edit or Write, so the shell is their only way to write. They share the
# dispatcher's directory (agent-isolation.md rule 2) and write only in their scratch
# directory or their own checkout. Not seen: a target that starts with a variable, a program
# that writes files itself, and delegate_task children (no agent_type).
# A plugin's role has a prefix (`pr-review-toolkit:code-reviewer`).
READ_ONLY_AGENTS = {"code-reviewer", "security-reviewer", "copy-reviewer", "spec-reviewer", "silent-failure-hunter",
                    "Explore", "Plan"}
# git subcommands that change no ref, index, config or file of the repository. Every other one counts as a
# write (an alias too), unless git_changes() reads its words. The last line writes files: git_files().
GIT_READERS = set("""log show diff status grep rev-parse rev-list ls-files ls-tree ls-remote blame annotate cat-file
    describe shortlog name-rev merge-base merge-tree for-each-ref show-ref show-branch diff-tree diff-index diff-files
    check-ignore check-attr check-mailmap check-ref-format count-objects fsck var version help whatchanged range-diff
    cherry verify-commit verify-tag verify-pack patch-id stripspace get-tar-commit-id hash-object difftool
    archive format-patch bundle clone init""".split())
# The options that make one of the others only report. It must be the first word: later it can be a
# value (`commit -m --dry-run`) or a path (`add -- -n`).
REPORTS = {"apply": {"--check", "--stat", "--numstat", "--summary"}, "commit": {"--dry-run"},
           "add": {"-n", "--dry-run"}, "rm": {"-n", "--dry-run"}, "mv": {"-n", "--dry-run"},
           "clean": {"-n", "--dry-run", "-nd", "-dn"}, "stash": {"list", "show"},
           "sparse-checkout": {"list"}, "bisect": {"log", "view"}, "push": {"-n", "--dry-run"},
           "submodule": {"status", "summary"}, "notes": {"list", "show"},
           "reflog": {"show", "exists", "list"}, "rerere": {"status", "diff"}, "replace": {"-l", "--list"}}
# `branch`, `tag` and `config` mostly read. Only these forms do; any other option counts as a write.
LIST_ANY = (r"|--(?:list|ignore-case|no-color|no-column|(?:sort|format|color|column|contains|no-contains|merged"
            r"|no-merged|points-at)(?:=.*)?)")
GIT_READS = {
    "branch": re.compile(r"-[arvliq]+|--(?:all|remotes|verbose|show-current|no-abbrev|abbrev(?:=.*)?)" + LIST_ANY, re.S),
    "tag": re.compile(r"-[liv]+|-l?n\d*|--verify" + LIST_ANY, re.S),
    "config": re.compile(r"-[lz]|--(?:get|get-all|get-regexp|get-urlmatch|list|show-origin|show-scope|name-only|null"
                         r"|includes|no-includes|local|global|system|worktree|bool|int|path)|(?:-f|--(?:file|blob|type"
                         r"|default))(?:=.*)?", re.S)}
# With one of these a name is a pattern to list, not a ref to create or a value to set.
GIT_LISTS = re.compile(r"-[a-z]*[larn]\w*|--(?:list|all|remotes|verify|contains|no-contains|merged|no-merged"
                       r"|points-at|get.*)(?:=.*)?", re.S)
GIT_VALUED = {"branch": {"--sort", "--format"}, "tag": {"--sort", "--format"},
              "config": {"-f", "--file", "--blob", "--type", "--default"}}
# Options of a file command whose next word is a value, not a file.
VALUED = {"truncate": {"-s", "-r"}, "touch": {"-t", "-d", "-r", "-A"}, "mkdir": {"-m"},
          "install": {"-m", "-o", "-g"}, "rsync": {"-e"}, "gh": {"-R", "--repo"}}
SED_PROGRAM = re.compile(r"[\d,$]*[sy]([/|#,@!%:;+]).*\1|[\d,$!]+\{|[\d,$!]*[nNdDpPhHgGx];")


# One sed address and one sed command as GNU sed reads them.
SED_REGEX = r"(?:/(?:\\.|[^/\\\n])*/|\\(?P<%s>[^\\\n])(?:\\.|(?!(?P=%s))[^\\\n])*(?P=%s))[IM]*"
SED_ADDRESS = re.compile(r"[\s;{}]*(?:(?:\d+(?:~\d+)?|\$|%s)(?:[ \t]*,[ \t]*(?:[+~]?\d+|\$|%s))?)?[\s!]*" % (
    SED_REGEX % (("a",) * 3), SED_REGEX % (("b",) * 3)), re.S)
SED_COMMAND = re.compile(
    r"{|(?:[sy](?P<d>[^\\\n])(?:(?:\\.|(?!(?P=d))[^\\\n])*(?P=d)){2}[\dgpIiMme]*(?:[ \t]*w(?P<flag>[^\n]*))?"
    r"|[wW](?P<file>[^\n]*)|[aic](?:\\.|[^\\\n])*|[rR#][^\n]*|[btT:][^\n;]*|[lLqQ][ \t]*\d*|[=dDgGhHnNpPxzF])"
    r"(?=[ \t]*(?:[;}#\n]|\Z))", re.S)  # BSD sed reads `[/]` as one class: a misread stops here
SED_PLAIN = re.compile(r"-[nErsuz]+|-i.+|--(?:quiet|silent|regexp-extended|separate|null-data|unbuffered|posix|in-place.*)")


def sed_writes(args):
    """The files that the program of a `sed` writes itself (`w FILE`). A program this cannot read
    counts as a write into the current directory when a `w` is left in it."""
    programs, files, given = [], [], False
    for a, b in zip(args, args[1:] + [""]):
        m = re.match(r"(?:-[A-HJ-Za-eghj-z\d]*?([ef])|--(e|fi)[a-z]*(?:=|$))(.*)", a, re.S)
        if m:
            programs += [m.group(3) or b] if "e" in (m.group(1), m.group(2)) else []
            programs += files[:1] if not given else []  # BSD sed reads no option after an operand
            given = True
        elif a and not a.startswith("-"):
            files.append(a)
    if not given:
        # An option that may take a word (BSD `-i SUFFIX`, `-l N`) puts the program second.
        doubt = any(a.startswith("-") and not SED_PLAIN.fullmatch(a) for a in args)
        programs = files[:2 if doubt and "/" not in "".join(files[:1]) else 1]
    out = []
    for text in programs:
        at = 0
        while True:
            at = SED_ADDRESS.match(text, at).end()
            m = SED_COMMAND.match(text, at)
            if not m:
                out += ["."] if re.search("[wW]", text[at:]) else []
                break
            out += [(m["flag"] or m["file"] or "").strip()]
            at = m.end()
    return [w for w in out if w]


def written_files(g):
    """The words of a segment that name what it writes. `cp` and its like write only their target:
    a copy from the shared tree into the scratch directory is how a reviewer works."""
    name = cmd_name(g.name or "")
    args = cmdscan._strip_redirects(list(g.argv))[0]
    out = [t.strip("\x22\x27") for t in WRITES_TO.findall(unquoted(g.raw))]
    skip = sed_programs(name, args) | {i + 1 for i, a in enumerate(args) if a in VALUED.get(name, ())}
    words = [a for i, a in enumerate(args) if a and i not in skip and not a.startswith("-")]
    if name == "gh":
        return out + (["."] if words[:2] == ["pr", "checkout"] or words[:1] == ["co"] else [])
    if name == "sed":
        out += sed_writes(args)
    if name == "git" or not is_mutating(name, args):
        return out
    if name == "dd":
        return out + [a[3:] for a in args if a.startswith("of=")]
    if name == "find":
        return out + list(itertools.takewhile(lambda a: not a.startswith("-"), args))
    if name == "sed":
        return out + [w for w in words if not SED_PROGRAM.match(w) and not opens_no_path(w)]
    into = [b for a, b in zip(args, args[1:]) if a in ("-t", "--target-directory")
            and name in ("cp", "ln", "install", "mv")]
    if name != "mv" and into:
        return out + into
    # A doubtful option spelling adds a target and removes none: a refusal costs this role little.
    letters = {"cp": "t", "ln": "t", "install": "t", "mv": "t", "patch": "ord"}.get(name)
    for a, b in zip(args, args[1:] + [""]) if letters else ():
        m = re.match(r"--[a-z-]+=(.+)|(?:--t[a-z-]*$|-[A-Za-z]*?[%s])(.*)" % letters, a)
        into += [m.group(1) or m.group(2) or b] if m else []
    if name in ("cp", "ln", "install", "rsync"):
        return out + into + words[-1:]
    if name == "patch":  # it writes below its directory, whatever file it names
        base = next((b for a, b in zip(args, args[1:]) if a in ("-d", "--directory")), ".")
        return out if args[:1] == ["--dry-run"] else out + [base] + [posixpath.join(base, w) for w in into + words]
    if name in ("chmod", "chown") and not any(
            a.startswith("--ref") or name == "chmod" and re.match(r"-[rwxXst]", a) for a in args):
        words = words[1:]  # the mode or the owner
    return out + into + words


def only_reports(sub, rest):
    if sub == "symbolic-ref":  # with one name it reads the ref
        opts = {a for a in rest if a.startswith("-")}
        return len(rest) - len(opts) < 2 and opts <= {"-q", "--quiet", "--short", "--recurse", "--no-recurse"}
    if not rest and sub in ("submodule", "notes", "reflog", "replace", "checkout", "switch"):
        return True
    if sub == "reflog" and rest[0] not in ("expire", "delete", "drop", "write"):  # `reflog -5`, `reflog main`
        return True
    return bool(REPORTS.get(sub, set()) & set(rest[:1])) and not any(
        re.match("--(?:ap|no-)", a) for a in rest)  # `apply --stat --apply` writes


def git_changes(sub, rest):
    """The git subcommand writes into the repository it runs in."""
    if rest[:1] == ["--help"] or rest == ["-h"]:  # elsewhere it can be a value (`commit -m -h`)
        return False
    words = [a for before, a in zip([""] + rest, rest) if before not in GIT_VALUED.get(sub, ())]
    opts = [a for a in words if a.startswith("-")]
    names = [a for a in words if not a.startswith("-")]
    if sub in GIT_READS:
        if not all(GIT_READS[sub].fullmatch(a) for a in opts):
            return True
        lists = any(GIT_LISTS.fullmatch(a) for a in opts) or sub == "tag" and "-v" in opts
        if sub == "config":  # one name is read, two set it
            return not lists and names[:1] not in (["get"], ["list"]) and (len(names) != 1 or names == ["edit"])
        return bool(names) and not lists
    if sub == "remote":
        return [a for a in rest if a not in ("-v", "--verbose")][:1] not in ([], ["show"], ["get-url"])
    if sub == "fetch":  # `origin main:main` moves a local branch; `:refs/pr/1` moves none
        specs = [a.partition(":") for a in names[1:] if "://" not in a]
        return any(dst and "@" not in src and not re.match("refs/(?!heads/|tags/)", dst) for src, _, dst in specs)
    if sub == "worktree":  # a path it writes: git_files(); remove and prune: WORKTREE-REMOVE
        return rest[:1] in (["lock"], ["unlock"], ["repair"])
    return bool(sub) and not NONLITERAL.search(sub) and sub not in GIT_READERS and not only_reports(sub, rest)


# The options of `clone` and `init` that take the next word, and the long ones that take none.
# `-bfoo` holds its value, so only flags may stand before the letter.
MAKE_VALUED = re.compile(r"-[lnqsv46]*[bocuj]|--(?:branch|origin|config|upload-pack|jobs|reference|reference-if-able"
                         r"|template|separate-git-dir|depth|shallow-since|shallow-exclude|filter|server-option"
                         r"|bundle-uri|initial-branch|object-format|ref-format|revision)")
MAKE_FLAG = re.compile(r"--(?:no-)?(?:bare|mirror|quiet|verbose|progress|checkout|local|hardlinks|shared|recursive"
                       r"|recurse-submodules|single-branch|tags|dissociate|sparse|shallow-submodules"
                       r"|remote-submodules|reject-shallow|also-filter-submodules)|--[a-z-]+=.*", re.S)


def git_files(sub, rest):
    """The files and folders a git subcommand writes outside the repository's own state."""
    if rest[:1] == ["--help"] or rest == ["-h"]:
        return []
    if sub in ("clone", "init"):
        pairs = list(zip([""] + rest, rest))
        names = [a for before, a in pairs if not a.startswith("-") and not MAKE_VALUED.fullmatch(before)]
        out = names[1:2] if sub == "clone" else names[:1]
        if any(a.startswith("--") and not MAKE_VALUED.fullmatch(a) and not MAKE_FLAG.fullmatch(a) for a in rest):
            out = names + ["."]  # a shortened option can take a word
        return (out or ["."]) + [a for before, a in pairs if before == "--separate-git-dir"] + [
            a.partition("=")[2] for a in rest if re.match(r"--se(?:p[a-z-]*)?=", a)]
    names = [a for before, a in zip([""] + rest, rest)
             if not a.startswith("-") and before not in ("-b", "-B", "--reason")]
    if sub == "worktree":
        return names[1:2] if names[:1] == ["add"] else names[2:3] if names[:1] == ["move"] else []
    if sub == "bundle":
        return names[1:2] if names[:1] == ["create"] else []
    out = []
    for a, b in zip(rest, rest[1:] + [""]):
        m = re.fullmatch(r"--output(?:-d[a-z]*)?(?:=(.*))?|-o(.*)", a, re.S)
        if m and (a.startswith("--") or sub in ("archive", "format-patch")):
            out.append(m.group(1) or m.group(2) or b)
    return out or (["."] if sub == "format-patch" and "--stdout" not in rest else [])


def lands(word, bases):
    """Where a written word lands from each base. A glob is judged by the folder before it, and so is a
    variable after a folder (`apps/$f`). A word that starts with a variable says nothing (stated gap)."""
    out = []
    for w in cmdscan.brace_alternatives(word) or [word]:
        w = HERE.sub(".", w, count=1) if HERE.match(w) else w
        at = NONLITERAL.search(w)
        if at:
            if at.group() in "$\x60" and "/" not in w[:at.start()]:
                continue
            w = w[:at.start()]
            w = w if posixpath.basename(w) in ("", ".", "..") else posixpath.dirname(w)
        out += [d for d in [step(w or ".", b) for b in bases] if d is not None]
    return [tmp_norm(d) or "/" for d in out]


# ---- predicate 3 again, for a path that does not spell the tree -----------------
# `rm ../agent-<other>/x`, `cd ../agent-<other> && rm x`, `git -C ../agent-<other> commit`: the
# text names no `.claude/worktrees/`, so the written words are resolved from where they are used.
def sibling(d):
    d = tmp_norm(d or "")
    m = re.search(r"/\.claude/worktrees/([^/]+)|/\.t3/worktrees/[^/]+/([^/]+)", d, re.I)
    return bool(m) and not under(d.lower(), tmp_norm(own_wt).lower()) and (
        m.group(1) or m.group(2)).lower() != own_seg.lower()


def on_disk(d):
    """The worktree that d is in is there: what a `cd` that may fail leaves behind is judged only then."""
    top = re.match(r".*?/(?:\.claude/worktrees|\.t3/worktrees/[^/]+)/[^/]+", tmp_norm(d), re.I)
    return bool(top) and os.path.isdir(wl.native_path(top.group()) or top.group())


@functools.lru_cache(maxsize=None)
def cd_may_miss():
    """Some `cd` enters no existing directory, or does not surely run in this shell: after `&&` or `||` on
    another command, in a pipe, a background job or a block (`if x; then cd a; fi`)."""
    after = False
    marks, inside = steps()
    for g, pairs, block in zip(judged, marks, inside):
        last = ([t for t, _ in pairs if t not in ("{", "}", "(", ")")] or [";"])[-1]
        if after and last in ("&", "|"):
            return True
        was, after = after, cmd_name(g.name or "") in ("cd", "pushd")
        if after and (block or last in ("|", "||", None) or last == "&&" and not was
                      or not re.match(r"\s*(?:cd|pushd)\b", g.raw) and not g.depth):
            return True
    placed("written")
    return any(not os.path.isdir(wl.native_path(d) or d) for d in ENTERED)


def above_mine(d):
    return d.lower() != tmp_norm(own_wt).lower() and under(tmp_norm(own_wt).lower(), d.lower())


def landings(reading):
    return [(g, d) for bases, g in placed(reading) for w in written_files(g) for d in lands(w, bases)]


def git_lands(reading):
    """The directories that a git command changes."""
    return [d for gdirs, sub, rest in git_runs(reading) if sub in MUTATING_GIT and rest[:1] != ["--help"]
            and not only_reports(sub, rest) for d in gdirs if d]


def git_made(reading):
    """The paths that git itself writes: the target of a clone, `--output=`."""
    return [d for gdirs, sub, rest in git_runs(reading) for w in git_files(sub, rest) for d in lands(w, gdirs)]


landed = landings("written")
if not any(r.startswith("FOREIGN-WORKTREE|") for r in reasons):
    # sed edits no directory: what lands above is the start of its program (`/a${b}/d`).
    gone = [d for g, d in landed if sibling(d) or above_mine(d) and cmd_name(g.name or "") != "sed"]
    gone += [d for d in git_lands("written") if sibling(d)]
    gone += [d for d in [d for _, d in landings("sure")] + git_lands("sure") + git_made("written") + git_made("sure")
             if sibling(d) and on_disk(d)]  # `git worktree add ../<new>` makes a tree of its own
    gone += [d for g, d in landings("sure") * cd_may_miss() if above_mine(d) and cmd_name(g.name or "") != "sed"]
    if gone:
        reasons.append(
            "FOREIGN-WORKTREE|the command writes to %s, in another agent's worktree or above yours (%s)."
            % (gone[0], own_wt or "<not in a worktree>"))
if repo_root and not any(r.startswith("SHARED-CHECKOUT|") for r in reasons):
    main = [d for _, d in landed + landings("sure") * cd_may_miss()] + git_lands("written")
    main += git_made("written") + (git_lands("sure") + git_made("sure")) * cd_may_miss()
    main = [d for d in main if under(tmp_norm(d).lower(), norm(repo_root).lower())
            and not re.search(r"/\.claude/worktrees/", d + "/", re.I) and not under(d, tmp_norm(own_wt))]
    if main:
        reasons.append(
            "SHARED-CHECKOUT|the command writes to %s in the SHARED checkout, not to your worktree (%s) "
            "(zone-of-write.md FM-2)." % (main[0], own_wt))

# After `cd <mine> &&` the shell still remembers the other tree (`cd -`, $OLDPWD), so a directory
# that the text does not name is refused here, and a read in that tree too.
if rescued and (
        re.search(r"\bOLDPWD\b|(?<![^\s=:;|&(])~-", raw_cmd)
        or any(d is None or sibling(d) for bases, _ in placed("written") for d in bases)
        or any(d is None or sibling(d) for gdirs, _, _ in git_runs("written") for d in gdirs)
        or any(d and sibling(d) and on_disk(d) for bases, _ in placed("sure") for d in bases)
        or any(d and sibling(d) and on_disk(d) for gdirs, _, _ in git_runs("sure") for d in gdirs)):
    reasons.append(
        "FOREIGN-CWD|the command enters your worktree and then goes back to %s, or to a directory the "
        "text does not name (`cd -`, a variable). Stay in %s and write every path in full."
        % (rescued, own_wt))

role = os.environ.get("AGENT_TYPE", "").rpartition(":")[2]
if agent_id and role in READ_ONLY_AGENTS:
    landed = landings("sure")
    hit = [d for _, d in landed]
    hit += [d for gdirs, sub, rest in git_runs("sure") for d in
            gdirs if d and git_changes(sub, rest)] + git_made("sure")
    hit = [d for d in map(tmp_norm, hit) if not wl.root_of(d) and not under(d, own_tree)
           and (in_shared(d) or re.search(r"/\.(?:claude|t3)/worktrees/", d, re.I))]
    # `rm -rf ../*` takes the checkout with its parent
    hit += [d for g, d in landed if cmd_name(g.name or "") in ("rm", "find")
            and any(under(t.lower(), d.lower()) for t in shared_tops())]
    if hit:
        reasons.append(
            "READONLY-WRITE|a %s writes nothing into a checkout it shares, and this command writes "
            "%s. Write to your scratch directory; to run or change code, make your own checkout "
            "there (agent-isolation.md rules 2-4). A dry run passes when its option comes first, and a "
            "`cd` counts as done only for what `&&` joins to it." % (role, hit[0]))


# ---- predicate 7: a directory link into a tree that is not mine (backlog 400) -
# A reviewer linked its scratch checkout to another agent's node_modules with `mklink /J`,
# then `git worktree remove --force` deleted through the junction. Windows commands, so
# the tests feed synthetic payloads (they run on macOS and Linux). Read here, not in
# cmdscan: `cmd /c <line>` and `powershell -Command <script>` are unwrapped by hand. A
# non-literal target is allowed (gap 1, as for ordinary mutators). Not read: the
# PowerShell TOOL (no Bash hook sees it), `-EncodedCommand`, and link targets made by a
# script. A target is mine when it is in my worktree or in a scratch tree recorded for me.
def win_words(s):
    return [w.strip("\x22\x27") for w in re.findall(r"\x22[^\x22]*\x22|\x27[^\x27]*\x27|[^\s\x22\x27]+", s)]


def dir_links(name, args, depth=0):
    n = cmd_name(name or "").lower()
    if depth > 3:
        return []
    if n == "mklink":
        flags = {a.lower() for a in args if re.fullmatch(r"/[A-Za-z]", a)}
        ops = [a for a in args if not re.fullmatch(r"/[A-Za-z]", a)]
        return [(ops[0], ops[1])] if flags & {"/j", "/d"} and len(ops) >= 2 else []
    if n in ("cmd", "powershell", "pwsh"):
        if n == "cmd":
            k = next((i for i, a in enumerate(args) if a.lower() in ("/c", "//c", "/k", "//k")), None)
        else:
            k = next((i for i, a in enumerate(args)
                      if len(a) > 1 and "-command".startswith(a.lower())), None)
        line = " ".join(args[k + 1:]) if k is not None else ""
        out = []
        # Every command of the chain, not the first: `cd x && mklink /J ...`. A split
        # inside a quoted word only adds parts, so it can over-read, never hide one.
        for part in re.split(r"&&|\|\||[&|;\n]", line):
            words = win_words(part)
            out += dir_links(words[0], words[1:], depth + 1) if words else []
        return out
    if n in ("new-item", "ni"):
        params, pos, k = {}, [], 0
        while k < len(args):
            a = args[k]
            if a.startswith("-") and len(a) > 1:
                key, _, val = a[1:].lower().partition(":")
                if not val and k + 1 < len(args) and not args[k + 1].startswith("-"):  # -Force
                    k += 1
                    val = args[k]
                for full in ("itemtype", "type", "target", "value", "path", "name"):
                    if full.startswith(key) and (len(key) >= 2 or full == key):
                        params.setdefault(full, val)
                        break
            else:
                pos.append(a)
            k += 1
        kind = (params.get("itemtype") or params.get("type") or "").lower()
        target = params.get("target") or params.get("value")
        if kind in ("junction", "symboliclink") and target:
            return [(params.get("path") or params.get("name") or (pos[0] if pos else ""), target)]
    return []


def link_target_mine(t):
    if NONLITERAL.search(t):
        return True
    t_abs = tmp_norm(resolve(t))
    if own_wt and (t_abs == own_wt or t_abs.startswith(own_wt + "/")):
        return True
    # No cwd: the 423 rule that a line naming my cwd is "a directory I work in" guards a
    # remove; a link into my own recorded checkout is mine even while I stand in it.
    link_ctx = wl.Ctx("", agent_id, os.environ.get("SESSION_ID", ""))
    return bool(link_ctx.scratch_root(t_abs) or ctx.scratch_root(t_abs)) and link_ctx.is_owned(t_abs)


for name, args in toks:
    bad = [t for _, t in dir_links(name, list(args)) if not link_target_mine(t)]
    if bad:
        reasons.append(
            "JUNCTION-FOREIGN|`%s` makes a junction / directory link to %s, which is not your "
            "worktree nor a scratch checkout recorded for you. A recursive delete of the link "
            "(`git worktree remove --force` on Windows) then deletes the target: on backlog 400 "
            "that wiped packages/shared in another agent's checkout. Install into your own "
            "tree (pnpm install) instead of linking to someone else's." % (name, bad[0]))
        break


# ---- the snapshot for post-bash-worktree-ledger.sh ---------------------------
# Only for a command that will run (nothing refused) and holds a `git worktree add`.
if not reasons:
    wl.write_pending(ctx, os.environ.get("TOOL_USE_ID", ""), wl.add_segments(scanned, ctx.cwd))

for r in reasons:
    print(r)
