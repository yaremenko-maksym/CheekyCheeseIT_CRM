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

  ./local/path                                   a local action or reusable workflow
  docker://image@sha256:<64 hex>                 a container pinned by digest
  owner/repo[/path]@<40 hex> # vX[.Y[.Z]]        a commit SHA with its tag as a comment

Anything else fails (exit 1) with a file:line list: a tag, a branch, a short SHA, a SHA
without the comment, a `docker://` image by tag, a value on the next line, an expression.

Escape hatch: a line ending in `# pin-exempt: <reason>` with a non-empty reason passes and
is printed on every run, so an exemption is enumerable and challengeable, never silent.

DISCOVERY FAILS CLOSED. A scan that found zero `uses:` lines exits 2: an instrument that
read nothing must not report a pass (`.claude/rules/common/verification-integrity.md`).

Deliberately NOT a full YAML parse (no PyYAML dependency, same approach as
check-ssh-action-host-key-pinned.py): a line whose first key is `uses:` is a step ref.
Flow-style steps (`- {uses: ...}`) are not used in this repo; they are not recognised.

Tests: scripts/devops/tests/test-check-actions-pinned-sha.sh

Run: python3 scripts/devops/check-actions-pinned-sha.py
"""

import os
import re
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
WORKFLOWS_DIR = os.path.join(REPO_ROOT, ".github", "workflows")
ACTIONS_DIR = os.path.join(REPO_ROOT, ".github", "actions")

USES_RE = re.compile(r"""^[ ]*(?:-[ ]+)?uses:(?P<rest>.*)$""")
VALUE_RE = re.compile(r"""^\s*(?P<q>['"]?)(?P<value>[^'"\s#]*)(?P=q)\s*(?P<comment>#.*)?$""")
LOCAL_RE = re.compile(r"^\./")
DOCKER_RE = re.compile(r"^docker://[^@\s]+@sha256:[0-9a-f]{64}$")
REMOTE_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(?:/[^@\s]+)?@(?P<sha>[0-9a-f]{40})$")
TAG_COMMENT_RE = re.compile(r"^#\s*v\d+(?:\.\d+){0,2}(?:\s.*)?$")
EXEMPT_RE = re.compile(r"#\s*pin-exempt:(?P<reason>.*)$")

WF_PERMS_RE = re.compile(r"^permissions:(?P<v>.*)$")
JOBS_RE = re.compile(r"^jobs:\s*(?:#.*)?$")
JOB_RE = re.compile(r"^  ([A-Za-z0-9_-]+):\s*(?:#.*)?$")
JOB_PERMS_RE = re.compile(r"^    permissions:(?P<v>.*)$")
PERM_KEY_RE = re.compile(r"^\s+([A-Za-z-]+):")
CHECKOUT_RE = re.compile(r"""^\s*(?:-\s+)?uses:\s*['"]?actions/checkout@""")


def list_yaml_files(root, recursive):
    if not os.path.isdir(root):
        return []
    out = []
    if recursive:
        for dirpath, _dirs, files in os.walk(root):
            for n in files:
                if n in ("action.yml", "action.yaml"):
                    out.append(os.path.join(dirpath, n))
    else:
        for n in os.listdir(root):
            if n.endswith((".yml", ".yaml")):
                out.append(os.path.join(root, n))
    return sorted(out)


def classify(rest):
    """Return (ok, exempt_reason, problem) for the text after `uses:`."""
    em = EXEMPT_RE.search(rest)
    if em:
        reason = em.group("reason").strip()
        if reason:
            return True, reason, None
        return False, None, "`# pin-exempt:` without a reason (the reason is the whole point)"

    vm = VALUE_RE.match(rest)
    if not vm or not vm.group("value"):
        return False, None, "no single-line value after `uses:` (value on the next line, or unparseable)"
    value, comment = vm.group("value"), (vm.group("comment") or "").strip()

    if LOCAL_RE.match(value):
        return True, None, None
    if value.startswith("docker://"):
        if DOCKER_RE.match(value):
            return True, None, None
        return False, None, "docker image not pinned by digest (`docker://image@sha256:<64 hex>`)"
    if REMOTE_RE.match(value):
        if TAG_COMMENT_RE.match(comment):
            return True, None, None
        return False, None, "commit SHA without a trailing `# vX.Y.Z` tag comment"
    return False, None, "not pinned to a 40-hex commit SHA (a tag or branch is mutable)"


def permission_keys(value, following):
    """Keys of a `permissions:` value: the inline part, else the indented lines below it.

    None for read-all / write-all (both grant contents).
    """
    value = value.split("#", 1)[0].strip()
    if value in ("read-all", "write-all"):
        return None
    if value:  # `{}` or a flow mapping `{ contents: read }`
        return set(re.findall(r"([A-Za-z-]+)\s*:", value))
    return {m.group(1) for m in (PERM_KEY_RE.match(l) for l in following) if m}


def block_lines(lines, start, indent):
    """Lines after `start` that are indented deeper than `indent` (blank and comment lines kept)."""
    out = []
    for line in lines[start + 1:]:
        if line.strip() and not line.lstrip().startswith("#") and len(line) - len(line.lstrip()) <= indent:
            break
        out.append(line)
    return out


def checkout_without_contents(rel, text):
    """Jobs that run actions/checkout under a `permissions:` block that does not grant contents.

    A `permissions:` block sets every scope it does not list to none, so a job-level block
    without `contents:` makes actions/checkout fail on a private repository and depend on the
    public-repo fallback here. Line-based (no PyYAML), same approach as the SHA-pin scan.
    """
    lines = text.splitlines()
    wf_block, workflow_perms = False, None  # no block: the repository default applies
    for i, line in enumerate(lines):
        m = WF_PERMS_RE.match(line)
        if m:
            wf_block, workflow_perms = True, permission_keys(m.group("v"), block_lines(lines, i, 0))
    found = []
    jobs_at = next((i for i, l in enumerate(lines) if JOBS_RE.match(l)), None)
    if jobs_at is None:
        return found
    body = block_lines(lines, jobs_at, 0)
    heads = [(j, JOB_RE.match(l).group(1)) for j, l in enumerate(body) if JOB_RE.match(l)]
    for k, (start, name) in enumerate(heads):
        job = body[start:heads[k + 1][0] if k + 1 < len(heads) else len(body)]
        if not any(CHECKOUT_RE.match(l) for l in job):
            continue
        perms, has_block = workflow_perms, wf_block
        for j, l in enumerate(job):
            m = JOB_PERMS_RE.match(l)
            if m:
                perms, has_block = permission_keys(m.group("v"), block_lines(job, j, 4)), True
        if has_block and perms is not None and "contents" not in perms:
            found.append("{}: job `{}` runs actions/checkout, but its permissions block lists no `contents:`".format(rel, name))
    return found


def main():
    files = list_yaml_files(WORKFLOWS_DIR, recursive=False) + list_yaml_files(ACTIONS_DIR, recursive=True)

    total, violations, exemptions, perm_gaps = 0, [], [], []
    for path in files:
        rel = os.path.relpath(path, REPO_ROOT)
        with open(path, "r", encoding="utf-8") as f:
            text = f.read()
            if path.startswith(WORKFLOWS_DIR):
                perm_gaps += checkout_without_contents(rel, text)
            for n, line in enumerate(text.splitlines(), start=1):
                m = USES_RE.match(line)
                if not m:
                    continue
                total += 1
                ok, reason, problem = classify(m.group("rest"))
                if reason:
                    exemptions.append("{}:{} — {}".format(rel, n, reason))
                if not ok:
                    violations.append("{}:{} — {}: {!r}".format(rel, n, problem, line.strip()[:160]))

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
        print("FAIL: a job checks out the repository under a permissions block without `contents:`:")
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
