#!/usr/bin/env python3
"""
GitHub Actions SHA-Pin Guard — backlog 145 / 206.

What this guards. A `uses: owner/repo@v4` step runs whatever commit the tag points at
today. Tags are mutable: a compromised or force-moved tag silently changes the code that
runs with this repo's secrets (the tj-actions/changed-files incident, March 2025, rewrote
every tag of a popular action). Only a full commit SHA is immutable. A trailing
`# vX.Y.Z` comment keeps the pin readable for a reviewer and lets Dependabot bump it.

Every `uses:` line in `.github/workflows/*.yml|yaml` and `.github/actions/**/action.yml|yaml`
must be one of:

  ./local/path                                   a local action or reusable workflow that this
                                                 scan reads too
  docker://image@sha256:<64 hex>                 a container pinned by digest
  owner/repo[/path]@<40 hex> # vX[.Y[.Z]]        a commit SHA with its tag as a comment

Anything else fails (exit 1) with a file:line list: a tag, a branch, a short SHA, a SHA
without the comment, a `docker://` image by tag, a value on the next line, an expression.

Escape hatch: a line ending in `# pin-exempt: <reason>` with a non-empty reason passes and
is printed on every run, so an exemption is enumerable and challengeable, never silent.

DISCOVERY FAILS CLOSED. A scan that found zero `uses:` lines exits 2: an instrument that
read nothing must not report a pass (`.claude/rules/common/verification-integrity.md`).

The refs come from a YAML parser (workflow_yaml.py), so a one-line `- { uses: ... }` step is
read like any other, and a `uses:` line inside a script is not a ref.

Tests: scripts/devops/tests/test-check-actions-pinned-sha.sh

Run: python3 scripts/devops/check-actions-pinned-sha.py
"""

import os
import re
import sys

from workflow_yaml import comment_behind, compose, mappings, yaml, yaml_files

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))

DOCKER_RE = re.compile(r"^docker://[^@\s]+@sha256:[0-9a-f]{64}$")
# No `.` or `..` in the path: `actions/checkout/.` is actions/checkout under a name no guard knows.
REMOTE_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(?:/(?!\.{1,2}[/@])[^@/\s]+)*@(?P<sha>[0-9a-f]{40})$")
TAG_COMMENT_RE = re.compile(r"^#\s*v\d+(?:\.\d+){0,2}(?:\s.*)?$")
EXEMPT_RE = re.compile(r"#\s*pin-exempt:(?P<reason>.*)$")


def classify(value, comment, scanned):
    """Return (ok, exempt_reason, problem) for a `uses:` value and the comment behind it.
    `scanned`: the relative paths of the files this scan reads."""
    em = EXEMPT_RE.search(comment)
    if em:
        reason = em.group("reason").strip()
        if reason:
            return True, reason, None
        return False, None, "`# pin-exempt:` without a reason (the reason is the whole point)"

    if value.startswith("./"):
        path = value[2:]
        if scanned.intersection((path, os.path.join(path, "action.yml"), os.path.join(path, "action.yaml"))):
            return True, None, None
        return False, None, "local action this scan does not read (keep it under `.github/actions`, not behind a link)"
    if value.startswith("docker://"):
        if DOCKER_RE.match(value):
            return True, None, None
        return False, None, "docker image not pinned by digest (`docker://image@sha256:<64 hex>`)"
    if REMOTE_RE.match(value):
        if TAG_COMMENT_RE.match(comment):
            return True, None, None
        return False, None, "commit SHA without a trailing `# vX.Y.Z` tag comment"
    return False, None, "not pinned to a 40-hex commit SHA (a tag or branch is mutable)"


def scalars(node):
    """The keys of a mapping node, each with its scalar value ("" for a nested value)."""
    if not isinstance(node, yaml.MappingNode):
        return {}
    return {k.value: v.value if isinstance(v, yaml.ScalarNode) else "" for k, v in node.value}


def child(node, key):
    if isinstance(node, yaml.MappingNode):
        for k, v in node.value:
            if k.value == key:
                return v
    return None


def checkout_without_contents(rel, root):
    """Jobs that run actions/checkout under a `permissions:` block that does not grant contents.

    A `permissions:` block sets every scope it does not list to none, so a job-level block
    without `contents:` makes actions/checkout fail on a private repository and depend on the
    public-repo fallback here.
    """
    found = []
    jobs = child(root, "jobs")
    for name, job in jobs.value if isinstance(jobs, yaml.MappingNode) else []:
        if not any(scalars(m).get("uses", "").lower().startswith("actions/checkout@") for m in mappings(child(job, "steps"))):
            continue
        perms = child(job, "permissions") or child(root, "permissions")  # no block: the repository default applies
        if perms is None or perms.value in ("read-all", "write-all"):
            continue
        if scalars(perms).get("contents") not in ("read", "write"):
            found.append("{}: job `{}` runs actions/checkout, but its permissions block grants no `contents:`".format(rel, name.value))
    return found


def main():
    files = yaml_files(REPO_ROOT)
    scanned = {os.path.relpath(path, REPO_ROOT) for path in files}

    total, violations, exemptions, perm_gaps = 0, [], [], []
    for path in files:
        rel = os.path.relpath(path, REPO_ROOT)
        root, lines, comments = compose(path)
        perm_gaps += checkout_without_contents(rel, root)
        for key, node in (pair for m in mappings(root) for pair in m.value):
            if key.value != "uses":
                continue
            total += 1
            n = node.start_mark.line + 1
            value = node.value if isinstance(node, yaml.ScalarNode) else ""
            ok, reason, problem = classify(value, comment_behind(node, comments), scanned)
            if reason:
                exemptions.append("{}:{} — {}".format(rel, n, reason))
            if not ok:
                violations.append("{}:{} — {}: {!r}".format(rel, n, problem, lines[n - 1].strip()[:160]))

    print("GitHub Actions SHA-Pin Guard")
    print("  Files scanned (workflows + actions): {}".format(len(files)))
    print("  uses: lines found:            {}".format(total))
    print("  Exempt (pin-exempt, listed):  {}".format(len(exemptions)))
    print("  Violations found:             {}".format(len(violations)))
    print("  Checkout jobs without contents: {}".format(len(perm_gaps)))
    for e in exemptions:
        print("    exempt: " + e)

    if total == 0:
        print()
        print("ERROR: found 0 `uses:` lines under {}: a scan that reads nothing is a broken scan, "
              "not a clean repo".format(os.path.join(REPO_ROOT, ".github")))
        return 2

    if perm_gaps:
        print()
        print("FAIL: a job checks out the repository under a permissions block that grants no `contents:`:")
        for g in perm_gaps:
            print("  " + g)
        print("Fix: add `contents: read` to that block (a block sets every scope it does not list to none).")

    if violations:
        print()
        print("FAIL: action refs not pinned to an immutable commit SHA:")
        for v in violations:
            print("  " + v)
        print()
        print("Fix: resolve the tag with `git ls-remote https://github.com/<owner>/<repo> refs/tags/<tag>^{}`")
        print("and write `uses: <owner>/<repo>@<40-hex sha> # <tag>`; or, with a reason, end the line")
        print("with `# pin-exempt: <reason>`.")
        return 1
    if perm_gaps:
        return 1

    print()
    print("OK: every action ref is a local path, a docker digest, or a commit SHA with its tag comment.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
