import importlib.util, json, os, posixpath, re, shlex, signal, sys


def refuse(reason):
    msg = (
        "Blocked by the safety hook: %s. Run it by hand if you are sure.\n\n"
        "The hook looks at the COMMAND, not at a substring: quoting a dangerous phrase "
        "(echo, git commit -m, gh pr create --body, a heredoc into a file) is free — "
        "what is blocked is executing it. A file body written by a heredoc is read as code "
        "when the same command also runs a shell or a program the hook does not know: write "
        "the file in a call of its own." % reason
    )
    sys.stdout.write(json.dumps({"decision": "block", "reason": msg}) + "\n")
    sys.stdout.flush()
    sys.stderr.write("[pre:bash:safety] BLOCK: %s\n" % reason)
    sys.stderr.flush()
    os._exit(10)


# SR-L-2 (#1304): an own deadline below the registered 60 s timeout, so a slow read
# refuses on every client, also one that ignores `onFailure` and would fail open.
# PRE_BASH_SAFETY_DEADLINE can only lower it (the tests use 0.05 s). Best effort: the
# handler runs between bytecodes, so one long regex call delays it; the registered
# timeout with onFailure: block stays the hard backstop.
if hasattr(signal, "setitimer"):
    try:
        _deadline = min(45.0, max(0.01, float(os.environ.get("PRE_BASH_SAFETY_DEADLINE", "45"))))
    except ValueError:
        _deadline = 45.0
    signal.signal(signal.SIGALRM, lambda *_: refuse(
        "command too complex for the safety hook to read (took over %g s)" % _deadline))
    signal.setitimer(signal.ITIMER_REAL, _deadline)

# Loaded by absolute path; `python3 -I` keeps lib/ and the cwd off the import path.
_spec = importlib.util.spec_from_file_location(
    "cmdscan", os.path.join(os.environ["CMDSCAN_LIB"], "cmdscan.py"))
cmdscan = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(cmdscan)

data = json.load(sys.stdin)
cmd = (data.get("tool_input") or {}).get("command") or ""
if not cmd:
    sys.exit(0)

scan = cmdscan.scan(cmd)
blocked = []

# Predicates judge CANDIDATES (every reading where the real command may start),
# and code=True re-reads inline interpreter programs. False positives accepted.
# CR-M-15 (#1304): this program is a file, not a `python3 -c` string, so neither a
# single quote nor its size (Windows caps the command line) can break the hook.
# SR-M-8/9/10 (#1294): a runner launches a word named at run time (`pnpm exec $x`).
# Read here, not in the cmdscan wrapper table other hooks share. The words after
# the first launch word are rescanned, so wrappers unwrap and `--` splits. A script
# name (`pnpm run $x`) is repo code. Accepted false refusal: a launch word as a value.
PKG_RUNNERS = ("pnpm", "npm", "yarn", "bun", "corepack")
PKG_LAUNCH_WORDS = ("exec", "dlx", "x", "create", "init", "explore", "foreach")
PKG_SUBCOMMANDS = {"install", "add", "run", "test", "build", "lint", "typecheck", "i",
                   "remove", "update", "why", "list", "ls", "store", "config", "dev", "start"}
# AUTO-SR-26: per runner, only options known to take a value (pnpm -w, -p are flags).
PKG_VALUE_OPTS = {"pnpm": {"--filter", "-F", "--dir", "-C"}, "yarn": {"--cwd"},
                  "bun": {"--cwd"}}
SEEN = {}  # AUTO-SR-28: each rescanned line is read once per command; over 500 refuses
# #1304: a byte budget, not only a line count; tails make rescans O(n*L)
RESCAN_BYTE_BUDGET = 500000
RESCAN_BYTES = [0]
TOO_COMPLEX = "command too complex for the safety hook to read"
LAUNCHED = {}  # (result, bytes charged) per (depth, runner, argv)
CHARGED = set()  # (argv key, top-level segment) pairs already charged
TOP = [None]  # the segment candidates() is reading
TOP_KEEP = []  # holds each read segment alive, so its id() is never reused


def ansi_c_spells(body):
    # An ANSI-C escape other than a quote or a backslash can spell a name (`\x63md`).
    # `\\` pairs are consumed first, so `foo\\bar` is a literal backslash, not `\b`.
    return re.search(r"\\[^\x22\x27]", re.sub(r"\\\\", "", body)) is not None


def dynamic_word(word):
    # `$x`, `${x}`, `${!v}`, `$(...)` (the analyzer marks it with a `$`) and backticks.
    # A `$` that opens ANSI-C or locale quoting (`$\x27...\x27`, `$"..."`) expands nothing.
    if re.search(r"\$\x27", word) and ansi_c_spells(word):
        return True
    word = re.sub(r"\$(?=[\x22\x27])", "", word)
    return "$" in word or "\x60" in word


def requote(word):
    # Keeps `$` live, so a dynamic word stays dynamic in the rescan.
    if re.fullmatch(r"[\w@%+=:,./$\x60{}-]+", word):
        return word
    return "\x22" + re.sub(r"([\x22\\])", r"\\\1", word) + "\x22"


def pkg_launch(seg, depth=0):
    args = list(seg.argv)
    if seg.name not in PKG_RUNNERS or depth > 3 or len(SEEN) > 500 or RESCAN_BYTES[0] > RESCAN_BYTE_BUDGET:
        return []
    # #1304: memoized. A copy of the segment elsewhere in the command is charged again,
    # since each copy re-runs the predicates; another reading of the same one is not.
    ck = (depth, seg.name, tuple(args))
    if ck in LAUNCHED:
        result, cost = LAUNCHED[ck]
        if (ck, TOP[0]) in CHARGED:
            return result
        CHARGED.add((ck, TOP[0]))
        return [] if over(cost) else result
    CHARGED.add((ck, TOP[0]))
    before = RESCAN_BYTES[0]
    result = _pkg_launch(seg, args, depth)
    LAUNCHED[ck] = (result, RESCAN_BYTES[0] - before)
    return result


def over(nbytes):
    RESCAN_BYTES[0] += nbytes
    if RESCAN_BYTES[0] <= RESCAN_BYTE_BUDGET:
        return False
    if TOO_COMPLEX not in blocked:
        blocked.append(TOO_COMPLEX)
    return True


def _pkg_launch(seg, args, depth):
    # SR-M-13: after EVERY launch word, since an option value can be one (`--filter dlx dlx $y`).
    starts = [(i + 1, False) for i, a in enumerate(args) if a in PKG_LAUNCH_WORDS]
    # CR-M-18: `npm --call=$x x` puts the program BEFORE the launch word; read from 0 too.
    if starts and any(re.match(r"-c|--call\b", a) for a in args[:starts[0][0] - 1]):
        starts.insert(0, (0, False))
    if not starts:
        # CR-M-13, AUTO-SR-25/27: every non-option word before the first own subcommand is
        # rescanned, a known option value too (only it may be dynamic). A subcommand right
        # after an unknown option may be its value, so it does not stop the walk.
        if seg.name not in ("pnpm", "yarn", "bun"):
            return []
        takes_value = PKG_VALUE_OPTS[seg.name]
        starts, i, after_unknown = [], 0, False
        while i < len(args):
            a = args[i]
            if a in PKG_SUBCOMMANDS and not after_unknown:
                break
            if a.startswith("-"):
                if a in takes_value:
                    if i + 1 < len(args):
                        starts.append((i + 1, True))
                    i += 2
                    after_unknown = False
                else:
                    i += 1
                    after_unknown = "=" not in a
                continue
            starts.append((i, False))
            after_unknown = False
            i += 1
    lines = []
    # #1304: every slice below is charged to the byte budget before it is built, so a
    # command with thousands of option words refuses before the O(n*L) fan-out.
    pre = [0]  # pre[i] = byte length of args[:i]
    for a in args:
        pre.append(pre[-1] + len(a) + 1)
    last_dd = max((i for i, a in enumerate(args) if a == "--"), default=-1)

    for start, is_value in starts:
        rest_bytes = pre[-1] - pre[start]
        if over(2 * rest_bytes if start <= last_dd else rest_bytes):  # rest, after `--`
            return []
        rest = args[start:]
        if is_value and dynamic_word(rest[0]):
            rest = ["value"] + rest[1:]
        head = rest[:rest.index("--")] if "--" in rest else rest
        # After `pnpm exec <program>` the options are the program's (measured on pnpm 7.32.4),
        # unless shell mode is on: then the shell reads all of them.
        if (seg.name == "pnpm" and args[start - 1:start] == ["exec"] and re.match(r"[\w@./]+$", rest[0] if rest else "")
                and not any(re.match(r"-\w*c|--sh", a) for a in args[:start - 1])):
            head = []
        for k, w in enumerate(head):  # CR-H-14: any option may carry code (prefix, bundle)
            o, eq, v = w.partition("=")
            if w[:1] == "-" and w[1:2] != "-" and len(w) > 1000:  # AUTO-SR-29: before expansion
                blocked.append(TOO_COMPLEX)
                return []
            if w[:1] == "-":  # SO-H-14/15: -c<val>, with or without an = in it
                tail = pre[-1] - pre[min(start + k + 1, len(args))]
                if over((1 if eq else 2) * tail + (len(w) ** 2 // 2 if w[1:2] != "-" else len(w))):
                    return []
                lines += [["sh", "-c", x] for x in ([v] if eq else [w] + head[k + 1:k + 2])
                          + [w[j:] for j in range(2, len(w)) if w[1] != "-"]]
                lines += [head[k + 1:]] + ([] if eq else [head[k + 2:]])  # SR-M-14, SO-H-13
        lines += [rest] + ([rest[rest.index("--") + 1:]] if "--" in rest else [])
    out = []
    for words in dict.fromkeys(map(tuple, lines)):
        key = (depth, words)
        if words and key not in SEEN:
            SEEN[key] = []
            if len(SEEN) > 500:
                if len(SEEN) == 501:  # once; later calls return at the top
                    blocked.append(TOO_COMPLEX)
                return out
            inner = cmdscan.scan(" ".join(requote(w) for w in words))
            SEEN[key] = [x for s in inner.segments for x in [s] + pkg_launch(s, depth + 1)]
        out += SEEN.get(key, [])
    return list({id(s): s for s in out}.values())


def candidates(seg, depth=0):
    # Memoized per top-level segment: every predicate reads it again, and a second read
    # charges nothing (CHARGED) nor adds a refusal the first did not (TOO_COMPLEX).
    if depth:
        return _candidates(seg, depth)
    if id(seg) not in CANDIDATES:
        CANDIDATES[id(seg)] = _candidates(seg, 0)
    return list(CANDIDATES[id(seg)])


CANDIDATES = {}  # id(top-level segment) -> its candidates; TOP_KEEP keeps each id unique


def _candidates(seg, depth):
    if depth == 0:
        TOP[0] = id(seg)
        TOP_KEEP.append(seg)
    if seg.name in ("bash", "sh", "dash") and re.search(
            r"""\s-n\s+("\$(\w+|\{\w+\})"|[\w./][\w./-]*)\s*$""",
            cmdscan.redirects_last(seg.raw, cut=True)) and len(cmdscan._strip_redirects(seg.argv)[0]) == 2:
        return []  # `bash -n <file>` runs nothing; a bare `$x` may hold more words, such as `+n f`
    # A dynamic command word is additionally read as each dangerous command this
    # hook knows: `$(echo rm) -rf /etc` names nothing resolvable, but `-rf /etc`
    # is not ambiguous. Both versions of this hook let that through.
    out = cmdscan.candidates(seg, code=True) + cmdscan.as_if(
        seg, ("rm", "git", "dropdb"))
    for launched in [l for c in [seg] + out for l in pkg_launch(c)]:
        out += cmdscan.candidates(launched, code=True) + cmdscan.as_if(
            launched, ("rm", "git", "dropdb"))
    # #1304 follow-up: `watch` joins its arguments with spaces and runs them through
    # `sh -c`, so `watch -n 5 \x27rm -rf /etc\x27` hides the rm inside one word (the segment
    # name is that word\x27s basename). That program is scanned and judged too; past three
    # levels, or when it cannot be read, the command refuses as too complex.
    read = set()
    for c in [seg] + list(out):
        if "watch" not in c.wrappers or c.raw in read:
            continue
        read.add(c.raw)
        # Memoized like pkg_launch: every predicate reads the segment again. The program
        # bytes are charged to the rescan budget once per top-level segment.
        wk = (c.raw, depth)
        if (wk, TOP[0]) not in CHARGED:
            CHARGED.add((wk, TOP[0]))
            if over(len(c.raw)):
                continue
        if wk not in WATCHED:
            program = watch_program(c.raw) if depth < 3 else None
            inner = cmdscan.scan(program) if program else None
            if inner is None or inner.truncated:
                WATCHED[wk] = None if program != "" else []
            else:
                WATCHED[wk] = [x for s in inner.segments for x in [s] + candidates(s, depth + 1)]
        if WATCHED[wk] is None:
            if TOO_COMPLEX not in blocked:
                blocked.append(TOO_COMPLEX)
            continue
        out += WATCHED[wk]
    return out


WATCHED = {}  # expanded candidates per (watch segment text, depth); None = unreadable


WATCH_VALUE_FLAGS = ("-n", "--interval", "-q", "--equexit")


def watch_program(raw):
    # The shell program `watch` runs: its arguments after its own options, joined with
    # spaces (with -x / --exec, each argument stays one word). None = unreadable,
    # "" = no program (`watch` alone).
    try:
        words = shlex.split(raw)
    except ValueError:
        return None
    at = next((i for i, w in enumerate(words) if os.path.basename(w) == "watch"), None)
    if at is None:
        return None
    i, exact = at + 1, False
    while i < len(words) and words[i].startswith("-") and words[i] != "-":
        w = words[i]
        i += 1
        if w == "--":
            break
        if w in ("-x", "--exec"):
            exact = True
        elif (w in WATCH_VALUE_FLAGS or re.fullmatch(r"-[a-z]*[nq]", w)) and i < len(words) \
                and re.fullmatch(r"[\d.]+", words[i]):
            # `-n 5`, and a cluster ending in a value flag (`-dn 5`). watch refuses a value
            # that is not a number, so a non-number stays in the program: the stricter reading
            i += 1
    rest = words[i:]
    return " ".join(requote(w) for w in rest) if exact else " ".join(rest)

# predicate 1+2: rm -rf on root / home paths
SAFE_ROOTS = ("/tmp/", "/private/tmp/", "/var/folders/", "/private/var/folders/")
HOME_SAFE = ("~/Downloads", "$HOME/Downloads", "${HOME}/Downloads",
             "$USERPROFILE/Downloads", "${USERPROFILE}/Downloads")


def posix_path(tok):
    # Windows: C:/x and a quoted C:\x are the same absolute path as /c/x, not a
    # relative one; \\server\x is absolute too, and "$USERPROFILE\x" is a home path.
    # /tmp/x\..\y climbs on Windows too. A plain a\b stays a relative name.
    t = tok.replace(chr(92), "/") if re.match(r"^([A-Za-z]:|\\|\$|/|~)", tok) else tok
    return re.sub(r"^([A-Za-z]):(?=/|$)", lambda m: "/" + m.group(1).lower(), t)


def dangerous_rm_target(tok):
    t = posix_path(tok).rstrip("/") or "/"
    if t in ("/", "/*", "/.", "~", "$HOME", "${HOME}", "$USERPROFILE", "${USERPROFILE}") or re.match(r"~\w", t):
        return True  # `~name` is the home of that user
    # A .. segment can climb out of a safe root, so it never counts as safe.
    climbs = ".." in t.split("/")
    for safe in HOME_SAFE:
        if not climbs and (t == safe or t.startswith(safe + "/")):
            return False
    if t.startswith(("~/", "$HOME/", "${HOME}/", "$USERPROFILE/", "${USERPROFILE}/")):
        return True
    if not t.startswith("/"):
        return False
    for root in SAFE_ROOTS:
        if not climbs and (t + "/").startswith(root):
            return False
    return True


# `cd / && rm -rf *`: in the root, a top-level or system directory or a home, a relative
# target is judged by its full path. Any other directory is a project, and stays free unless
# a `..` leads to such a directory or straight into the home. Every directory the line has
# been in counts: a later cd can fail, or sit in a subshell. When a plain `&&` chain (a
# subshell may end it, each cd names its folder) leads to the rm it cannot, and there a `..` starts from the last one only (`cd apps && rm -rf ../dist` in ~/project).
# A link in the path is not followed: the text does not show it.
HOME = posix_path(os.path.expanduser("~")).rstrip("/") or "/"
NEAR_ROOT = re.compile(
    r"/[^/]*|(/[a-z])?/(Users|home)/[^/]+|/(etc|usr|var|bin|sbin|lib|opt|root|boot|private|System|Library)/.*", re.I
)  # in any case: a Mac's disk does not tell `/users` from `/Users`
visited = [posix_path(str(data.get("cwd") or "."))]
wrapped = []  # the folders `env -C` and `sudo -D` give one command, and the code it starts
# `cd <a plain word>` moves where the text says. Of the others only these move the shell: a program
# cannot. One that moves the folder itself (`git mv`) is an agent's own doing and not looked for.
MOVES = re.compile(r"pushd|popd|chdir|eval|source|noglob|\.+")


# a whole `[[ … ]]`: a part of it that starts with a variable reads as a command. One with a `cd` in it may be
# the words of an `echo`, so its `||` and `&&` count
TEST = re.compile(r"\[\[\s(?![^][]*\bcd\s)[^][()`;\n]*\s\]\]")
NO_TESTS = TEST.sub("]", cmd)


def stays_plain(seg):
    if seg.dynamic and not re.search(r"^\[\[|\]\]$", seg.raw) and seg.raw in NO_TESTS or re.search(r"(?<![${])\b(CDPATH|HOME)\b", seg.raw):
        return False  # set, exported or read: the next `cd` may go elsewhere
    if seg.name != "cd":
        return not MOVES.fullmatch(seg.name)
    to = [a for a in seg.argv if a not in ("-P", "-L")]
    return not seg.wrappers and not seg.depth and "!" not in seg.raw and len(to) == 1 and bool(re.fullmatch(r"(\$HOME(?=/|$)|~(?=/)|[\w./])[\w./ @-]*", to[0]))


# the last one: `! { cd a }` and `if [[ -d x ]] { cd a }` of zsh
NO_CHAIN = re.compile(r"[;|&\n)`]|\b(while|until)\b|(?:^|\0)[^\0!\]]*[!\]][^\0]*\s\{\s")
# `$(git rev-parse HEAD)`, `$(date "+%F")` or `$((V+1))`: no comment, `cd`, `rm` or other substitution in it
SIMPLE = r"""(?:\$\((?![^()]*\b(?:cd|rm)\b)(?:[^()`'"\\#\n]|'[^'()\\\n]*'|"[^"()`\\\n]*")*\)|\$\(\([\w\s$+*/%-]*\)\))"""
# an escaped character, where a comment starts, SIMPLE, a quoted text, `&&`, the sign of a redirection
NO_BREAK = re.compile(r"""(?s)\\.|(?<![^\s&(])#|""" + SIMPLE + r"""|\$?'[^']*'|"(?:\\.|""" + SIMPLE + "|(?!" + SIMPLE + r""")[^"\\])*"|&&|&>>?[|!]?|[<>]>?(?:&[|!]?|[|!])""")


def set_aside(m):
    """Double quotes with a command in them run it, and where a comment, a `$'` or an expansion
    other than `$x`, `${x}` and SIMPLE ends is not read here: all of these count as a break."""
    text = "" if m[0][0] == "'" else re.sub(r"(?s)\\.|\$\{\w+\}|" + SIMPLE, "", m[0])
    return ")" if re.search(r"^[#$]|\$[({[]|`", text) else "\0" if m[0] == "&&" else " "


def leads_to(seg):
    """Is the text in front of this command a plain `&&` chain?"""
    before = cmd[:cmd.rfind(seg.raw)] if seg.raw in cmd else cmd
    return any(not NO_CHAIN.search(t) for t in (before.replace("&&", "\0"), TEST.sub("]", NO_BREAK.sub(set_aside, before))))


def near_root(path):
    return path.lower() == HOME.lower() or NEAR_ROOT.fullmatch(path) is not None


def rm_words(cand):
    """The files of an `rm`, without its redirections. A quoted `>` is a file and looks like one:
    a command that has one keeps every word."""
    if any("$'" in raw or re.search("[<>]", cmdscan.redirects_last(raw, cut=True)) for raw in (seg.raw, cand.raw)):
        return cmdscan._positionals(cand.argv)
    words = [w for a in cand.argv for w in re.split("(?=&?[<>])", a, maxsplit=1) if w]  # `dist>` and its file
    return cmdscan._positionals(cmdscan._strip_redirects(words)[0])


def rm_paths(tok):
    if posix_path(tok)[:1] in ("/", "~", "$"):
        return [tok]
    if len(visited) + len(wrapped) > 200:
        return ["/"]  # more `cd` than is followed: judged as the root
    paths = []
    for d in [v for v in visited[:-1] if near_root(v) or not chain] + visited[-1:] + wrapped:
        p = re.sub(r"^//+", "/", posixpath.normpath(posixpath.join(d, tok)))
        fixed = re.split(r"/[^/]*[*?\[{]", p)[0] or "/"  # the part before the first glob
        if near_root(d) or ".." in tok.split("/") and (near_root(fixed) or posixpath.dirname(p).lower() == HOME.lower()):
            paths.append(re.sub("^" + re.escape(HOME) + "/Downloads(?=/)", "~/Downloads", p))
    return paths


def wrapper_dirs(seg):
    """The folders of `env -C / rm …` and `sudo -nD / bash -c …`: options before the program."""
    words = cmdscan._tokenize(seg.raw)[0] if seg.wrappers else []
    out = []
    for i, w in enumerate(words):
        if posixpath.basename(posix_path(w)) == seg.name:
            break
        m = re.match(r"-[A-Za-z]*?[CD]=?(.*)|--ch[a-z]*(?:=(.*))?$", w)
        if m:
            out += [m.group(1) or m.group(2)] if m.group(1) or m.group(2) else words[i + 1:i + 2]
    return out


def folders(to):
    """Where a cd to this word may lead: a `..` from every directory it may start in."""
    to = re.sub(r"^(~|\$\{?(HOME|USERPROFILE)\}?)(?=/|$)", lambda m: HOME, posix_path(to))
    to = re.sub(r"^~(?=\w)", "/home/", to)  # `~name`
    bases = visited[-1:] if chain or ".." not in to.split("/") else visited
    return list(dict.fromkeys(re.sub(r"^//+", "/", posixpath.normpath(posixpath.join(d, to))) for d in bases))


plain = True
for seg in scan.segments:
    chain = plain and ".." in seg.raw and leads_to(seg)
    plain = plain and stays_plain(seg)
    if len(visited) + len(wrapped) <= 200:
        wrapped += [d for w in wrapper_dirs(seg) for d in folders(w)]
        words = cmdscan._strip_redirects(seg.argv)[0]
        # with a redirection before its words a command is read twice: the reading with the words first counts
        if seg.name in ("cd", "pushd") and words[:1] == seg.argv[:len(words[:1])]:
            new = folders(next((a for a in words if a == "-" or a[:1] != "-"), "~"))
            visited = [v for v in visited if v not in new] + new
    for cand in candidates(seg):
        if cand.name not in ("rm", "rmdir"):
            continue
        flags = [t for t in cand.argv if t.startswith("-") and t != "-"]
        # `-R` is the same as `-r` for rm on both BSD and GNU; the first version
        # compared case-sensitively, so `rm -Rf /etc` read as non-recursive.
        recursive = any(
            ("r" in f[1:].lower() and not f.startswith("--")) or f in ("--recursive",)
            for f in flags
        )
        if cand.name == "rm" and not recursive:
            continue
        for tok in rm_words(cand):
            if any(map(dangerous_rm_target, [p for w in cmdscan.brace_alternatives(tok) or ["/"] for p in rm_paths(w)])):
                blocked.append("rm -rf on root/home path (%s)" % tok)
                break
        if blocked:
            break
    if blocked:
        break

# predicate 3: classic bash fork bomb
# Matched on the UNQUOTED text: a fork bomb inside quotes is a string.
FORK_BOMB = re.compile(r":\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:")
if FORK_BOMB.search(scan.code_view):
    blocked.append("fork bomb")

# predicate 4: force push to main/master
FORCE_FLAGS = ("--force", "-f", "--force-with-lease")


def targets_protected_ref(tokens):
    for tok in tokens:
        ref = tok.lstrip("+")
        ref = ref.split(":")[-1]
        ref = ref.rsplit("/", 1)[-1]
        if ref in ("main", "master"):
            return True
    return False


# git global flags take values: `git -C <path> push --force origin main` (review MED-4).
GIT_VALUE_FLAGS = {
    "-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path",
    "--super-prefix", "--config-env",
}
for seg in scan.segments:
    for cand in candidates(seg):
        if cand.name != "git":
            continue
        pos = cand.positionals(GIT_VALUE_FLAGS)
        if not pos or pos[0] != "push":
            continue
        # `--force-with-lease=main` takes a value, so exact membership missed it
        # and the short-flag heuristic below only looks at single-dash flags.
        # Compare the part before the `=`.
        forced = any(
            f.split("=", 1)[0] in FORCE_FLAGS
            or (f.startswith("-") and not f.startswith("--") and "f" in f[1:])
            for f in cand.argv if f.startswith("-")
        )
        forced = forced or any(t.startswith("+") for t in pos[1:])
        if forced and targets_protected_ref(pos[1:]):
            blocked.append("force push to main/master")
            break
    if blocked:
        break

# predicate 5: dropping the live database
# The phrase reaching a command that may run it is the danger; in `echo` or a heredoc
# it is a quotation. Unknown commands count as dangerous: the list says what is inert.
DROP_RE = re.compile(r"DROP\s+DATABASE\s+(IF\s+EXISTS\s+)?[\"\x27`]?crm_db", re.I)
# Text consumers only: sed, awk, less, more, open and code can run code (review MED-2).
# cp/mv/tee move bytes; predicate 6 covers write-then-execute.
INERT = {
    "", "echo", "printf", "cat", "tee", "gh", "git", "jq", "yq", "head", "tail",
    "grep", "egrep", "fgrep", "rg", "ag", "wc", "sort", "uniq", "cut", "tr",
    "diff", "comm", "column", "pbcopy", "true", ":", "test", "cp", "mv",
    "touch", "bat", "prettier", "date",
}
# `git -c core.pager="psql -c ..." log -1` runs psql, so git handed configuration is not
# inert. cmdscan also lifts each `git -c` value as a segment; both checks stay.
GIT_EXEC_FLAGS = ("-c", "--config-env", "--exec-path")


def is_inert(seg):
    name = os.path.basename(seg.name)
    if name not in INERT:
        return False
    # An uncertain parse must not be able to CLAIM inertness — that direction is
    # the one that loses data.
    if not seg.confident:
        return False
    if name == "git" and any(
        t == f or t.startswith(f + "=") for t in seg.argv for f in GIT_EXEC_FLAGS
    ):
        return False
    return True


for seg in scan.segments:
    if DROP_RE.search(seg.text()) and not is_inert(seg):
        blocked.append("DROP DATABASE crm_db (executed through `%s`)" % (seg.name or "?"))
        break
    for cand in candidates(seg):
        if cand.name == "dropdb" and "crm_db" in cand.positionals():
            blocked.append("dropdb crm_db")
            break
    if blocked:
        break

# predicate 6: write the SQL in one segment, execute the file in the next
# `echo "DROP DATABASE crm_db;" > /tmp/x.sql && psql -f /tmp/x.sql`: each segment alone
# is innocent, so predicate 5 missed it.
if not blocked:
    line_text = "\n".join(seg.text() for seg in scan.segments)
    if DROP_RE.search(line_text):
        written = {}
        for seg in scan.segments:
            argv = seg.argv
            for i, tok in enumerate(argv):
                if tok in (">", ">>", "1>", "&>") and i + 1 < len(argv):
                    written[argv[i + 1]] = seg
                elif tok.startswith(">") and len(tok.lstrip(">")) > 0:
                    written[tok.lstrip(">")] = seg
            if os.path.basename(seg.name) == "tee":
                for tok in seg.positionals(("-o",)):
                    written[tok] = seg
        for seg in scan.segments:
            if is_inert(seg):
                continue
            for tok in seg.argv:
                path = tok.lstrip("<")
                if path in written and written[path] is not seg:
                    blocked.append(
                        "DROP DATABASE crm_db is written into %s and executed right away through `%s`"
                        % (path, seg.name or "?")
                    )
                    break
            if blocked:
                break

# predicate 7: a shell no gate can read
# Every gate reads bash syntax, so what powershell, pwsh or cmd run was never judged. The
# PowerShell tool is denied for the same reason. Confident segments (echo, git commit -m)
# yield no argument readings, so a message that names a shell is never judged here.
# Fail closed (Master decision on #1294, after shape-by-shape patches kept leaking): any
# reading of the three shells refuses, by name, wherever it stands and whatever follows.
# Accepted false refusals: `go run ./cmd`, `pnpm add powershell`, `x=ls; $x` - run those by hand.
UNREAD_SHELLS = ("powershell", "pwsh", "cmd")


def unread_shell(word):
    # The last path part, any directory (`..\\x\\cmd`, drive-relative `C:cmd`) and an
    # extension stripped. `$COMSPEC` / `%COMSPEC%` name cmd.exe and nothing else.
    last = re.split(r"[/\\:]", word)[-1]
    # A package version (`npx pwsh@$VER`, `pwsh@7`) does not change the binary.
    last = re.sub(r"(?<=[\w.])@.*$", "", last)
    last = re.sub(r"^[^\w.]+|[^\w.]+$", "", last)
    last = re.sub(r"\.(exe|cmd|bat|com)$", "", last, flags=re.I).lower()
    # An 8.3 short name (`C:/PROGRA~1/POWERS~1/7/pwsh~1.exe`) is the same binary.
    short = re.fullmatch(r"(powers|pwsh|cmd)[^~]*~\d+", last)
    if short:
        return {"powers": "powershell"}.get(short.group(1), short.group(1))
    return "cmd" if last == "comspec" else last


def seg_words(seg):
    for tok in [seg.name] + list(seg.argv):
        for word in cmdscan._expand_token(tok, True):
            yield word


def refuse_dynamic(word):
    blocked.append("`%s` is a word the hook cannot know; it may run a shell whose syntax "
                   "no gate reads" % word)


# A dynamic word fails closed with no resolution (AUTO-SR-7 on #1294): the union of
# same-line assignments drifts from the shell state (`+=`, `read`, `for`, `export`,
# subshells). Accepted false refusal: `x=ls; $x`. Only command positions are judged
# (CR-M-8): the segment name, `seg.dynamic` and every candidate name. candidates()
# already unwraps the known wrappers and inline programs, so `env $x`, `timeout 5 $x`,
# `xargs $x`, `nice $x` and `bash -c "$x"` are judged through their candidate names.
# Arguments are never judged here, so a `$` inside single quotes (`awk \x27{print $1}\x27`)
# and an option value (`make test ARGS=$X`) stay allowed.
# shortcut: an unknown wrapper that executes a dynamic argument (`unknown-tool $x`) is
# not judged; upgrade by adding that wrapper to the cmdscan wrapper table.
# No exception for a package version (AUTO-SR-12 / AUTO-SR-15): the analyzer names a
# segment by its basename and splits runner flags into words, so an exemption keyed on
# the name was unsafe. Accepted false refusal: `npx -y pkg@$VER`.
# A truncated scan is refused below with its own reason; do not mask it.
def dynamic_names(seg, depth=0):
    # CR-M-11 (#1294): a name with spaces is a program string (`watch -n 5 \x27ls $X\x27`),
    # so its own command words are judged, not its arguments. It is scanned as a command
    # line; past three levels, or on a truncated scan, the whole string counts as dynamic.
    out = []
    for c in [seg] + candidates(seg):
        if not re.search(r"\s", c.name.strip()):
            if dynamic_word(c.name):
                out.append(c.name)
            continue
        inner = cmdscan.scan(c.name) if depth < 3 else None
        if inner is None or inner.truncated:
            out += [c.name] if dynamic_word(c.name) else []
            continue
        for s in inner.segments:
            out += dynamic_names(s, depth + 1)
    # seg.dynamic too: the name is a basename, so its `$` may be gone (`$\x27\\x63md\x27`).
    # A program string keeps its `$`, and was judged above by its own command words.
    if seg.dynamic and not (re.search(r"\s", seg.name.strip()) and dynamic_word(seg.name)):
        out.insert(0, seg.name)
    return out


test_at = None  # the depth of an open `[[`: a variable in it is no command, up to its `]]`
for seg in scan.segments:
    if blocked:
        break
    if re.match(r"\s*" + cmdscan.KEYWORDS_RE + r"\[\[\s", seg.raw):
        test_at = seg.depth
    in_test = test_at == seg.depth
    if in_test and re.search(r"(^|\s)\]\]([\s<>&;|)]|$)", seg.raw):
        test_at = None
    if not scan.truncated and not in_test:
        dyn = dynamic_names(seg)
        if dyn:
            refuse_dynamic(dyn[0])
            break
    # SO-M-5 (#1294): an assignment that names a shell (`(PAGER=powershell; git log)`) is
    # read by whatever runs later with that variable in its environment, so any assignment
    # word whose value names one of the three shells refuses, prefix or standalone.
    shell_vars = ["%s=%s" % (k, v) for k, v in seg.env.items()
                  if any(unread_shell(w) in UNREAD_SHELLS for w in str(v).split())]
    if shell_vars:
        blocked.append("`%s` names a shell whose syntax no gate reads" % shell_vars[0])
        break
    # A segment the analyzer did not understand: every word may be the command, including
    # the ones too odd to be a reading (a quoted path).
    words = [] if seg.confident else list(seg_words(seg))
    named = [w for w in words if unread_shell(w) in UNREAD_SHELLS]
    if named:
        blocked.append("`%s` runs a shell whose syntax no gate reads" % named[0])
        break
    for cand in candidates(seg):
        if unread_shell(cand.name) in UNREAD_SHELLS:
            blocked.append("`%s` runs a shell whose syntax no gate reads" % cand.name)
            break

# predicate 8: an alias body no gate reads
# SR-M-7 (#1294): `alias ls=\x27rm -rf /etc\x27` turns a later `ls` into anything, and no
# gate reads the body. Agents never need an alias or expand_aliases, so defining one (an
# `=` in the arguments), writing BASH_ALIASES, or `shopt -s expand_aliases` refuses.
# Listing (`alias`, `alias ls`) stays allowed.
# AUTO-SR-11 / AUTO-SR-14 / AUTO-SR-16..18 (#1294): the per-position checks kept missing
# routes, so they are replaced by a coarse rule. A command whose raw text names the alias
# table or posix mode refuses outright: BASH_ALIASES, POSIXLY_CORRECT, SHELLOPTS,
# expand_aliases, or the word posix, in any case (posix mode turns alias expansion on in a
# non-interactive bash). Accepted false refusal: a message or a search that mentions one.
# `alias` refuses on any argument with `=` or a dynamic one; listing (`alias`, `alias ls`)
# stays allowed. A builtin that assigns to a name it reads from its arguments refuses on a
# dynamic TARGET or a dynamic option word, because the name may be BASH_ALIASES under a
# spelling no check sees: the NAME of `NAME=VALUE` and a bare operand of declare and friends,
# every word of read / mapfile, the first two operands of getopts, the word after printf -v
# and wait -p. A dynamic VALUE is allowed (`local x="$1"`); a value naming a shell is SO-M-5.
# `let` refuses on any dynamic argument. The target rule reads the segment itself, not its
# punctuation readings, which split a value into words that look like bare targets.
# AUTO-SR-13: a nameref (`declare -n a=BASH_ALIASES`) refuses in any reading.
# set, shopt and bash/sh refuse on a dynamic option word, which may name posix.
# AUTO-SR-22: an integer attribute (`declare -i x=$y`) evaluates the value as arithmetic, and
# `a[$(cmd)]` in it runs, so a declarer with `i` in its options refuses on any dynamic word
# in the command (a later `x=$y` is evaluated too). AUTO-SR-23: the value relaxation holds
# only for the segment itself, unwrapped and top level; `env declare x=$y` or a reading
# refuses on any dynamic argument. AUTO-SR-24: BASHOPTS and BASH_ENV join the names; ENV
# (read by sh at startup) is matched case-sensitively and only as an assignment or a
# declarer target, so the `env` command and `.env` files pass.
ALIAS_WORDS = re.compile(
    r"BASH_ALIASES|POSIXLY_CORRECT|SHELLOPTS|BASHOPTS|BASH_ENV|expand_aliases|\bposix\b", re.I)
ENV_ASSIGN = re.compile(r"(?<![\w.])ENV\+?=")
# SO-H-9: a git alias set through the environment for one run. SR-M-12: a config file
# swapped in through the environment can define one; refused wherever it is assigned.
GIT_ALIAS_ENV = re.compile(r"GIT_CONFIG_(KEY_\w*|PARAMETERS)=\W{0,3}(alias\.|include|\$)"
                           r"|(?<![\w.])GIT_CONFIG(_GLOBAL|_SYSTEM)?=", re.I)
DECLARERS = ("declare", "typeset", "local", "export", "readonly")
TARGET_READERS = ("read", "mapfile", "readarray", "getopts", "printf", "wait")
# #1304: brace and glob expansion build an option name at run time (`shopt -s expand_{x,y}`,
# `shopt -s expand_al*`), so an option word of set / shopt / bash / sh that holds one refuses.
OPTION_GLOB = re.compile(r"[*?\[{]")
# #1304: `for ENV in …` assigns the loop variable; the analyzer names that segment `ENV`.
FOR_TARGET = re.compile(r"^\s*for\s+(ENV|PS[0-4]|PROMPT_COMMAND)\b")


def short_opts(args, letters):
    # A short option cluster (`-n`, `-gn`, `+O`) that contains one of `letters`.
    return any(a[:1] in "-+" and a[1:2] not in ("", "-") and set(a[1:]) & set(letters)
               for a in args)


def opt_value(args, letter):
    # The word a short option takes, glued (`-vNAME`) or next (`-v NAME`).
    for i, a in enumerate(args):
        if a[:1] == "-" and a[1:2] not in ("", "-") and letter in a[1:]:
            rest = a[a.index(letter, 1) + 1:]
            yield rest or (args[i + 1] if i + 1 < len(args) else "")


def targets(name, args):
    words = [a for a in args if a != "--" and not a.startswith(("-", "+"))]
    if name in DECLARERS:
        return [a.split("=", 1)[0] for a in words]
    if name in ("read", "mapfile", "readarray"):
        return args
    if name == "getopts":
        return words[:2]
    return list(opt_value(args, {"printf": "v", "wait": "p"}[name]))


def quoted_script_path(program, raw):
    # Backlog 582: `bash "$H/run.sh"`, the whole word in double quotes. It stays one word, and
    # with a `/` in it that word is a path or an option bash rejects (`-o/run.sh`), whatever
    # `$H` holds. Unquoted it may split into options: refused. Only the shell and its options
    # may stand before it, so this word is the operand itself and not a twin of it given to a
    # wrapper (`flock "$H/run.sh" bash $H/run.sh`) or standing later (`$H""/run.sh`).
    return (re.fullmatch(r"\$(\w+|\{\w+\})/([\w./-]|\$(?=\w)|\$\{\w+\})+", program) is not None
            and re.match(r"\s*(?:(?:if|then|elif|else|while|until|do|!|\{)\s+)*(?:\w+=[\w./:-]*\s+)*"
                         r"(?:[\w./-]*/)?(?:ba|z|da|k)?sh\s+(?:-[\w-]+\s+)*\x22"
                         + re.escape(program) + r"\x22(?=[\s;|&)]|$)", raw) is not None)


def shell_opts_dynamic(args, raw=""):
    # AUTO-SR-20: a dynamic word up to the first operand (included), and a dynamic word after
    # an `-o` / `-O` cluster anywhere in the argv, past `-c` too (`bash -c -o "$m" x`).
    # CR-M-9 / SO-H-6 / SR-H-9 (#1294): cmdscan.shell_program finds the program string the
    # way the shell does, options after `-c` included. The program is not judged here,
    # because predicate 7 reads it as nested segments (`bash -c \x27echo "$1"\x27 _ x` is
    # allowed, `bash -c -x "$x"` refuses there); a script operand is judged like an option.
    program, is_code, flags, values = cmdscan.shell_program(args)
    # #1304 follow-up: a script operand that starts with a literal path character
    # (`bash scripts/tests/$t`) is the script path whatever `$t` holds; any words it
    # splits into are the script's arguments, never bash options.
    script = not is_code and program is not None and (
        re.match(r"[\w./]", program) or quoted_script_path(program, raw))
    words = flags + values + ([] if is_code or program is None or script else [program])
    return any(dynamic_word(w) for w in words)


def git_alias_key(key):
    # An alias body, or an include file that can carry one (SR-M-12).
    key = key.lower()
    return key.startswith("alias.") or key == "include.path" or (
        key.startswith("includeif.") and key.endswith(".path"))


def git_alias_write(args):
    # SO-H-9 (#1294): a git alias whose body starts with `!` is a shell command no gate
    # reads (`git config alias.x \x27!rm -rf /etc\x27`, then `git x`). Refused: a config
    # write to an `alias.*` key or to a dynamic key, in any scope; a section renamed to
    # `alias`; and the per-run `git -c alias.x=...` / `--config-env`. Reads stay allowed.
    # SR-M-12: `include.path` / `includeIf.*.path` load a file that can define an alias.
    # The environment forms (GIT_CONFIG_KEY_<n>, GIT_CONFIG_PARAMETERS, GIT_CONFIG_GLOBAL,
    # GIT_CONFIG_SYSTEM, GIT_CONFIG) are GIT_ALIAS_ENV.
    # SR-M-11: `config` is found as any word (`git --attr-source HEAD config ...`), and a
    # `-c` pair as any word pair. Accepted false refusal: `config` as another value.
    for i, a in enumerate(args):
        nxt = args[i + 1] if i + 1 < len(args) else ""
        pair = None
        if a.startswith("-c") and not a.startswith("--"):
            pair = a[2:] or nxt
        elif a.startswith("--config-env"):
            pair = a.split("=", 1)[1] if "=" in a else nxt
        if pair is not None and git_alias_key(pair.split("=", 1)[0]):
            return True
    # A dynamic `-c` / `--config-env` pair (SO-H-12) only among the global options, so
    # `git commit -c "$sha"` passes.
    k = 0
    while k < len(args) and args[k].startswith("-"):
        if args[k] in ("-c", "--config-env") and k + 1 < len(args) and dynamic_word(args[k + 1]):
            return True
        if args[k].startswith(("-c", "--config-env")) and dynamic_word(args[k]):
            return True
        k += 2 if args[k] in GIT_VALUE_OPTS else 1
    for i in git_config_starts(args):
        parsed = git_config_args(args, i)
        if not parsed:
            continue
        sub, opts, operands = parsed
        if sub == "rename-section" or "--rename-section" in opts:
            if any(dynamic_word(o) or o.lower().split(".")[0] in ("alias", "include")
                   or o.lower().startswith("includeif") for o in operands[1:]):
                return True
            continue
        write = git_config_write(args, i)
        if write is not None and (dynamic_word(write[0]) or git_alias_key(write[0])):
            return True
    return False


# git's global options that take the next word as their value.
GIT_VALUE_OPTS = ("-C", "-c", "--config-env", "--git-dir", "--work-tree", "--namespace",
                  "--attr-source")


def git_config_starts(args):
    # Every index where `config` may be the subcommand. The word after git's global options
    # comes first: `git -C config config core.pager x` names it after a value that is also
    # `config`. Every other `config` word follows, so a shape this walk misreads fails closed.
    k = 0
    while k < len(args) and args[k].startswith("-"):
        k += 2 if args[k] in GIT_VALUE_OPTS else 1
    return sorted((i for i, a in enumerate(args) if a == "config"), key=lambda i: i != k)


def git_config_args(args, start=None):
    # (subcommand, options, operands) of the `git config` call at args[start], or None.
    starts = git_config_starts(args) if start is None else [start]
    if not starts:
        return None
    rest = args[starts[0] + 1:]
    sub = None
    if rest[:1] and rest[0] in ("set", "get", "list", "unset", "rename-section",
                                "remove-section", "edit"):
        sub, rest = rest[0], rest[1:]
    opts, operands, j = [], [], 0
    while j < len(rest):
        a = rest[j]
        if a.startswith("-") and a != "--":
            opts.append(a)
            j += 2 if a in ("-f", "--file", "--blob", "--type", "--default",
                            "--comment", "--value") else 1
            continue
        if a != "--":
            operands.append(a)
        j += 1
    return (sub, opts, operands) if operands else None


def git_config_write(args, start=None):
    # (key, value) of a `git config` write in args, or None for a read or no config call.
    parsed = git_config_args(args, start)
    if not parsed:
        return None
    sub, opts, operands = parsed
    if sub == "rename-section" or "--rename-section" in opts:
        return None
    reads = ("--get", "--list", "-l", "--unset", "--remove-section", "-e", "--edit")
    if sub in ("get", "list", "unset", "remove-section", "edit") or (
            sub is None and any(o.startswith(reads) for o in opts)):
        return None
    write = sub == "set" or len(operands) > 1 or any(
        o in ("--add", "--replace-all") for o in opts)
    return (operands[0], operands[1] if len(operands) > 1 else "") if write else None


# #1304: a stored git config key whose value git RUNS later, under a command this hook reads
# as inert (`git config core.pager '<cmd>'`, then `git log`). The write is the only moment the
# command is visible, so a write to one of these keys refuses whatever the value; so does any
# value led by `!` (a shell command for alias, credential and pager values). Per-run
# `git -c key=value` is not here: cmdscan reads that value as code on the same line.
GIT_EXEC_KEY = re.compile(
    r"(core\.(pager|editor|sshcommand|fsmonitor|hookspath|askpass|gitproxy)|sequence\.editor"
    r"|diff\.external|diff\..+\.(textconv|command)|merge\..+\.driver"
    r"|filter\..+\.(clean|smudge|process)|credential(\..+)?\.helper"
    r"|gpg(\..+)?\.(program|defaultkeycommand)|hook\..+\.command|(merge|diff)tool\..+\.(cmd|path)"
    r"|core\.alternaterefscommand|trailer\..+\.(command|cmd)|init\.templatedir|imap\.tunnel"
    r"|guitool\..+\.cmd|instaweb\.httpd|tar\..+\.command|sendemail\.smtpserver|gui\.editor"
    r"|pager\..+|remote\..+\.(uploadpack|receivepack)|uploadpack\.packobjectshook"
    r"|sendemail\..*cmd|(web|man|browser)\..*(browser|cmd|path)|interactive\.difffilter"
    r"|protocol\.(.+\.)?allow)", re.I)
# The `ext::` transport runs its URL as a command. cmdscan (GIT_EXT_URL_RE) lifts a leading
# `ext::<cmd>` as code, but ext's `% ` escape hides the words from it (`ext::sh -c rm% -rf% /etc`),
# and `url.ext::….insteadOf` does not lead with it. Nothing here uses ext::, so any git word
# that carries it refuses.
GIT_EXT_URL = re.compile(r"(^|[\s=.'\"])ext::", re.I)


# The same keys set for one run through the environment (GIT_ALIAS_ENV has the alias form):
# a GIT_EXEC_KEY right after `GIT_CONFIG_KEY_<n>=` (up to three non-word characters between),
# or anywhere after `GIT_CONFIG_PARAMETERS=` on the same line. A raw match of the command text.
#
# Fix round 3 (F3, #1659 SR-L-1): one regex over the line was quadratic (`.*?` before
# alternatives holding `.+`: 4.5 s on 100 KB). Now linear, with the same matches: each
# top-level alternative of GIT_EXEC_KEY is tried on its own, and one holding `.+` / `.*` only
# at the FIRST place on a line where its head (`diff.`, `credential.`, `(merge|diff)tool.`)
# occurs among the allowed starts. That loses nothing: `.` stops at a newline, so a match
# from a later start on the same line is also a match from the first, its `.+` absorbing
# the text between. Alternatives without one are bounded and tried at every start.
GIT_ENV_KEY_RE = re.compile(r"GIT_CONFIG_KEY_\w*=", re.I)
GIT_ENV_PARAMS_RE = re.compile(r"GIT_CONFIG_PARAMETERS=", re.I)


def _exec_key_alternatives():
    body = GIT_EXEC_KEY.pattern
    assert body.startswith("(") and body.endswith(")"), "GIT_EXEC_KEY must be one group"
    alts, depth, cur = [], 0, ""
    for ch in body[1:-1]:
        if ch == "|" and depth == 0:
            alts.append(cur)
            cur = ""
            continue
        depth += {"(": 1, ")": -1}.get(ch, 0)
        assert depth >= 0, "GIT_EXEC_KEY is not one group"
        cur += ch
    alts.append(cur)
    out = []
    for alt in alts:
        head = re.match(r"(?:\([a-z|]+\)|[a-z])+", alt)
        # Every head is followed by a dot; the first-start rule depends on it.
        assert head and alt[head.end():].startswith(("\\.", "(\\.")), alt
        out.append((re.compile(head.group(0) + r"\.", re.I),
                    re.compile(r"(?:%s)\b" % alt, re.I),
                    ".+" in alt or ".*" in alt))
    return out


GIT_EXEC_KEY_ALTS = _exec_key_alternatives()


def git_exec_env(text):
    # Allowed starts: (position, None) = exactly there; (position, line end) = anywhere up to it.
    starts = []
    for m in GIT_ENV_KEY_RE.finditer(text):
        k = m.end()
        starts.append((k, None))
        while k < m.end() + 3 and k < len(text) and re.match(r"\W", text[k]):
            k += 1
            starts.append((k, None))
    covered = -1
    for m in GIT_ENV_PARAMS_RE.finditer(text):
        if m.start() < covered:
            continue  # a later PARAMETERS= on the same line adds no start
        covered = text.find("\n", m.end())
        covered = len(text) if covered < 0 else covered
        starts.append((m.end(), covered))
    starts.sort()
    tried = {}  # unbounded alternative -> end of the line it was already tried on
    for head, alt, unbounded in GIT_EXEC_KEY_ALTS:
        for pos, until in starts:
            if unbounded:
                if pos < tried.get(alt, -1):
                    continue
                h = head.search(text, pos, until) if until is not None else head.match(text, pos)
                if h is None:
                    continue
                end = text.find("\n", h.start())
                tried[alt] = len(text) if end < 0 else end
                if alt.match(text, h.start()):
                    return True
            elif (alt.search(text, pos, until) if until is not None else alt.match(text, pos)):
                return True
    return False


def git_exec_config_write(args):
    for i in git_config_starts(args):
        write = git_config_write(args, i)
        if write is not None and (GIT_EXEC_KEY.fullmatch(write[0]) is not None
                                  or write[1].lstrip()[:1] == "!"):
            return True
    return False


PLAIN_VARS = re.compile(r"\$(?:(?:PATH|HOME|PWD)\b|\{(?:PATH|HOME|PWD)\})")


def alias_route(cand, own):
    name = cand.name.lstrip("\\")
    args = list(cand.argv)
    if name == "alias":
        return any("=" in a or dynamic_word(a) for a in args)
    if name in ("declare", "typeset", "local") and short_opts(args, "n"):
        return True
    if name == "let":
        return any(dynamic_word(a) for a in args)
    if name in DECLARERS and (short_opts(args, "i") and dynamic_word(cmd)
                              or "ENV" in targets(name, args)):
        return True
    # #1304: ENV set by a builtin that reads the value at run time (`read ENV`, `printf -v ENV`).
    if name in TARGET_READERS and "ENV" in targets(name, args):
        return True
    # Backlog 582: `printf` assigns only through `-v`, an option it reads before the format. A
    # literal first word that is no option is the format, so a printf that starts with one
    # assigns nothing, whatever the reading (`awk \x27{printf "%s", $1}\x27`). A redirect may
    # stand before the options (`printf >f -v "$x"`), so a word that can be one exempts nothing.
    if name == "printf" and args and not re.match(r"-|.*[<>&]", args[0], re.S) and not dynamic_word(args[0]):
        return False
    if own is not None and name in DECLARERS + ("read", "mapfile", "readarray", "getopts",
                                                "printf", "wait"):
        if not own:
            # `export PATH="/x:$PATH"`: a literal name, and a value that holds no other expansion
            return any(dynamic_word(PLAIN_VARS.sub("", a) if re.match(r"\w+=", a) else a) for a in args)
        if any(a[:1] in "-+" and dynamic_word(a) for a in args):
            return True
        return any(dynamic_word(t) for t in targets(name, args))
    if name in ("set", "shopt"):
        # SO-M-7 (#1294): bash honours `shopt -s -- expand_aliases` and `set -o -- "$m"`, so
        # words past `--` are option names too, unless `set` has no `-o` / `+o` cluster: then
        # they are the positional parameters (`set -- "$@"` stays allowed).
        before = args[:args.index("--")] if "--" in args else args
        if name == "shopt" or short_opts(before, "o"):
            before = args
        return any(dynamic_word(a) or OPTION_GLOB.search(a) for a in before)
    if name in ("bash", "sh"):
        flags, values = cmdscan.shell_program(args)[2:]
        return shell_opts_dynamic(args, cand.raw) or any(OPTION_GLOB.search(w) for w in flags + values)
    if name == "git":
        return git_alias_write(args)
    return False


if not blocked and (ALIAS_WORDS.search(cmd) or ENV_ASSIGN.search(cmd)
                    or GIT_ALIAS_ENV.search(cmd)):
    blocked.append("defining an alias, or enabling alias expansion, hides a command "
                   "body no gate reads")
for seg in scan.segments:
    if blocked:
        break
    cands = candidates(seg)
    # AUTO-SR-19: quoting splits a name in the raw text (`expand""_aliases`), so the
    # dequoted words, every reading and every assignment are searched too.
    words = list(seg_words(seg)) + [w for c in cands for w in [c.name] + list(c.argv)]
    for env in [seg.env] + [c.env for c in cands]:
        words += [str(k) for k in env] + [str(v) for v in env.values()]
    top = not seg.wrappers and not seg.depth
    # None: a reading that repeats the segment itself with its values split into words;
    # the segment already answers for it.
    own = [top if c is seg else (None if top and c.name == seg.name else False) for c in cands]
    loop_var = FOR_TARGET.match(seg.raw)
    if (any(ALIAS_WORDS.search(w) or ENV_ASSIGN.search(w) for w in words)
            or any("ENV" in env for env in [seg.env] + [c.env for c in cands])
            or (loop_var is not None and loop_var.group(1) == "ENV")
            or any(alias_route(c, o) for c, o in zip(cands, own))):
        # Backlog 582: name the words that were read, or a false refusal cannot be rewritten.
        routes = [" ".join([c.name] + list(c.argv)[:3]) for c, o in zip(cands, own) if alias_route(c, o)]
        note = " (read as `%s`)" % routes[0][:80] if routes else ""
        if routes and routes[0].startswith(("bash ", "sh ")):
            note += "; a script path held in a variable passes as one quoted word: `bash \"$DIR/x.sh\"`"
        blocked.append("defining an alias, or enabling alias expansion, hides a command "
                       "body no gate reads" + note)

# predicate 9: a variable that makes a later shell run code (#1304)
# A prompt string (PS0-PS4) is expanded like a double-quoted word at every prompt and at every
# `set -x` trace line, so `$( )` and backticks in it run (`PS4='$(cmd)' bash -x -c true`), and
# so does a value taken from a variable. PROMPT_COMMAND runs at every prompt. BASH_FUNC_* in
# the environment defines a function every child bash imports. The assignment itself refuses,
# wherever it stands (a prefix, alone, `export`, `env`, a declarer, `read`, `printf -v`, `for`),
# so `set -a` / allexport and a same-shell `set -x` need no state tracking. A prompt value that
# only names the trace line (`PS4='+ ${BASH_SOURCE}:${LINENO}: '`) stays allowed.
# Accepted false refusal: any other `$` in a prompt value, any PROMPT_COMMAND with a `$`.
PROMPT_VARS = ("PS0", "PS1", "PS2", "PS3", "PS4", "PROMPT_COMMAND")
PROMPT_REF = re.compile(r"\$(\{(LINENO|BASH_SOURCE|FUNCNAME|BASH_LINENO)(\[\d+\])?\}"
                        r"|(LINENO|BASH_SOURCE|FUNCNAME|BASH_LINENO)\b)")
FUNC_EXPORT = re.compile(r"(?<![\w.])BASH_FUNC_\S*=")


def runs_at_prompt(name, value):
    return name in PROMPT_VARS and re.search(r"[$\x60]", PROMPT_REF.sub("", str(value)))


def startup_code(seg):
    cands = [seg] + candidates(seg)
    for c in cands:
        for k, v in c.env.items():
            if runs_at_prompt(k, v) or str(k).startswith("BASH_FUNC_"):
                return "%s=%s" % (k, v)
        name, args = c.name.lstrip("\\"), list(c.argv)
        if FUNC_EXPORT.search(name) or (name in ("env",) + DECLARERS
                                        and any(FUNC_EXPORT.search(a) for a in args)):
            return "BASH_FUNC_"
        if name in DECLARERS:
            for a in args:
                k, eq, v = a.partition("=")
                if eq and runs_at_prompt(k, v):
                    return a
        if name in TARGET_READERS:
            hit = [t for t in targets(name, args) if t in PROMPT_VARS]
            if hit:
                return "%s %s" % (name, hit[0])
    loop_var = FOR_TARGET.match(seg.raw)
    if loop_var is not None and loop_var.group(1) != "ENV":
        return "for %s" % loop_var.group(1)
    return None


for seg in scan.segments:
    if blocked:
        break
    hit = startup_code(seg)
    if hit:
        blocked.append("`%s` makes a later shell run code no gate reads (a prompt string, "
                       "PROMPT_COMMAND or an exported function)" % hit[:80])

# predicate 10: a git config write that git runs later (#1304)
# `git config core.pager '<cmd>'` stores a command, and the `git log` that runs it reads as
# inert. Writing straight into a git config file (`>>`, `tee`) is the same write without the
# `git config` call, so it refuses too, and so does any write under a `.git/` directory: a hook
# file runs under a later commit, and `config.worktree` is a config file. The path is
# normalized first (`.git//config`, `.git/x/../config`). Other writers (cp, mv, sed -i, an
# editor, a script) are an accepted limit: a list of every program that writes a file cannot
# be complete.
#
# Fix round 3 (F2, #1659 CR-M-1): the match ignores case (`.GIT/config` is `.git/config` on
# macOS), and a path that starts with the git directory spelled at run time counts as `.git`:
# `$GIT_DIR` / `$GIT_COMMON_DIR` (any `${…}` form), and any leading variable or substitution
# when the line asks `git rev-parse` for the git directory (`$(git rev-parse --git-dir)/config`,
# `d=$(git rev-parse --git-common-dir); … > "$d/hooks/x"`). The second form fails closed: an
# unrelated `$tmp/config` on such a line refuses too.
GIT_CONFIG_FILE = re.compile(r"(^|/)(\.git/.+|\.gitconfig|gitconfig|\.config/git/config)$", re.I)
GIT_DIR_VAR = re.compile(r"^\$(\{)?(GIT_DIR|GIT_COMMON_DIR)\b(?(1)[^}]*\})")
DYNAMIC_HEAD = re.compile(r"^\$(\{[^}]*\}|\w+)")
GIT_DIR_QUERY = ("--git-dir", "--git-common-dir", "--absolute-git-dir", "--git-path")
ASKS_GIT_DIR = any(cmdscan._command_name(s.name) == "git" and "rev-parse" in s.argv and any(a in GIT_DIR_QUERY for a in s.argv)
                   for s in scan.segments)


def git_config_target(path):
    # The path with a run-time git directory spelled `.git`; then the GIT_CONFIG_FILE match.
    head = GIT_DIR_VAR.match(path) or (ASKS_GIT_DIR and DYNAMIC_HEAD.match(path))
    if head:
        path = ".git/" + (path[head.end():].lstrip("/") or "x")
    return GIT_CONFIG_FILE.search(os.path.normpath(path)) is not None


def written_paths(seg):
    # Files a segment writes through a redirection, or as a tee operand.
    # Fix round 5 (SR-L-2): `exec 3>>.git/config` opens the file for a later `>&3`; exec is
    # unwrapped, so its redirect is only in the payload. A numbered fd (`3>>`) is a write too.
    out = cmdscan.write_targets(list(seg.payload if "exec" in seg.wrappers else seg.argv))
    if os.path.basename(seg.name) == "tee":
        out += seg.positionals(("-o",))
    return [p for p in out if p]


if not blocked and git_exec_env(cmd):
    blocked.append("a git config key that runs a command is set through the environment; git "
                   "runs it under a command this hook reads as harmless")
for seg in scan.segments:
    if blocked:
        break
    for cand in [seg] + candidates(seg):
        if cand.name == "git" and any(GIT_EXT_URL.search(a) for a in cand.argv):
            blocked.append("a git `ext::` transport runs a command; git runs it under a "
                           "fetch or clone this hook reads as harmless")
            break
        if cand.name == "git" and git_exec_config_write(list(cand.argv)):
            blocked.append("a git config key that runs a command is written; git runs it later "
                           "under a command this hook reads as harmless")
            break
        hit = [p for p in written_paths(cand) if git_config_target(p)]
        if hit:
            blocked.append("`%s` is a git config or hook file; a write to it can store a command "
                           "git runs later" % hit[0])
            break

# predicate 11: an inline program named at run time (#1304)
# `node -e "$x"`, `python3 -c "$(cat f)"`: the program text starts with a word the hook cannot
# know, so nothing it runs can be read. A dynamic word INSIDE literal code (`python3 -c
# "print($n)"`) stays allowed: that is everyday use, and the code around it is visible.
# Accepted limit: an interpolation later in literal code (`node -e "f(); $x"`).
# Per interpreter: long code flags, short code letters, short letters that take no value (a
# cluster such as `-pe` / `-Ic` is read through them), and options whose value is the next
# word. The walk stops at the first operand (the script) and at python `-m`, so a flag of the
# script itself (`node x.js -p "$PORT"`, `python3 -m pytest -c "$CFG"`) is not read.
INLINE_CODE_FLAGS = {
    "node": (("--eval", "--print"), "ep", "ic", ("-r", "--require", "--import", "-C",
                                                 "--conditions", "--loader")),
    "bun": (("--eval", "--print"), "ep", "", ("-r", "--preload", "--cwd")),
    "python": ((), "c", "bBdEhiIOPqsSuvx", ("-W", "-X")),
    "perl": ((), "eE", "nplaswtTWXcuU", ()),
    "ruby": ((), "e", "nplacswvdy", ("-I", "-r", "-C")),
    "php": ((), "r", "ahilmqsHw", ("-c", "-d", "-z")),
    "osascript": ((), "e", "", ("-l",)),
    "expect": ((), "c", "dDinNbv", ()),
}
DYNAMIC_START = re.compile(r"\s*(\$[\w{(!@*#?$-]|\x60)")


def inline_program_dynamic(cand):
    name = re.sub(r"[\d.]+$", "", os.path.basename(cand.name))
    args = list(cand.argv)
    if name == "deno":
        ops = [a for a in args if a[:1] != "-"]
        return len(ops) > 1 and ops[0] == "eval" and DYNAMIC_START.match(ops[1]) is not None
    if name not in INLINE_CODE_FLAGS:
        return False
    longs, code, plain, takes_value = INLINE_CODE_FLAGS[name]
    i = 0
    while i < len(args):
        a, value = args[i], None
        nxt = args[i + 1] if i + 1 < len(args) else ""
        if a == "--" or a[:1] != "-" or a == "-" or (name == "python" and a.startswith("-m")):
            return False
        if a.split("=", 1)[0] in longs:
            value = a.split("=", 1)[1] if "=" in a else nxt
        elif a in takes_value or (a[:2] == "--" and "=" not in a):
            # an unknown long option may take the next word: skipping it fails closed, but a
            # next word that is itself an option is read (`node --inspect -e "$x"`)
            i += nxt[:1] != "-"
        elif a[1:2] != "-":
            for j, ch in enumerate(a[1:], 1):
                if ch in code:
                    rest = a[j + 1:]
                    # `node -pe "$x"`: a rest of flag letters is more flags, the code is next
                    value = nxt if not rest or all(c in code + plain for c in rest) else rest
                    if rest and value == nxt and DYNAMIC_START.match(rest):
                        value = rest
                    break
                if ch not in plain:
                    i += not a[j + 1:] and nxt[:1] != "-"  # it may take the next word
                    break
        if value is not None and DYNAMIC_START.match(value):
            return True
        i += 2 if value is not None and value is nxt and "=" not in a else 1
    return False


for seg in scan.segments:
    if blocked:
        break
    for cand in [seg] + candidates(seg):
        if inline_program_dynamic(cand):
            blocked.append("`%s` runs an inline program named at run time; no gate can read "
                           "it" % cand.name)
            break

# the analyzer admitting it did not finish
# Nesting past MAX_DEPTH leaves code unread, so it refuses.
if not blocked and scan.truncated:
    blocked.append(
        "the command nests deeper than the parse limit — some code was not read"
    )

if not blocked:
    sys.exit(0)

refuse(blocked[0])
