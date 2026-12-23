#!/usr/bin/env python3
"""check-runner-variable.py — every job picks its runner through a repository variable.

task-audit-hardening §M1. The runner pool of a job is chosen by one of two repository
variables, so the pool can change, and change back, without a pull request. With both
variables unset every job runs on the GitHub-hosted image it names as the default.

Every job in `.github/workflows/*.yml|yaml` must have exactly one `runs-on:` line with one
of these values (`<default>` is `ubuntu-latest` or `ubuntu-24.04`):

  ${{ vars.CI_RUNNER || '<default>' }}           a job with no repository secret and
                                                  no write-scoped GITHUB_TOKEN
  ${{ vars.CI_RUNNER_TRUSTED || '<default>' }}   any job

or be listed in ALLOW_LIST below: a literal runner that a guard test pins on purpose.

The guard fails (exit 1) when:
  - a job's `runs-on:` is neither form and the job is not allow-listed (a multi-line
    `runs-on:`, a label list or a runner group counts as neither form), or a job has no
    `runs-on:` line or more than one;
  - a job on CI_RUNNER uses a secret or has effective write permissions;
  - an ALLOW_LIST entry names a job that does not exist, a job that already uses one of
    the two forms, or a pin file that no longer holds the job's literal `runs-on:` line
    (the entry is no longer needed);
  - a job calls a reusable workflow outside this repository (its jobs cannot be read), or a
    workflow file yields no job.

"Uses a secret": a `${{ }}` expression naming `secrets` in the job, or at the workflow
level (any key outside `jobs:`), in any form (`secrets.X`, `secrets['X']`,
`toJSON(secrets)`), or a `secrets: inherit` line; `secrets.GITHUB_TOKEN` alone does not
count. A local reusable workflow called with a secret counts as using one in every job.
"Effective write permissions": the job's `permissions:` block, else the workflow's, grants
`write` on any scope (`write-all` included). A job with no block at either level runs with
the repository default, which a settings change can raise without a pull request, so it
counts as write (listed on every run).

DISCOVERY FAILS CLOSED: a scan that finds zero jobs exits 2.

Line-based, no PyYAML (same approach as check-actions-pinned-sha.py and the
tests/lib/job-wiring.py split): a job is a key indented two spaces under `jobs:`;
comment lines are dropped first. Flow-style jobs are not used in this repo.

Tests: scripts/devops/tests/test-check-runner-variable.sh
Run:   python3 scripts/devops/check-runner-variable.py
"""

import os
import re
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
WORKFLOWS_DIR = os.path.join(REPO_ROOT, ".github", "workflows")

# "<workflow file>:<job id>" -> (the guard test that pins its literal runs-on line, reason).
ALLOW_LIST = {
    "deploy.yml:smoke": (
        "scripts/devops/tests/test-check-post-deploy-smoke.sh",
        "the smoke job's wiring test pins every line of the job verbatim, runs-on included",
    ),
    "restore-drill.yml:drill": (
        "scripts/devops/tests/test-check-backup-restore.sh",
        "the drill job's wiring test pins every line of the job verbatim, runs-on included",
    ),
}

DEFAULTS = r"(?:ubuntu-latest|ubuntu-24\.04)"
FORM_RE = re.compile(r"^\$\{\{ vars\.(?P<var>CI_RUNNER|CI_RUNNER_TRUSTED) \|\| '" + DEFAULTS + r"' \}\}$")
JOBS_RE = re.compile(r"^jobs:\s*(?:#.*)?$")
JOB_RE = re.compile(r"^  ([A-Za-z0-9_-]+):\s*(?:#.*)?$")
RUNS_ON_RE = re.compile(r"^    runs-on:(?P<v>.*)$")
CALL_RE = re.compile(r"""^    uses:\s*['"]?(?P<ref>[^'"\s#]*)""")
LOCAL_CALL_RE = re.compile(r"^\./\.github/workflows/(?P<file>[^/@]+)$")
EXPR_RE = re.compile(r"\$\{\{(.*?)\}\}", re.DOTALL)
# Expression context names are case-insensitive (`SECRETS.X` works), so the scan is too.
SECRETS_RE = re.compile(r"\bsecrets\b", re.IGNORECASE)
GITHUB_TOKEN_RE = re.compile(r"\bsecrets\s*\.\s*GITHUB_TOKEN\b", re.IGNORECASE)
INHERIT_RE = re.compile(r"^\s+secrets:\s*inherit\s*(?:#.*)?$", re.MULTILINE)
SCOPE_RE = re.compile(r"""^\s*['"]?[A-Za-z-]+['"]?\s*:\s*(?P<q>['"]?)(?P<v>[A-Za-z]+)(?P=q)\s*(?:#.*)?$""")
READ_ONLY = ("read", "none")


def is_comment(line):
    return line.lstrip().startswith("#")


def uses_secret(lines):
    """Scans every line, comment-looking ones too: inside a `run: |` block a `#` line is
    shell text, and the runner still expands a `${{ secrets.X }}` written there."""
    text = "\n".join(lines)
    if INHERIT_RE.search(text):
        return True
    return any(SECRETS_RE.search(GITHUB_TOKEN_RE.sub("", e)) for e in EXPR_RE.findall(text))


def scopes_write(entries):
    """Fail closed: read-only only when every entry is `<scope>: read|none`."""
    for e in entries:
        m = SCOPE_RE.match(e)
        if not m or m.group("v") not in READ_ONLY:
            return True
    return False


def perms_write(lines, indent):
    """True / False for the last `permissions:` key at `indent`, None when there is none."""
    key = re.compile(r"^" + " " * indent + r"permissions:(?P<v>.*)$")
    found = None
    for i, line in enumerate(lines):
        m = key.match(line)
        if not m:
            continue
        v = m.group("v").split("#", 1)[0].strip()
        if v in ("read-all", "{}"):
            found = False
        elif v.startswith("{") and v.endswith("}"):  # { contents: read, ... }
            found = scopes_write([s for s in v[1:-1].split(",") if s.strip()])
        elif v:  # write-all, or anything this guard does not read
            found = True
        else:
            block = []
            for l in lines[i + 1:]:
                if not l.strip() or is_comment(l):
                    continue
                if len(l) - len(l.lstrip()) <= indent:
                    break
                block.append(l)
            found = scopes_write(block)
    return found


def split(text):
    """(workflow-level lines, {job id: job lines}, structure errors).

    Comment lines stay in the bucket they sit in (the secret scan reads them) but never
    open or close a job."""
    top, jobs, errors, cur, in_jobs = [], {}, [], None, False
    for line in text.splitlines():
        if JOBS_RE.match(line):
            in_jobs, cur = True, None
            continue
        if line.strip() and not is_comment(line) and not line.startswith(" "):
            in_jobs = False  # a top-level key, before or after jobs:
        if not in_jobs:
            top.append(line)
            continue
        m = JOB_RE.match(line)
        if m:
            cur = m.group(1)
            jobs[cur] = []
            continue
        structural = line.strip() and not is_comment(line)
        if structural and (cur is None or len(line) - len(line.lstrip()) <= 2):
            errors.append("line {!r} under `jobs:` is not a job this guard can read".format(line.strip()[:80]))
        if cur is not None:
            jobs[cur].append(line)
    return top, jobs, errors


def main():
    files = sorted(n for n in os.listdir(WORKFLOWS_DIR) if n.endswith((".yml", ".yaml"))) \
        if os.path.isdir(WORKFLOWS_DIR) else []
    parsed, fails = {}, []
    for name in files:
        with open(os.path.join(WORKFLOWS_DIR, name), encoding="utf-8") as f:
            top, jobs, errors = split(f.read())
        parsed[name] = (top, jobs)
        fails += ["{}: {}".format(name, e) for e in errors]
        if not jobs:
            fails.append("{}: no job found under `jobs:`".format(name))

    # Pass 1: reusable-workflow calls. A local callee handed a secret uses one everywhere.
    called_with_secret = set()
    for name, (top, jobs) in parsed.items():
        for job, body in jobs.items():
            call = next((CALL_RE.match(l).group("ref") for l in body if CALL_RE.match(l)), None)
            if call is None:
                continue
            local = LOCAL_CALL_RE.match(call)
            if not local:
                fails.append("{}:{}: calls {!r}, a workflow outside this repository whose jobs "
                             "this guard cannot read".format(name, job, call))
            elif uses_secret(top) or uses_secret(body):
                called_with_secret.add(local.group("file"))

    # Pass 2: every job that runs on a runner.
    seen, rows, default_perms = {}, [], []
    for name, (top, jobs) in parsed.items():
        wf_secret = uses_secret(top) or name in called_with_secret
        wf_write = perms_write(top, 0)
        for job, body in jobs.items():
            ref = "{}:{}".format(name, job)
            ros = [RUNS_ON_RE.match(l).group("v").strip() for l in body if RUNS_ON_RE.match(l)]
            if not ros and any(CALL_RE.match(l) for l in body):
                continue  # a reusable-workflow call: its jobs are checked in their own file
            if len(ros) != 1:
                fails.append("{}: {} `runs-on:` lines, expected exactly one".format(ref, len(ros)))
                continue
            ro = ros[0]
            m = FORM_RE.match(ro)
            seen[ref] = (m.group("var") if m else "literal", ro)
            secret = wf_secret or uses_secret(body)
            jw = perms_write(body, 4)
            if jw is None and wf_write is None:
                default_perms.append(ref)
            write = jw if jw is not None else (wf_write if wf_write is not None else True)
            needs = "CI_RUNNER_TRUSTED" if secret or write else "CI_RUNNER"
            rows.append((ref, seen[ref][0], needs))
            if ref in ALLOW_LIST:
                continue
            if not m:
                fails.append("{}: runs-on {!r} is neither `${{{{ vars.CI_RUNNER || '<default>' }}}}` nor "
                             "`${{{{ vars.CI_RUNNER_TRUSTED || '<default>' }}}}`".format(ref, ro))
            elif m.group("var") == "CI_RUNNER" and needs == "CI_RUNNER_TRUSTED":
                why = " and ".join(w for w, on in (("uses a secret", secret), ("has write permissions", write)) if on)
                fails.append("{}: {} but runs on vars.CI_RUNNER; use vars.CI_RUNNER_TRUSTED".format(ref, why))

    for ref, (pin_file, _reason) in sorted(ALLOW_LIST.items()):
        if ref not in seen:
            fails.append("allow-list entry {}: no such job".format(ref))
            continue
        var, ro = seen[ref]
        if var != "literal":
            fails.append("allow-list entry {}: the job already uses vars.{}; drop the entry".format(ref, var))
            continue
        pin = "runs-on: " + ro
        path = os.path.join(REPO_ROOT, pin_file)
        pinned = os.path.isfile(path) and any(
            l.strip() == pin for l in open(path, encoding="utf-8").read().splitlines())
        if not pinned:
            fails.append("allow-list entry {}: {} no longer pins the line {!r}; switch the job to a "
                         "runner variable and drop the entry".format(ref, pin_file, pin))

    print("Runner Variable Guard")
    print("  Workflow files scanned: {}".format(len(files)))
    print("  Jobs read:              {}".format(len(rows)))
    for group in ("CI_RUNNER", "CI_RUNNER_TRUSTED", "literal"):
        print("  runs-on {:<18} {}".format(group + ":", sum(1 for r in rows if r[1] == group)))
    for ref, have, needs in rows:
        print("    {:<55} {:<18} (needs {}){}".format(ref, have, needs, " [allow-listed]" if ref in ALLOW_LIST else ""))
    for ref in default_perms:
        print("  no permissions block, counted as write (repository default): " + ref)
    for ref, (pin_file, reason) in sorted(ALLOW_LIST.items()):
        print("  allow-listed {}: {} ({})".format(ref, reason, pin_file))
    if not rows:
        print("\nERROR: read 0 jobs under {}: a scan that reads nothing is a broken scan".format(WORKFLOWS_DIR))
        return 2
    if fails:
        print("\nFAIL:")
        for f in fails:
            print("  " + f)
        return 1
    print("\nOK: every job picks its runner through vars.CI_RUNNER / vars.CI_RUNNER_TRUSTED or is allow-listed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
