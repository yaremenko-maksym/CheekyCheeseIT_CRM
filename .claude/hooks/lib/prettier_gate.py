r"""prettier_gate.py — the two parses pre-bash-prettier-gate.sh needs.

A file, not `python3 -c` bodies: Windows caps a command line at 32767 characters
and scripts/devops/check-hook-inline-python-size.py refuses bodies it cannot
measure. Usage (CMDSCAN_LIB = the directory holding cmdscan.py):

    python3 -I -B prettier_gate.py targets "<command line>"
        One line per push: `DIR<TAB><abs path>` or `UNVERIFIABLE<TAB><why>`.
        Nothing printed = not a push.
    python3 -I -B prettier_gate.py lock-version < pnpm-lock.yaml
        The prettier version the lockfile resolves for the root importer, or nothing.
"""
import importlib.util
import os
import re
import sys

# The pre-#1506 detector, loosened to also see `"git push"`: a push the scan does
# not surface still gates the hook cwd, so the scan never narrows what was gated.
LOOSE = re.compile(r"(?<![\w.-])git\s+push(?![\w-])")
OPAQUE_WORDS = re.compile(r"(^|\s)(-C|--git-dir|--work-tree)(\s|=|$)")
NONLIT = re.compile(r"[$`*?\[{]|^~(?!/|$)")


def _cmdscan():
    spec = importlib.util.spec_from_file_location(
        "cmdscan", os.path.join(os.environ["CMDSCAN_LIB"], "cmdscan.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _push_target(argv, saw_cd):
    """(kind, value) for a `git <argv>` segment that pushes, else None."""
    dirs, opaque, j = [], None, 0
    while j < len(argv):
        a = argv[j]
        if a == "-C":
            if j + 1 < len(argv):
                dirs.append(argv[j + 1])
            j += 2
        elif a in ("-c", "--namespace", "--config-env", "--super-prefix"):
            j += 2
        elif a in ("--git-dir", "--work-tree"):
            opaque, j = a, j + 2
        elif a.startswith("--git-dir=") or a.startswith("--work-tree="):
            opaque, j = a.split("=", 1)[0], j + 1
        elif a.startswith("-"):
            j += 1
        else:
            break
    if j >= len(argv) or argv[j] != "push":
        return None
    if "-h" in argv[j + 1:] or "--help" in argv[j + 1:]:
        return None
    if opaque:
        return ("UNVERIFIABLE", "git " + opaque + " push: the gate cannot tell which work tree that pushes from")
    target, anchored = os.getcwd(), False
    for d in dirs:
        if NONLIT.search(d):
            return ("UNVERIFIABLE", "git -C " + d + " push: the -C value is not a literal path")
        d = os.path.expanduser(d)
        if os.path.isabs(d):
            anchored = True
        elif not anchored and saw_cd:
            return ("UNVERIFIABLE", "git -C " + d + " push next to a cd: the relative -C cannot be resolved before the command runs")
        target = os.path.normpath(os.path.join(target, d))
    return ("DIR", target)


def targets(cmd):
    scan = _cmdscan().scan(cmd)
    if scan.degraded and OPAQUE_WORDS.search(cmd):
        return [("UNVERIFIABLE", "the command could not be read with confidence, so the directory its push targets is unknown")]
    # Order-free on purpose: substitution bodies are scanned after their segment.
    saw_cd = any(s.name in ("cd", "pushd", "popd") for s in scan.segments)
    out = [t for t in (_push_target(list(s.argv), saw_cd) for s in scan.segments if s.name == "git") if t]
    if not out and LOOSE.search(cmd):
        out.append(("DIR", os.getcwd()))
    return out


def lock_version(text):
    """Lockfile v5/v6 `prettier: 3.9.10`, v9 `version: 3.9.10`; `specifiers` holds the range."""
    lines = text.splitlines()
    imp = root = False
    sect = None
    for i, l in enumerate(lines):
        if l == "importers:":
            imp = True
            continue
        if not imp:
            continue
        if l and not l.startswith(" "):
            break
        if re.match(r"^  \S", l):
            root = l.strip() in (".:", "'.':")
            sect = None
            continue
        if not root:
            continue
        m = re.match(r"^    (\S+):\s*$", l)
        if m:
            sect = m.group(1)
            continue
        m = re.match(r"^      '?prettier'?:\s*(.*)$", l)
        if m and sect in ("dependencies", "devDependencies"):
            v = m.group(1).strip()
            if not v:
                for l2 in lines[i + 1:i + 4]:
                    m2 = re.match(r"^        version:\s*(\S+)", l2)
                    if m2:
                        v = m2.group(1)
                        break
            m3 = re.match(r"^'?(\d+\.\d+\.\d+[^\s_('\"]*)", v)
            return m3.group(1) if m3 else ""
    return ""


if __name__ == "__main__":
    if sys.argv[1:2] == ["targets"] and len(sys.argv) == 3:
        for kind, val in targets(sys.argv[2]):
            print(kind + "\t" + val)
    elif sys.argv[1:] == ["lock-version"]:
        v = lock_version(sys.stdin.read())
        if v:
            print(v)
    else:
        sys.exit("usage: prettier_gate.py targets <command> | lock-version < pnpm-lock.yaml")
