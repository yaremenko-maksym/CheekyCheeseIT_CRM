#!/usr/bin/env python3
"""
Build-arg secrets allow-list guard (backlog 120, 2026-12-15).

What this guards. A docker build-arg is baked into an image layer, and this repo's GHCR
images are pulled anonymously (deploy.yml, the SR-M-3 invariant above the `build:` job).
A real secret routed through `build-args:` is public the moment the image is pushed. Some
values stored in GitHub Secrets are public by design (a Turnstile site key, a search-engine
verification id) and are legitimately build-args.

Why an allow-list and not a classifier. Whether a value is confidential lives in what the
value IS, not in its syntax, so a value classifier either misses real leaks or cries wolf.
The accepted form: the list of known `${{ secrets.NAME }}` substitutions inside
`build-args:` blocks, each with a reason, that goes red exactly when a NEW one appears.

What it checks, over `.github/workflows/*.yml|*.yaml` and `.github/actions/**/action.yml`:
  * every `${{ secrets.NAME }}` inside a `build-args:` value (block scalar `|`, `>`, with
    chomping indicators, or a same-line value) must be listed in the allow-list;
  * every `${{ env.NAME }}` inside a build-args value is resolved to its `env:` definition
    in the same file, nearest scope first as in GitHub Actions (step, then job, then
    workflow), transitively (`A: ${{ env.B }}`); a definition that reaches
    `${{ secrets.NAME }}` is a secret build-arg and must be listed (SR-M-1 / CR-M-1);
  * an `env.NAME` in a build-args value with no enclosing definition fails closed (exit 2):
    a value the guard cannot see may be a secret;
  * every non-comment `run:` line with `--build-arg` (a `docker build` / `buildx build` /
    `compose build`, or a variable that collects build-args) has each `--build-arg` value
    checked the same way, including a shell `$NAME` /
    `${NAME}` and a bare `--build-arg NAME` (docker reads it from the environment) that
    resolve to a step / job / workflow `env:` entry (an unresolved shell name is not
    flagged: it may be set by the script itself; an env ref inside the entry it resolves to
    must resolve);
  * anything in a build-args value that mentions `secrets` (or `env[...]`) but is not a
    parseable `${{ secrets.NAME }}` / `${{ env.NAME }}` (e.g. `secrets['X']`) fails;
  * every allow-list entry must still be used somewhere (a stale entry keeps the list
    dishonest), and must carry a reason of at least 10 characters.

Allow-list format (scripts/devops/build-arg-secrets.allowlist), one entry per line:
    NAME  # reason (>= 10 chars): why this value is public / safe in an image layer
Blank lines and lines starting with `#` are ignored.

Known limits (not followed; review them by hand):
  * `${{ steps.<id>.outputs.<x> }}` and `${{ needs.<job>.outputs.<x> }}` in a build-arg (an
    output can carry a secret; today only `steps.meta` outputs are used);
  * values written at runtime to `$GITHUB_ENV` / `$GITHUB_OUTPUT`, and `${{ inputs.X }}` of
    a reusable workflow or composite action;
  * a `docker build` hidden in a script file the workflow calls (only inline `run:` text is
    scanned), and YAML anchors / flow mappings (`env: {A: b}`; an env ref into one stays
    unresolved and fails closed).

Exit codes: 0 clean, 1 violation, 2 could not look (no workflow files, zero `build-args:`
blocks in deploy.yml, missing or unreadable allow-list or workflow file, an unresolved
`env.NAME` in a build-arg, crash).

Run: python3 scripts/devops/check-build-arg-secrets.py [--root <dir>] [--allowlist <file>]
Tests: scripts/devops/tests/test-check-build-arg-secrets.sh
"""

import argparse
import os
import re
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
ALLOWLIST_REL = os.path.join("scripts", "devops", "build-arg-secrets.allowlist")
DEPLOY_REL = ".github/workflows/deploy.yml"
MIN_REASON = 10

KEY_RE = re.compile(r"^(?P<indent>[ ]*)(?:-[ ]+)?build-args:(?P<rest>.*)$")
BLOCK_IND_RE = re.compile(r"^\s*[|>][-+0-9]*\s*(?:#.*)?$")
# GitHub expression contexts are case-insensitive: `SECRETS.X` / `ENV.X` / `Env.X` all resolve
SECRET_RE = re.compile(r"\$\{\{\s*secrets\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}", re.IGNORECASE)
MENTION_RE = re.compile(r"secrets", re.IGNORECASE)
ENTRY_RE = re.compile(r"^(?P<name>[A-Za-z_][A-Za-z0-9_]*)\s*(?:#\s*(?P<reason>.*))?$")
# A YAML mapping-key line: indent, optional `- ` (a sequence item), key, `:`.
NODE_RE = re.compile(r"^(?P<ind>[ ]*)(?P<dash>-[ ]+)?(?P<key>[A-Za-z0-9_][^:#\s]*|'[^']*'|\"[^\"]*\")"
                     r"[ ]*:(?:[ ]+(?P<rest>.*))?$")
EXPR_RE = re.compile(r"\$\{\{(.*?)\}\}")
ENV_REF_RE = re.compile(r"\benv\.([A-Za-z_][A-Za-z0-9_]*)", re.IGNORECASE)
ENV_ODD_RE = re.compile(r"\benv\s*\[", re.IGNORECASE)
BUILD_ARG_RE = re.compile(r"--build-arg(?:=|\s+)(?P<val>.*?)(?=\s+--?[A-Za-z]|\s*$)")
SHELL_VAR_RE = re.compile(r"\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?")
MAX_DEPTH = 8
NOWHERE = object()  # scope of a workflow-level env value: no outer env to read


class CannotLook(Exception):
    pass


def workflow_files(root):
    out = []
    wf = os.path.join(root, ".github", "workflows")
    if os.path.isdir(wf):
        out += [os.path.join(wf, n) for n in os.listdir(wf) if n.endswith((".yml", ".yaml"))]
    act = os.path.join(root, ".github", "actions")
    for dirpath, _dirs, files in os.walk(act):
        out += [os.path.join(dirpath, n) for n in files if n in ("action.yml", "action.yaml")]
    return sorted(out)


class Node(object):
    """One mapping key (or a virtual sequence item when key is None)."""

    def __init__(self, col, key, lineno, parent, rest=""):
        self.col, self.key, self.lineno, self.parent = col, key, lineno, parent
        self.rest, self.block = rest, []  # block = [(lineno, text)] of a `|` / `>` scalar


def parse_tree(lines):
    """Indentation tree of mapping keys. Block-scalar bodies (`run: |` scripts) are attached
    to their key and never parsed as keys. Not a YAML parser: flow mappings, anchors and
    multi-line plain scalars are not followed (an env ref into them stays unresolved, which
    fails closed)."""
    nodes, stack, i = [], [], 0
    while i < len(lines):
        ln = lines[i]
        s = ln.strip()
        m = NODE_RE.match(ln) if s and not s.startswith("#") else None
        if not m:
            i += 1
            continue
        col = len(m.group("ind"))
        if m.group("dash"):
            while stack and stack[-1].col >= col:
                stack.pop()
            item = Node(col, None, i + 1, stack[-1] if stack else None)
            nodes.append(item)
            stack.append(item)
            col += len(m.group("dash"))
        while stack and stack[-1].col >= col:
            stack.pop()
        node = Node(col, m.group("key").strip("'\""), i + 1, stack[-1] if stack else None,
                    (m.group("rest") or "").strip())
        nodes.append(node)
        stack.append(node)
        i += 1
        if BLOCK_IND_RE.match(node.rest):
            node.rest = ""
            while i < len(lines) and (not lines[i].strip()
                                      or len(lines[i]) - len(lines[i].lstrip(" ")) > col):
                node.block.append((i + 1, lines[i]))
                i += 1
    return nodes


def value_text(node):
    return " ".join([node.rest] + [t.strip() for _l, t in node.block]).strip()


def env_maps(nodes):
    """{owner node: {NAME: defining Node}} for every `env:` mapping (workflow, job, step)."""
    maps = {}
    for n in nodes:
        if n.parent is not None and n.parent.key == "env":
            maps.setdefault(n.parent.parent, {})[n.key] = n
    return maps


def lookup(maps, name, start):
    """Nearest `env:` definition of name, walking start, its parent, ... the workflow root
    (GitHub Actions: step env over job env over workflow env)."""
    if start is NOWHERE:
        return None
    a = start
    while True:
        d = maps.get(a, {}).get(name)
        if d is not None:
            return d
        if a is None:
            return None
        a = a.parent


def secrets_in(text, maps, scope, unresolved, depth=0, fail_closed=True):
    """([(secret name, via note)], unparseable mentions) reachable from text: literal
    `${{ secrets.X }}` plus every `${{ env.Y }}` followed through env: definitions,
    transitively. An env name with no definition goes to `unresolved` when fail_closed."""
    names = [(x, "") for x in SECRET_RE.findall(text)]
    odd = [text.strip()] if MENTION_RE.search(SECRET_RE.sub("", text)) else []
    for expr in EXPR_RE.findall(text):
        if ENV_ODD_RE.search(expr):
            odd.append(text.strip())
        for ref in ENV_REF_RE.findall(expr):
            d = lookup(maps, ref, scope)
            if d is None:
                if fail_closed:
                    unresolved.append(ref)
                continue
            if depth >= MAX_DEPTH:
                unresolved.append(ref + " (indirection deeper than %d)" % MAX_DEPTH)
                continue
            # an env value is evaluated where it is defined; it can only see outer scopes
            owner = d.parent.parent
            # only the first hop of a shell name may be lenient; a definition's own env refs
            # must resolve
            n2, o2 = secrets_in(value_text(d), maps, NOWHERE if owner is None else owner.parent,
                                unresolved, depth + 1, True)
            names += [(x, "via env.%s (line %d)%s" % (ref, d.lineno, " " + v if v else ""))
                      for x, v in n2]
            odd += o2
    return names, odd


def logical_lines(block):
    """Join `\\` continuations of a run: script into (first lineno, text)."""
    out, buf, first = [], "", None
    for lineno, t in block:
        if first is None:
            first = lineno
        if t.rstrip().endswith("\\"):
            buf += t.rstrip()[:-1] + " "
            continue
        out.append((first, buf + t))
        buf, first = "", None
    if buf:
        out.append((first, buf))
    return out


def scan_file(path):
    """Return (findings, build-args block count, run: lines with --build-arg). A finding is
    (lineno, kind, payload): kind `use` (payload = secret name, maybe with a `via` note),
    `odd` (unparseable secrets/env mention), `unresolved` (env name with no definition)."""
    try:
        lines = open(path, encoding="utf-8").read().splitlines()
    except OSError as e:
        raise CannotLook("cannot read %s: %s" % (path, e))
    nodes = parse_tree(lines)
    maps = env_maps(nodes)
    found, blocks, cmds = [], 0, 0

    def check(lineno, text, scope, fail_closed=True):
        unresolved = []
        names, odd = secrets_in(text, maps, scope, unresolved, fail_closed=fail_closed)
        found.extend((lineno, "use", n) for n in names)
        found.extend((lineno, "odd", o) for o in odd)
        found.extend((lineno, "unresolved", u) for u in unresolved)

    for n in nodes:
        if n.key == "build-args" and KEY_RE.match(lines[n.lineno - 1]):
            blocks += 1
            vals = [(n.lineno, n.rest)] if n.rest else n.block
            for lineno, text in vals:
                check(lineno, text, n.parent)
        elif n.key == "run":
            body = [(n.lineno, n.rest)] if n.rest else n.block
            for lineno, text in logical_lines(body):
                # any `--build-arg`, not only on a `docker build` line: `ARGS="--build-arg
                # ..."`, `docker compose build --build-arg ...`
                if text.lstrip().startswith("#") or "--build-arg" not in text:
                    continue
                cmds += 1
                for m in BUILD_ARG_RE.finditer(text):
                    val = m.group("val").strip("'\"")
                    check(lineno, val, n.parent)
                    # shell `$FOO` / `${FOO}`, or a bare `--build-arg FOO` that docker reads
                    # from the environment: follow it into env: when it is defined there
                    shell = SHELL_VAR_RE.findall(EXPR_RE.sub("", val))
                    if "=" not in val and val.split():
                        shell.append(val.split()[0])
                    for v in shell:
                        check(lineno, "${{ env.%s }}" % v, n.parent, fail_closed=False)
    return found, blocks, cmds


def load_allowlist(path):
    try:
        lines = open(path, encoding="utf-8").read().splitlines()
    except OSError as e:
        raise CannotLook("cannot read allow-list %s: %s" % (path, e))
    entries, problems = {}, []
    for n, raw in enumerate(lines, 1):
        s = raw.strip()
        if not s or s.startswith("#"):
            continue
        m = ENTRY_RE.match(s)
        if not m:
            problems.append("%s:%d: malformed entry %r (want `NAME  # reason`)" % (path, n, s))
            continue
        reason = (m.group("reason") or "").strip()
        if len(reason) < MIN_REASON:
            problems.append("%s:%d: %s has no reason of >= %d chars; say why this value is "
                            "public / safe in an image layer" % (path, n, m.group("name"), MIN_REASON))
        entries[m.group("name")] = n
    return entries, problems


def run(args):
    root = os.path.abspath(args.root)
    allowlist = args.allowlist or os.path.join(root, ALLOWLIST_REL)
    files = workflow_files(root)
    if not files:
        raise CannotLook("no workflow files under %s/.github" % root)

    uses, unparsed, unresolved, deploy_blocks, total_blocks, total_cmds = [], [], [], None, 0, 0
    for f in files:
        rel = os.path.relpath(f, root)
        found, blocks, cmds = scan_file(f)
        total_blocks += blocks
        total_cmds += cmds
        if rel == DEPLOY_REL:
            deploy_blocks = blocks
        for lineno, kind, payload in found:
            if kind == "use":
                uses.append((rel, lineno, payload[0], payload[1]))
            elif kind == "odd":
                unparsed.append((rel, lineno, payload))
            else:
                unresolved.append((rel, lineno, payload))
    if not deploy_blocks:
        raise CannotLook("found zero `build-args:` blocks in %s; the scan stopped seeing the "
                         "thing it guards (file moved or reshaped), update this guard" % DEPLOY_REL)

    entries, problems = load_allowlist(allowlist)
    used = set(n for _f, _l, n, _v in uses)
    print("== Build-arg secrets allow-list ==")
    print("  workflow files scanned: %d, build-args blocks: %d, run: lines with --build-arg: %d, "
          "secret substitutions: %d, allow-list entries: %d"
          % (len(files), total_blocks, total_cmds, len(uses), len(entries)))
    for rel, lineno, name, via in uses:
        print("  %s:%d  %s  %s%s" % (rel, lineno, name, "listed" if name in entries else "NEW",
                                     "  (" + via + ")" if via else ""))

    for rel, lineno, name, via in uses:
        if name not in entries:
            problems.append(
                "%s:%d: build-arg substitutes secrets.%s%s, which is not in the allow-list.\n"
                "    A build-arg is baked into a publicly pullable image layer. Either add %s to "
                "%s deliberately, with a reason why the value is public, or pass it as a runtime "
                "env (write-env over SSH) / BuildKit secret instead."
                % (rel, lineno, name, " " + via if via else "", name, ALLOWLIST_REL))
    for rel, lineno, text in unparsed:
        problems.append("%s:%d: build-args line mentions `secrets` or `env` in a form this guard "
                        "cannot parse: %r. Use `${{ secrets.NAME }}` / `${{ env.NAME }}` so it "
                        "can be checked." % (rel, lineno, text))
    for name, n in sorted(entries.items(), key=lambda kv: kv[1]):
        if name not in used:
            problems.append("%s:%d: stale entry %s: no build-args block uses it any more; remove it."
                            % (ALLOWLIST_REL, n, name))

    if unresolved:
        # fail closed: an env value the guard cannot see may be a secret
        print("ERROR (could not look): %d build-arg env reference(s) with no `env:` definition "
              "in the same file (workflow, job or step level):" % len(unresolved))
        for rel, lineno, name in unresolved:
            print("  %s:%d: env.%s is not defined in any enclosing env: of %s; define it there "
                  "(literally) so this guard can check it" % (rel, lineno, name, rel))
        for p in problems:
            print("  also: " + p)
        return 2
    if problems:
        print("FAIL: %d problem(s):" % len(problems))
        for p in problems:
            print("  " + p)
        return 1
    print("OK: every build-arg secret is listed, every entry is in use")
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--root", default=DEFAULT_ROOT)
    ap.add_argument("--allowlist", default=None)
    args = ap.parse_args()
    try:
        return run(args)
    except CannotLook as e:
        print("ERROR (could not look): %s" % e)
        return 2
    except Exception as e:  # a crash is "did not look", never a violation
        print("ERROR (could not look): unexpected %s: %s" % (type(e).__name__, e))
        return 2


if __name__ == "__main__":
    sys.exit(main())
