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
  * anything in a build-args value that mentions `secrets` but is not a parseable
    `${{ secrets.NAME }}` (e.g. `secrets['X']`) fails closed;
  * every allow-list entry must still be used somewhere (a stale entry keeps the list
    dishonest), and must carry a reason of at least 10 characters.

Allow-list format (scripts/devops/build-arg-secrets.allowlist), one entry per line:
    NAME  # reason (>= 10 chars): why this value is public / safe in an image layer
Blank lines and lines starting with `#` are ignored.

Exit codes: 0 clean, 1 violation, 2 could not look (no workflow files, zero `build-args:`
blocks in deploy.yml, missing or unreadable allow-list or workflow file, crash).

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
SECRET_RE = re.compile(r"\$\{\{\s*secrets\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}")
MENTION_RE = re.compile(r"secrets", re.IGNORECASE)
ENTRY_RE = re.compile(r"^(?P<name>[A-Za-z_][A-Za-z0-9_]*)\s*(?:#\s*(?P<reason>.*))?$")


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


def scan_file(path):
    """Yield (lineno, text) of every build-args value line; return the block count."""
    try:
        lines = open(path, encoding="utf-8").read().splitlines()
    except OSError as e:
        raise CannotLook("cannot read %s: %s" % (path, e))
    values, blocks = [], 0
    i = 0
    while i < len(lines):
        m = KEY_RE.match(lines[i])
        if not m or lines[i].lstrip().startswith("#"):
            i += 1
            continue
        blocks += 1
        indent, rest = len(m.group("indent")), m.group("rest")
        if rest.strip() and not BLOCK_IND_RE.match(rest):
            values.append((i + 1, rest))  # same-line value
            i += 1
            continue
        j = i + 1
        while j < len(lines):
            ln = lines[j]
            if ln.strip() and len(ln) - len(ln.lstrip(" ")) <= indent:
                break
            values.append((j + 1, ln))
            j += 1
        i = j
    return values, blocks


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

    uses, unparsed, deploy_blocks, total_blocks = [], [], None, 0
    for f in files:
        rel = os.path.relpath(f, root)
        values, blocks = scan_file(f)
        total_blocks += blocks
        if rel == DEPLOY_REL:
            deploy_blocks = blocks
        for lineno, text in values:
            names = SECRET_RE.findall(text)
            for name in names:
                uses.append((rel, lineno, name))
            if MENTION_RE.search(SECRET_RE.sub("", text)):
                unparsed.append((rel, lineno, text.strip()))
    if not deploy_blocks:
        raise CannotLook("found zero `build-args:` blocks in %s; the scan stopped seeing the "
                         "thing it guards (file moved or reshaped), update this guard" % DEPLOY_REL)

    entries, problems = load_allowlist(allowlist)
    used = set(n for _f, _l, n in uses)
    print("== Build-arg secrets allow-list ==")
    print("  workflow files scanned: %d, build-args blocks: %d, secret substitutions: %d, "
          "allow-list entries: %d" % (len(files), total_blocks, len(uses), len(entries)))
    for rel, lineno, name in uses:
        print("  %s:%d  %s  %s" % (rel, lineno, name, "listed" if name in entries else "NEW"))

    for rel, lineno, name in uses:
        if name not in entries:
            problems.append(
                "%s:%d: build-arg substitutes secrets.%s, which is not in the allow-list.\n"
                "    A build-arg is baked into a publicly pullable image layer. Either add %s to "
                "%s deliberately, with a reason why the value is public, or pass it as a runtime "
                "env (write-env over SSH) / BuildKit secret instead."
                % (rel, lineno, name, name, ALLOWLIST_REL))
    for rel, lineno, text in unparsed:
        problems.append("%s:%d: build-args line mentions `secrets` in a form this guard cannot "
                        "parse: %r. Use `${{ secrets.NAME }}` so it can be checked." % (rel, lineno, text))
    for name, n in sorted(entries.items(), key=lambda kv: kv[1]):
        if name not in used:
            problems.append("%s:%d: stale entry %s: no build-args block uses it any more; remove it."
                            % (ALLOWLIST_REL, n, name))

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
