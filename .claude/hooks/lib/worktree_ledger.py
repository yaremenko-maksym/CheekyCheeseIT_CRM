# The worktree-ownership ledger of pre:bash:cross-agent-blast, and the recorder that
# post:bash:worktree-ledger runs.
#
#   imported by lib/cross_agent_blast_analyzer.py  — path helpers, is_owned, write_pending
#   run as `python3 -I -B worktree_ledger.py post` — the PostToolUse(Bash) recorder, payload on stdin
#
# WHY RECORDING MOVED OUT OF THE PreToolUse HOOK (backlog 227, 228, 234, 300, 322).
# Until 2026-12-15 the pre hook appended "<agent_id>\t<path>" when it SAW a literal
# `git worktree add`. Four defects followed from recording before git ran and from a
# literal-only reader: a failed add (bad sha) left a line for a tree never created (227);
# an add through a variable (234) or behind `cd X &&` (300) recorded nothing, so its
# maker could not remove it; and the main thread has no agent_id, so neither the
# orchestrator's own checkouts nor its stranded children's were removable (228, 322).
#
# THE MECHANISM NOW. The pre hook, for a command holding a `git worktree add` segment in
# any target form, writes a snapshot of the worktree list plus a timestamp to
# <pending root>/.cross-agent-pending/<tool_use_id>. The post hook (fires on success
# and on failure — a failing chain may still have created the tree) lists the worktrees
# again and records a path only when it is
#   (i)   strictly below a scratch root of THIS caller (own scratch from cwd, or the
#         caller's own session root: the session component equals the payload session_id),
#   (ii)  absent from the snapshot,
#   (iii) its `<path>/.git` changed at or after the snapshot time, and
#   (iv)  a literal target of an add in the post payload's OWN command — or, for an add
#         whose target is not a literal (variable, relative), one of at most that many
#         such new paths (a sibling's concurrent add would otherwise be recorded as mine).
# A failed add creates nothing, so nothing is recorded. A listing that fails is not an
# empty snapshot: then no pending file is written and nothing is recorded.
#
# LEDGER v2: one line per tree, "<agent_id or ->\t<session_id>\t<abs posix path>".
# Old 2-field lines "<agent_id>\t<path>" are still read (agent-owned, session unknown)
# and never written.
#
# STATED GAPS (accepted, each needs a deliberate act):
#   - The ledger and the pending snapshots live in the agent-writable scratchpad. The
#     pre hook refuses a Bash command that writes them by name (LEDGER-WRITE), but not an
#     interpreter write (python/node open()), a path held in a variable (`echo x >> "$L"`),
#     or the Write/Edit tools, which no Bash hook sees.
#   - A sibling's tree that appears inside my window is NOT proven mine by being new, named
#     or counted: a long command can wait for a sibling's predictable path and then name
#     it in a failing add. Two checks close what a hooked sibling does: (v) no OTHER open
#     snapshot in my session roots that began before the tree's ctime could have made it
#     (its command named a target with the tree's last path component, or held an add
#     with no literal target), and (vi) no ledger line of another owner
#     already covers the path (the sibling's post hook ran first). The ambiguity is
#     symmetric — the real creator's post hook sees the same overlap — so a tree failing
#     (v) gets a CONTESTED line "!\t-\t<path>": it grants nobody, and by (vi) it stops
#     whichever post hook runs second. The tree stays unowned; the owner's sweep
#     (scripts/devops/sweep-orphan-worktrees.sh) removes it. Left open: a tree
#     made by a process no Bash hook saw (a script, a background job of a sibling), which
#     leaves neither a snapshot nor a line behind.
#   - Git resolves a remove target its own way. is_owned checks the realpath too (a link
#     to a sibling's tree), the analyzer checks every tree a relative path suffix-matches
#     (case-folded, as git under core.ignorecase) and refuses a remove in the same command
#     as `ln`/`mv`/`cp`/`rsync`/`install`/`ditto`. Not closed: a link made in the same
#     command by an interpreter or a script, which the analyzer cannot read.
#   - A new tree must link back to the adding repo (_links_back), so a repo of my own whose
#     metadata lists a sibling's tree records nothing. Not closed: rewriting the sibling's
#     own .git file first. An agent that can do that can also `rm -rf` the tree, which no
#     ledger guards; the ledger stops a wrong `git worktree remove`, not a hostile shell.
#   - Windows: the scratch root is recognised in both spellings (backlog 422, ROOT_RE), and
#     git's C:/x output becomes /c/x, the same string as the harness's native cwd. Paths are
#     COMPARED in that form and converted with native_path before python or git.exe opens
#     them: to both, /c/x is C:\c\x. Not closed: the two spellings of ONE directory are
#     different strings, so a tree recorded as /c/Users/.../claude/... is not owned when typed
#     as /tmp/claude/... (fail-safe: that remove stays refused; type the path as git prints it).
import glob, json, os, posixpath, re, subprocess, sys, time

LEDGER_NAME = ".cross-agent-worktree-owners"
CONTESTED = "!"  # owner field of a line that grants nobody (never a SAFE_ID agent_id)
PENDING_DIR = ".cross-agent-pending"
LEDGER_UNSAFE = re.compile(r"[\x00-\x08\x0a-\x1f\x7f\u0085\u2028\u2029]")  # every control char but tab
SAFE_ID = re.compile(r"^[A-Za-z0-9_.:-]{1,200}$")
NONLITERAL = re.compile(r"[$`*?\[]")
PENDING_MAX_AGE = 3600  # seconds; an older snapshot is stale (its command was refused or died)

# MEASURED 2026-12-15 on the owner's machine: a session directory is
# /tmp/claude-<uid>/<cwd-slug>/<session_id>/ (336 of them under /tmp/claude-501, each
# holding only `tasks` and `started`; the session_id component equals the payload
# session_id, checked against CLAUDE_CODE_SESSION_ID). Backlog 423 measured the older
# layout where checkouts lived in <session>/scratchpad/. Either way the scratch ROOT is
# the session directory, and `<root>/scratchpad` is a shared directory, never one tree.
#
# Native Windows (backlog 422) names the directory `claude`, not `claude-<uid>`, under
# os.tmpdir() (getClaudeTempDirName in the Claude Code source): the harness reports
# C:\Users\<u>\AppData\Local\Temp\claude\<slug>\<session>\ (to_posix: /c/Users/...), Git Bash
# spells the same directory /tmp/claude/<slug>/<session>/. Both forms are anchored: a loose
# `.../claude/...` would widen where a ledger line is honoured.
ROOT_RE = re.compile(
    r"^(?P<root>(?:/tmp/claude-[^/]+|/tmp/claude|/[a-z]/(?:[^/]+/)*?(?i:AppData/Local/Temp)/claude)"
    r"/[^/]+/(?P<sess>[^/]+))(?:/|$)")


def to_posix(p):
    """Windows spells one path as C:/x and /c/x, so compare one form. Paths here
    are compared as strings: posixpath, because os.path on Windows yields backslashes."""
    p = p.replace(chr(92), "/")
    p = re.sub(r"^([A-Za-z]):(?=/|$)", lambda m: "/" + m.group(1).lower(), p)
    # Drive-relative C:../x is relative to the cwd, so judge it as ../x.
    return re.sub(r"^[A-Za-z]:", "", p)


def tmp_norm(p):
    """/tmp is a symlink to /private/tmp on macOS, so the harness reports a cwd
    under one spelling while an agent types the other. Normalised textually, not
    by realpath: the target of a `git worktree remove` may already be gone, and a
    filesystem lookup would then answer a different question than the one asked."""
    return re.sub(r"^/private(/tmp/)", r"\1", p)


def native_path(p):
    """The path as the filesystem of THIS python knows it. Native Windows python cannot
    see a Git Bash spelling (`/tmp/x` lives under the Git install), so it is converted
    with cygpath. None when the conversion fails: the caller then records nothing."""
    if os.name != "nt" or not p.startswith("/"):
        return p
    try:
        out = subprocess.run(["cygpath", "-w", p], capture_output=True, text=True,
                             encoding="utf-8", timeout=5)
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
    native = (out.stdout or "").strip()
    return native if out.returncode == 0 and native else None


def cmd_name(word):
    """Git Bash on Windows runs git.exe as git."""
    return re.sub(r"\.(exe|cmd|bat)$", "", os.path.basename(word), flags=re.I)


def resolve(tok, base):
    t = to_posix(os.path.expanduser(tok))
    if not t.startswith("/"):
        t = posixpath.join(base, t)
    return posixpath.normpath(t).rstrip("/") or "/"


def root_of(path):
    m = ROOT_RE.match(tmp_norm(path))
    return (m.group("root"), m.group("sess")) if m else None


class Ctx:
    """Who is asking: cwd, agent_id ("" on the main thread) and session_id, all from the payload."""

    def __init__(self, cwd, agent_id, session_id):
        self.cwd = tmp_norm(to_posix(cwd or ""))
        self.agent_id = (agent_id or "").strip()
        sid = (session_id or "").strip()
        self.session_id = sid if SAFE_ID.match(sid) else ""
        r = root_of(self.cwd)
        # own_scratch means only "inside the shared scratchpad", never "mine".
        self.own_scratch = r[0] if r else ""
        self.override = os.environ.get("CROSS_AGENT_WORKTREE_OWNERS", "")

    def scratch_root(self, path):
        """The scratch root that bounds a record for `path`: my cwd's scratch root, or the
        root of MY session (its session component equals my payload session_id). The main
        thread's cwd is its worktree, so without the second form its own session's
        checkouts were "not your worktree" (228, 322). Grants nothing by itself: a remove
        below it still needs a ledger line."""
        p = tmp_norm(path)
        own = self.own_scratch
        if own and (p == own or p.startswith(own + "/")):
            return own
        r = root_of(p)
        if r and self.session_id and r[1] == self.session_id:
            return r[0]
        return ""

    def ledger_for(self, root):
        native = native_path(root) if root and not self.override else None
        return self.override or (os.path.join(native, LEDGER_NAME) if native else "")

    def pending_roots(self):
        """Where snapshots live: my cwd's scratch root, then my session's directory. Native
        paths: they are opened, never compared with a ledger line."""
        own = native_path(self.own_scratch) if self.own_scratch else None
        roots = [own] if own else []
        tmp = glob.escape(native_path("/tmp") or "/tmp")
        if self.session_id:
            for pat in (tmp + "/claude-*/*/", "/private/tmp/claude-*/*/", tmp + "/claude/*/"):
                for d in sorted(glob.glob(pat + self.session_id)):
                    d = native_path(tmp_norm(to_posix(d)))
                    if d and os.path.isdir(d) and d not in roots:
                        roots.append(d)
        return roots

    def is_owned(self, path):
        """Owned as written AND as git will resolve it: git removes the tree the REALPATH
        names, so my recorded co-B replaced by a link to a sibling's co-A (or a link below
        my tree) must not hand co-A over. A path that does not exist resolves to itself."""
        if not self._owned_as_written(path):
            return False
        # Windows too (422 made its scratch roots recordable): realpath resolves a junction
        # there, and a path python cannot name natively is not owned (fail-safe).
        path = tmp_norm(path)
        root = self.scratch_root(path)
        base = native_path(root)
        if base is None:
            return False
        # Compared with the native spelling: /tmp/x and /c/Users/.../Temp/x are one Windows
        # directory. Only the root goes through cygpath; below it cygpath can resolve a link,
        # and then the link would be compared with its own target.
        native = base + path[len(root):]
        real = tmp_norm(to_posix(os.path.realpath(native)))
        return real == tmp_norm(to_posix(native)) or self._owned_as_written(real)

    def _owned_as_written(self, path):
        """True when a ledger line grants THIS caller removal of `path`:
          (a) I have an agent_id and the line names the same agent_id, or
          (b) I am the main thread (no agent_id) and the line names my session_id —
              the dispatching thread may remove its own and its native subagents' trees.
        A subagent gains nothing from a session match; a different session never matches;
        a 2-field line never grants anything to the main thread. The trailing slash is
        load-bearing: a record of .../co must not cover .../co-sibling."""
        path = tmp_norm(path)
        root = self.scratch_root(path)
        ledger = self.ledger_for(root)
        if not (root and ledger):
            return False
        try:
            # errors="replace": a line an older version wrote in cp1251 then matches nothing
            # instead of crashing every Bash call. Split on "\n" only.
            with open(ledger, encoding="utf-8", errors="replace") as fh:
                lines = fh.read().split("\n")
        except OSError:
            return False
        for line in lines:
            if LEDGER_UNSAFE.search(line):
                continue
            fields = line.split("\t")
            if len(fields) == 3:
                who, sess, owned = fields
            elif len(fields) == 2:
                (who, owned), sess = fields, ""
            else:
                continue
            owned = tmp_norm(owned)
            if not owned.startswith(root + "/"):
                continue  # a root line would make every sibling "mine"
            if owned == root + "/scratchpad":
                continue  # 423: the shared scratchpad directory, never one tree
            if self.cwd == owned or self.cwd.startswith(owned + "/"):
                continue  # 423: a line naming my cwd or an ancestor of it is a directory I work in, not a tree
            if not (path == owned or path.startswith(owned + "/")):
                continue
            if who == CONTESTED or (sess and self.session_id and sess != self.session_id):
                continue
            if self.agent_id:
                if who == self.agent_id and who != "-":
                    return True
            elif len(fields) == 3 and self.session_id and sess == self.session_id:
                return True
        return False


def add_segments(segments, cwd):
    """[(git dir, literal absolute targets)] for every `git worktree add` segment, in
    order. The git dir is `-C <literal>`, else the last literal `cd` before it, else cwd.
    An add with no absolute literal target (variable, relative) has an empty list."""
    out, base = [], cwd
    for g in segments:
        name = cmd_name(g.name or "")
        if name == "cd" and g.depth == 0:
            ops = [a for a in g.argv if not a.startswith("-")]
            base = resolve(ops[0], base) if ops and not NONLITERAL.search(ops[0]) else cwd
            continue
        if name != "git" or "worktree" not in g.argv:
            continue
        args, gdir, i = list(g.argv), base, 0
        while i < len(args) and args[i].startswith("-"):
            if args[i] == "-C" and i + 1 < len(args) and not NONLITERAL.search(args[i + 1]):
                gdir = resolve(args[i + 1], gdir)
            i += 2 if args[i] in ("-C", "-c", "--git-dir", "--work-tree", "--namespace") else 1
        if i >= len(args) or args[i] != "worktree":
            continue
        rest = args[i + 1:]
        sub = next((a for a in rest if not a.startswith("-")), "")
        if sub != "add":
            continue
        lits = []
        for a in rest[rest.index("add") + 1:]:
            if a.startswith("-") or NONLITERAL.search(a):
                continue
            t = to_posix(os.path.expanduser(a))
            if t.startswith("/"):
                lits.append(tmp_norm(posixpath.normpath(t).rstrip("/")))
        out.append((gdir, lits))
    return out


def list_worktrees(gdir):
    """The set of worktree paths git knows, normalised; None when git could not answer."""
    native = native_path(gdir)
    if native is None:
        return None
    try:
        r = subprocess.run(
            ["git", "-C", native, "worktree", "list", "--porcelain"],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=10,
            # An inherited GIT_DIR would name another repository (#1297 SR-M-1).
            env={k: v for k, v in os.environ.items() if not k.startswith("GIT_")},
        )
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
    if r.returncode != 0:
        return None
    return {tmp_norm(posixpath.normpath(to_posix(l[len("worktree "):])).rstrip("/"))
            for l in r.stdout.split("\n") if l.startswith("worktree ")}


def _is_reparse(entry):
    """A Windows junction or directory symlink: a reparse point (FILE_ATTRIBUTE_REPARSE_POINT)."""
    try:
        return entry.is_symlink() or bool(entry.stat(follow_symlinks=False).st_file_attributes & 0x400)
    except (OSError, AttributeError):
        return False


def foreign_links(tree, is_link=_is_reparse, cap=200000):
    """Directory links inside `tree` that resolve OUTSIDE it (backlog 400: `git worktree remove
    --force` on Windows deleted through junctions into another checkout). Links are not
    followed. [] = none found; None = could not tell (unreadable root, or more than `cap`
    entries walked). The caller runs it on Windows only; tests pass a POSIX is_link."""
    try:
        root = os.path.realpath(tree)
        stack, seen = [tree], 0
        found = []
        while stack:
            with os.scandir(stack.pop()) as it:
                for e in it:
                    seen += 1
                    if seen > cap:
                        return None
                    if is_link(e):
                        real = os.path.realpath(e.path)
                        if os.path.isdir(real) and real != root and not real.startswith(root + os.sep):
                            found.append(e.path)
                    elif e.is_dir(follow_symlinks=False):
                        stack.append(e.path)
        return found
    except OSError:
        return None


def write_pending(ctx, tool_use_id, adds):
    """Pre hook: snapshot the worktree list before the command runs. Every failure is
    swallowed (a bookkeeping error must not refuse the command it only observes), and a
    failed listing writes nothing — an empty snapshot would make every tree look new."""
    try:
        if not adds or not SAFE_ID.match(tool_use_id or ""):
            return
        roots = ctx.pending_roots()
        if not roots:
            return
        dirs = {}
        for gdir, _ in adds:
            if gdir not in dirs:
                snap = list_worktrees(gdir)
                if snap is None:
                    return
                dirs[gdir] = sorted(snap)
        pdir = os.path.join(roots[0], PENDING_DIR)
        os.makedirs(pdir, exist_ok=True)
        now = time.time()
        for old in os.listdir(pdir):  # snapshots whose command was refused or never reported
            try:
                if now - os.stat(os.path.join(pdir, old)).st_mtime > 86400:
                    os.remove(os.path.join(pdir, old))
            except OSError:
                pass
        tmp = os.path.join(pdir, tool_use_id + ".tmp")
        with open(tmp, "w", encoding="utf-8") as fh:
            # named / unnamed let a sibling's check (v) ask whether THIS command could have
            # made its tree, instead of contesting every tree while this snapshot is open.
            json.dump({"ts": now, "dirs": dirs,
                       "named": sorted({p for _, lits in adds for p in lits}),
                       "unnamed": sum(1 for _, lits in adds if not lits)}, fh)
        os.replace(tmp, os.path.join(pdir, tool_use_id))
    except (OSError, ValueError, TypeError):
        pass


def _load_cmdscan():
    import importlib.util
    lib = os.environ.get("CMDSCAN_LIB") or os.path.dirname(os.path.abspath(__file__))
    spec = importlib.util.spec_from_file_location("cmdscan", os.path.join(lib, "cmdscan.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _overlapping_window(ctx, ctime, path):
    """(v) True when another worktree command of this session could have created `path`
    with this ctime: an open snapshot (fresh, begun at or before ctime) other than mine
    (the caller already removed it) whose command named a target with the same last path
    component (case-folded: a link in the prefix or APFS case keeps the name), or held an
    add with no literal target. A snapshot that names other paths only cannot have made
    this tree, so it does not contest it: an orphaned snapshot (its post hook never ran)
    used to make every add of the session CONTESTED for an hour (CR-M-1 of #1658).
    An unreadable snapshot, or one without these fields, counts — fail-safe."""
    now = time.time()
    base = posixpath.basename(path).casefold()
    for root in ctx.pending_roots():
        pdir = os.path.join(root, PENDING_DIR)
        try:
            names = os.listdir(pdir)
        except OSError:
            continue
        for name in names:
            try:
                with open(os.path.join(pdir, name), encoding="utf-8") as fh:
                    snap = json.load(fh)
                ts, named, unnamed = snap.get("ts"), snap.get("named"), snap.get("unnamed")
            except (OSError, ValueError, AttributeError):
                return True
            if not isinstance(ts, (int, float)):
                return True
            if not (0 <= now - ts <= PENDING_MAX_AGE and int(ts) <= ctime):
                continue
            if not isinstance(named, list) or not isinstance(unnamed, int) or unnamed != 0:
                return True
            if any(not isinstance(n, str) or posixpath.basename(n).casefold() == base
                   for n in named):
                return True
    return False


def _links_back(gdir, path):
    """The new tree belongs to gdir's repository both ways: <path>/.git names a directory in
    <common-dir>/worktrees, and that directory's `gitdir` file names <path>/.git. A repo of
    my own whose metadata lists a sibling's tree fails the first half (the sibling's .git
    points at its own repo). Rewriting a sibling's .git file is a stated gap (header)."""
    gdir, path = native_path(gdir), native_path(path)
    if gdir is None or path is None:
        return False
    try:
        r = subprocess.run(
            ["git", "-C", gdir, "rev-parse", "--path-format=absolute", "--git-common-dir"],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=10,
            env={k: v for k, v in os.environ.items() if not k.startswith("GIT_")},
        )
        if r.returncode != 0 or not r.stdout.strip():
            return False
        common = os.path.realpath(r.stdout.strip())
        dotgit = os.path.join(path, ".git")
        with open(dotgit, encoding="utf-8", errors="replace") as fh:
            m = re.match(r"gitdir: (.+)", fh.read().strip())
        if not m:
            return False
        meta = os.path.realpath(os.path.join(path, m.group(1)))
        if os.path.dirname(meta) != os.path.join(common, "worktrees"):
            return False
        with open(os.path.join(meta, "gitdir"), encoding="utf-8", errors="replace") as fh:
            back = fh.read().strip()
        return os.path.realpath(os.path.join(meta, back)) == os.path.realpath(dotgit)
    except (OSError, ValueError, subprocess.SubprocessError):
        return False


def _claimed_by_other(ledger, path, who, sess, root):
    """(vi) True when a line of another owner names this path, a parent or a child of it.
    A line for the root or <root>/scratchpad grants nobody (is_owned), so it claims nothing
    either: otherwise one such line would stop every later recording in the session."""
    try:
        with open(ledger, encoding="utf-8", errors="replace") as fh:
            lines = fh.read().split("\n")
    except OSError:
        return False
    for line in lines:
        f = line.split("\t")
        if len(f) not in (2, 3):
            continue
        owned = tmp_norm(f[-1])
        if not owned or owned in (root, root + "/scratchpad"):
            continue
        related = path == owned or path.startswith(owned + "/") or owned.startswith(path + "/")
        if related and (f[0], f[1] if len(f) == 3 else "") != (who, sess):
            return True
    return False


def record_after(ctx, tool_use_id, command):
    """Post hook: record the trees this command created. Returns the recorded paths."""
    if not SAFE_ID.match(tool_use_id or ""):
        return []
    data = None
    for root in ctx.pending_roots():
        pf = os.path.join(root, PENDING_DIR, tool_use_id)
        if not os.path.isfile(pf):
            continue
        try:
            with open(pf, encoding="utf-8") as fh:
                data = json.load(fh)
        finally:
            os.remove(pf)
        break
    if not isinstance(data, dict):
        return []
    ts, dirs = data.get("ts"), data.get("dirs")
    if not isinstance(ts, (int, float)) or not isinstance(dirs, dict):
        return []
    if not 0 <= time.time() - ts <= PENDING_MAX_AGE:
        return []
    # The cap comes from THIS payload's command, never from the snapshot file.
    adds = add_segments(_load_cmdscan().scan(command).segments, ctx.cwd)
    if not adds:
        return []
    named = {p for _, lits in adds for p in lits}
    n_unnamed = sum(1 for _, lits in adds if not lits)
    new = set()
    for gdir, before in dirs.items():
        after = list_worktrees(gdir)
        if after is not None and isinstance(before, list):
            new |= {p for p in after - set(before) if _links_back(gdir, p)}
    cands, contested = [], []
    for p in sorted(new):
        root = ctx.scratch_root(p)
        if not root or not p.startswith(root + "/") or p == root + "/scratchpad":
            continue
        if LEDGER_UNSAFE.search(p) or "\t" in p:
            continue
        nat = native_path(p + "/.git")
        if nat is None:
            continue
        try:
            ctime = int(os.stat(nat).st_ctime)
        except OSError:
            continue
        if ctime < int(ts):
            continue
        (contested if _overlapping_window(ctx, ctime, p) else cands).append(p)
    lit = [p for p in cands if p in named]
    other = [p for p in cands if p not in named]
    if len(other) > n_unnamed:
        other = []  # more new trees than unnamed adds: a sibling's is among them
    recorded = []
    who = ctx.agent_id or "-"
    if "\t" in who or LEDGER_UNSAFE.search(who) or (who == "-" and not ctx.session_id):
        return []  # a main-thread line without a session grants nothing; do not write it
    lines = [(CONTESTED, "-", p) for p in contested if p in named or n_unnamed]
    for p in lit + other:
        root = ctx.scratch_root(p)
        if not _claimed_by_other(ctx.ledger_for(root), p, who, ctx.session_id, root):
            lines.append((who, ctx.session_id, p))
    for line in lines:
        try:
            with open(ctx.ledger_for(ctx.scratch_root(line[2])), "a", encoding="utf-8",
                      newline="\n") as fh:
                fh.write("%s\t%s\t%s\n" % line)
            if line[0] != CONTESTED:
                recorded.append(line[2])
        except (OSError, ValueError):
            pass
    return recorded


def main_post():
    sys.stdin.reconfigure(encoding="utf-8", errors="replace")
    try:
        d = json.load(sys.stdin)
        ti = d.get("tool_input") or {}
        command = ti.get("command") or ""
        if "worktree" not in command:
            return
        ctx = Ctx(d.get("cwd") or "", d.get("agent_id") or "", d.get("session_id") or "")
        record_after(ctx, d.get("tool_use_id") or "", command)
    except Exception:  # noqa: BLE001 — observation only: never fail the tool
        pass


if __name__ == "__main__" and sys.argv[1:] == ["post"]:
    main_post()
