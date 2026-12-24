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
  - a job on CI_RUNNER uses a secret or has effective write permissions, or has no
    `permissions:` block at job or workflow level;
  - an ALLOW_LIST entry names a job that does not exist, a job that already uses one of
    the two forms, or a pin file that no longer holds the job's literal `runs-on:` line
    (the entry is no longer needed);
  - a job calls a reusable workflow (`uses:` on the job), or a workflow file yields no job;
  - a job names a GitHub Environment (`environment:`; task-audit-hardening §M2);
  - a workflow file holds YAML this guard does not read: an anchor or alias, or a
    `runs-on`, `permissions`, `uses`, `secrets` or `environment` key that is quoted or has a
    space before its colon. Block scalar text (`run: |`) is not YAML structure and is not checked.

"Uses a secret": a `${{ }}` expression naming `secrets` in the job, or at the workflow
level (any key outside `jobs:`), in any form (`secrets.X`, `secrets['X']`,
`toJSON(secrets)`); `secrets.GITHUB_TOKEN` alone does not count.
"Effective write permissions": the job's `permissions:` block, else the workflow's, grants
`write` on any scope (`write-all` included). A job with no block at either level runs with
the repository default, which a settings change can raise without a pull request, so it
counts as write (listed on every run).

DISCOVERY FAILS CLOSED: a scan that finds zero jobs exits 2, after printing every
structure problem it met.

Line-based, no PyYAML (same approach as check-actions-pinned-sha.py and the
tests/lib/job-wiring.py split): a job is a key indented two spaces under `jobs:`;
comment lines never open or close a job. Flow-style jobs fail as unreadable.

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

DEFAULT_NAMES = ("ubuntu-latest", "ubuntu-24.04")
DEFAULTS = "(?:" + "|".join(re.escape(d) for d in DEFAULT_NAMES) + ")"
FORM_RE = re.compile(r"^\$\{\{ vars\.(?P<var>CI_RUNNER|CI_RUNNER_TRUSTED) \|\| '" + DEFAULTS + r"' \}\}$")
JOBS_RE = re.compile(r"^jobs:\s*(?:#.*)?$")
JOB_RE = re.compile(r"^  ([A-Za-z0-9_-]+):\s*(?:#.*)?$")
RUNS_ON_RE = re.compile(r"^    runs-on:(?P<v>.*)$")
TRAILING_COMMENT_RE = re.compile(r"\s+#.*$")
CALL_RE = re.compile(r"^    uses:")
ENV_RE = re.compile(r"^    environment:")
EXPR_RE = re.compile(r"\$\{\{(.*?)\}\}", re.DOTALL)
# Expression context names are case-insensitive (`SECRETS.X` works), so the scan is too.
SECRETS_RE = re.compile(r"\bsecrets\b", re.IGNORECASE)
GITHUB_TOKEN_RE = re.compile(r"\bsecrets\s*\.\s*GITHUB_TOKEN\b", re.IGNORECASE)
# YAML spellings the line reader would misread, so they fail instead (see unreadable()).
SEQ_RE = re.compile(r"^(?:-\s+)+")
KEY_RE = re.compile(r"""^(?P<key>'[^']*'|"[^"]*"|[^\s'"#{\[][^#]*?)\s*:(?:\s+(?P<rest>.*))?$""")
WATCHED = ("runs-on", "permissions", "uses", "secrets", "environment")
_W = "(?:" + "|".join(WATCHED) + ")"
ODD_KEY_RE = re.compile(r"""^(?:(['"])""" + _W + r"""\1\s*|""" + _W + r"""\s+):(?:\s|$)""")
NODE_PROP_RE = re.compile(r"^[&*][A-Za-z0-9_-]+(?:[\s,\]}]|$)")
BLOCK_SCALAR_RE = re.compile(r"^[|>][0-9+-]*\s*(?:#.*)?$")
SCOPE_RE = re.compile(r"""^\s*['"]?[A-Za-z-]+['"]?\s*:\s*(?P<q>['"]?)(?P<v>[A-Za-z]+)(?P=q)\s*(?:#.*)?$""")
READ_ONLY = ("read", "none")


def is_comment(line):
    return line.lstrip().startswith("#")


def uses_secret(lines):
    """Scans every line, comment-looking ones too: inside a `run: |` block a `#` line is
    shell text, and the runner still expands a `${{ secrets.X }}` written there."""
    text = "\n".join(lines)
    return any(SECRETS_RE.search(GITHUB_TOKEN_RE.sub("", e)) for e in EXPR_RE.findall(text))


def node_props(value):
    """True when a YAML value starts with an anchor (`&x`) or alias (`*x`), also inside a
    flow collection. Only a value start counts, so `&&`, a cron `*` or a glob does not."""
    v = value.lstrip()
    if v[:1] in ("[", "{"):
        return any(NODE_PROP_RE.match(p.lstrip()) for p in re.split(r"[\[{,:]", v))
    return bool(NODE_PROP_RE.match(v))


def unreadable(text):
    """Structure problems this line reader cannot handle, so the file fails closed: YAML
    anchors and aliases, and a quoted or spaced `runs-on` / `permissions` / `uses` /
    `secrets` key. The text of a block scalar (`run: |`) is skipped: it is not YAML."""
    reasons, scalar_col = [], None
    for n, line in enumerate(text.splitlines(), 1):
        indent = len(line) - len(line.lstrip())
        if scalar_col is not None:
            if not line.strip() or indent > scalar_col:
                continue
            scalar_col = None
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        seq = SEQ_RE.match(s)
        col = indent + (seq.end() if seq else 0)
        s = s[seq.end():] if seq else s
        if ODD_KEY_RE.match(s):
            reasons.append("line {}: key in {!r} is quoted or has a space before its colon; this guard "
                           "reads only the plain `key:` spelling".format(n, s[:60]))
        m = KEY_RE.match(s)
        values = [m.group("key"), m.group("rest") or ""] if m else [s]
        if any(node_props(v) for v in values):
            reasons.append("line {}: YAML anchor or alias in {!r}; this guard does not read them".format(n, s[:60]))
        if BLOCK_SCALAR_RE.match(values[-1]):
            scalar_col = col if m else indent
    return reasons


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
            text = f.read()
        top, jobs, errors = split(text)
        parsed[name] = (top, jobs)
        fails += ["{}: {}".format(name, e) for e in errors + unreadable(text)]
        if not jobs:
            fails.append("{}: no job found under `jobs:`".format(name))

    seen, rows, default_perms = {}, [], []
    for name, (top, jobs) in parsed.items():
        wf_secret = uses_secret(top)
        wf_write = perms_write(top, 0)
        for job, body in jobs.items():
            ref = "{}:{}".format(name, job)
            if any(ENV_RE.match(l) for l in body):
                fails.append("{}: `environment:` is not used; jobs do not depend on a GitHub "
                             "Environment (task-audit-hardening §M2)".format(ref))
            if any(CALL_RE.match(l) for l in body):
                fails.append("{}: reusable workflow calls are not supported by this guard".format(ref))
                continue
            ros = [TRAILING_COMMENT_RE.sub("", RUNS_ON_RE.match(l).group("v")).strip()
                   for l in body if RUNS_ON_RE.match(l)]
            if len(ros) != 1:
                fails.append("{}: {} `runs-on:` lines, expected exactly one".format(ref, len(ros)))
                continue
            ro = ros[0]
            m = FORM_RE.match(ro)
            seen[ref] = (m.group("var") if m else "literal", ro)
            secret = wf_secret or uses_secret(body)
            jw = perms_write(body, 4)
            no_block = jw is None and wf_write is None
            if no_block:
                default_perms.append(ref)
            write = jw if jw is not None else (wf_write if wf_write is not None else True)
            needs = "CI_RUNNER_TRUSTED" if secret or write else "CI_RUNNER"
            rows.append((ref, seen[ref][0], needs))
            if ref in ALLOW_LIST:
                continue
            if not m:
                fails.append("{}: runs-on {!r} is neither `${{{{ vars.CI_RUNNER || '<default>' }}}}` nor "
                             "`${{{{ vars.CI_RUNNER_TRUSTED || '<default>' }}}}`, where <default> is {}"
                             .format(ref, ro, " or ".join("'{}'".format(d) for d in DEFAULT_NAMES)))
            elif m.group("var") == "CI_RUNNER" and needs == "CI_RUNNER_TRUSTED":
                explicit_write = write and not no_block
                why = " and ".join(w for w, on in (
                    ("uses a secret", secret),
                    ("has write permissions", explicit_write),
                    ("has no `permissions:` block at job or workflow level (the token takes the "
                     "repository default scope)", no_block)) if on)
                fix = ("use vars.CI_RUNNER_TRUSTED" if secret or explicit_write
                       else "add `permissions: contents: read` to the job")
                fails.append("{}: {} but runs on vars.CI_RUNNER; {}".format(ref, why, fix))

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
        for f in fails:
            print("  " + f)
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
