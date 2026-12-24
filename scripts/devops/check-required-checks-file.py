#!/usr/bin/env python3
"""check-required-checks-file.py — the required-checks list stays true and is read in one place.

task-audit-hardening §M2. The merge automation enforces `.github/required-checks.json` itself
(scripts/devops/resolve-required-checks.sh + wait-required-checks.sh). This guard fails (exit 1)
when:
  - the file is not a non-empty JSON array of distinct, non-blank, single-line names;
  - a name is not the `name:` of exactly one job across the workflows that run on `pull_request`
    or `pull_request_target` (a check nobody produces would hold every merge until the timeout;
    two jobs of one name would make one name stand for two checks);
  - the pull-request trigger of a workflow that produces a required name has `paths`,
    `paths-ignore` or `branches-ignore`, or `branches` without `main`;
  - a merge workflow (MERGE_WORKFLOWS) does not run resolve-required-checks.sh and
    wait-required-checks.sh, does not pin the merge with MATCH_HEAD, contains `--admin`, or
    grants the job that runs the waiter (its own `permissions:`, else the workflow's) no
    `checks: read` or `actions: read` (write counts);
  - the squash step can run after a failed wait: its `if` uses always() / failure() /
    cancelled(), or the wait step has `continue-on-error` and the squash `if` does not require
    `steps.<wait id>.outcome == 'success'`;
  - a merge workflow keeps its own list: a non-comment line that names a required check, reads
    `branches/main/protection` or mentions `required_status_checks`;
  - owner-verdict-merge.yml's sparse checkout of main does not include the list file.

A job `name:` is a line indented four spaces inside the top-level `jobs:` block; quotes are
stripped. A workflow runs on pull requests when its `on:` value or block names `pull_request`
or `pull_request_target`.
Tests: scripts/devops/tests/test-check-required-checks-file.sh
"""
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
LIST = ".github/required-checks.json"
MERGE_WORKFLOWS = ("auto-merge-on-label.yml", "owner-verdict-merge.yml")
MUST_HAVE = (
    "bash scripts/devops/resolve-required-checks.sh",
    "bash scripts/devops/wait-required-checks.sh",
    "MATCH_HEAD",
    "bash scripts/devops/gh-merge-pr-with-retry.sh",
)
FORBIDDEN = ("branches/main/protection", "required_status_checks")
# The token scopes wait-required-checks.sh reads with (write includes read).
SCOPES = (
    ("checks: read", r"^\s+checks:\s*(read|write)\s*(#.*)?$"),
    ("actions: read", r"^\s+actions:\s*(read|write)\s*(#.*)?$"),
)
WAIT_CALL = "bash scripts/devops/wait-required-checks.sh"
MERGE_CALL = "bash scripts/devops/gh-merge-pr-with-retry.sh"
STATUS_FUNCS = ("always()", "failure()", "cancelled()")
PR_EVENT = re.compile(r"\bpull_request(_target)?\b")
JOB_NAME = re.compile(r"^    name:\s*(.+?)\s*$")


def read_list(fails):
    try:
        data = json.loads((ROOT / LIST).read_text(encoding="utf-8"))
    except (OSError, ValueError) as err:
        fails.append(f"{LIST}: cannot read it as JSON ({err})")
        return []
    if not isinstance(data, list) or not data:
        fails.append(f"{LIST}: must be a non-empty JSON array of check names")
        return []
    names = []
    for item in data:
        if not isinstance(item, str) or not item.strip() or "\n" in item or "\r" in item:
            fails.append(f"{LIST}: {json.dumps(item)} is not a non-blank single-line name")
        elif item in names:
            fails.append(f"{LIST}: duplicate name {item!r}")
        else:
            names.append(item)
    return names


def unquote(value):
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
        return value[1:-1]
    return value


def pr_jobs():
    """(workflow, job name) of every job in a workflow that runs on pull requests, and per
    workflow the filters of its pull-request triggers that would leave a pull request without
    the run: `paths`, `paths-ignore`, `branches-ignore`, or `branches` without `main`."""
    jobs, filters = [], {}
    for wf in sorted((ROOT / ".github/workflows").glob("*.y*ml")):
        lines = wf.read_text(encoding="utf-8").splitlines()
        on_pr = False
        in_on = in_jobs = False
        event = key = None
        branches = None
        found, problems = [], []

        def close_event():
            if event and branches is not None and "main" not in branches:
                problems.append(f"{wf.name}: the {event} trigger has `branches` without main")

        for line in lines:
            code = line.split("#", 1)[0].rstrip()
            top = line[:1] not in ("", " ", "#")
            if top:
                close_event()
                event = None
                in_on = re.match(r"^['\"]?on['\"]?:", line) is not None
                in_jobs = line.startswith("jobs:")
                if in_on and PR_EVENT.search(line):
                    on_pr = True
                continue
            if in_on and PR_EVENT.search(code):
                on_pr = True
            if in_on:
                m = re.match(r"^  ([\w-]+):", code)
                if m:
                    close_event()
                    event = m.group(1) if PR_EVENT.fullmatch(m.group(1)) else None
                    branches = None
                    continue
                m = re.match(r"^    ([\w-]+):\s*(.*)$", code)
                if event and m:
                    key = m.group(1)
                    if key in ("paths", "paths-ignore", "branches-ignore"):
                        problems.append(f"{wf.name}: the {event} trigger has `{key}`")
                    elif key == "branches":
                        branches = [unquote(b.strip()) for b in m.group(2).strip("[]").split(",") if b.strip()]
                    continue
                m = re.match(r"^      - (.+)$", code)
                if event and key == "branches" and m:
                    branches.append(unquote(m.group(1).strip()))
            if in_jobs:
                m = JOB_NAME.match(line)
                if m:
                    found.append((wf.name, unquote(m.group(1))))
        close_event()
        if on_pr:
            jobs.extend(found)
            filters[wf.name] = problems
    return jobs, filters


def steps_of(lines):
    """The steps of a workflow as lists of lines (a step starts at `      - `)."""
    steps, cur = [], None
    for line in lines:
        if re.match(r"^      - ", line):
            cur = [line]
            steps.append(cur)
        elif cur is not None and (line.startswith("        ") or not line.strip()):
            cur.append(line)
        else:
            cur = None
    return steps


def step_key(step, key):
    """The value of `key:` in a step (a `|` block joined), or None."""
    for i, line in enumerate(step):
        m = re.match(rf"^      (?:- |  ){key}:\s*(.*)$", line)
        if m:
            value = m.group(1).split(" #", 1)[0].strip()
            if value in ("|", ">", "|-", ">-"):
                value = " ".join(l.strip() for l in step[i + 1:] if l.startswith("          "))
            return value
    return None


def merge_job_permissions(lines):
    """The permission lines that apply to the job running the waiter: its own block, else the
    workflow-level block."""
    def block(start, indent):
        out = []
        for line in lines[start + 1:]:
            if line.strip() and not line.lstrip().startswith("#") and len(line) - len(line.lstrip()) <= indent:
                break
            out.append(line)
        return out

    jobs_at = next((i for i, l in enumerate(lines) if l.startswith("jobs:")), None)
    wait_at = next((i for i, l in enumerate(lines) if WAIT_CALL in l.split(" #", 1)[0]), None)
    if jobs_at is not None and wait_at is not None:
        starts = [i for i in range(jobs_at, wait_at) if re.match(r"^  [\w-]+:\s*$", lines[i])]
        if starts:
            for line_no in range(starts[-1] + 1, len(lines)):
                if re.match(r"^\S|^  \S", lines[line_no]):
                    break
                if re.match(r"^    permissions:", lines[line_no]):
                    return block(line_no, 4)
    top = next((i for i, l in enumerate(lines) if l.startswith("permissions:")), None)
    return block(top, 0) if top is not None else []


def check_merge_workflow(name, required, fails):
    path = ROOT / ".github/workflows" / name
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as err:
        fails.append(f"{name}: cannot read ({err})")
        return
    code = [(no, line) for no, line in enumerate(text.splitlines(), 1) if not line.lstrip().startswith("#")]
    for needle in MUST_HAVE:
        # a trailing ` # ...` comment does not count either
        if not any(needle in re.split(r"\s#", line, maxsplit=1)[0] for _, line in code):
            fails.append(f"{name}: missing `{needle}` (the shared required-checks path)")
    if "--admin" in text:
        fails.append(f"{name}: contains `--admin`")
    lines = text.splitlines()
    perms = merge_job_permissions(lines)
    for scope, pattern in SCOPES:
        if not any(re.match(pattern, line) for line in perms):
            fails.append(f"{name}: the merge job has no `{scope}` permission (wait-required-checks.sh reads it)")
    steps = steps_of(lines)
    wait = next((s for s in steps if any(WAIT_CALL in l.split(" #", 1)[0] for l in s)), None)
    squash = next((s for s in steps if any(MERGE_CALL in l.split(" #", 1)[0] for l in s)), None)
    if wait and squash:
        cond = step_key(squash, "if") or ""
        if any(f in cond for f in STATUS_FUNCS):
            fails.append(f"{name}: the squash step's `if` uses a status function; it must run only after the wait succeeded")
        coe = step_key(wait, "continue-on-error")
        wait_id = step_key(wait, "id")
        if coe not in (None, "false") and not (
                wait_id and re.search(rf"steps\.{re.escape(wait_id)}\.outcome\s*==\s*'success'", cond)):
            fails.append(f"{name}: the wait step may fail without stopping the squash "
                         f"(`continue-on-error` without `steps.<wait id>.outcome == 'success'` in the squash `if`)")
    for no, line in code:
        for word in FORBIDDEN:
            if word in line:
                fails.append(f"{name}:{no}: `{word}` — the list is read only by resolve-required-checks.sh")
        for req in required:
            # a list element: the name quoted, or alone on its line (`Flow Gate` the workflow
            # name inside `workflows: [...]` or prose is not a list of checks)
            if re.search(rf"([\"']){re.escape(req)}\1|^\s*(- )?{re.escape(req)}\s*$", line):
                fails.append(f"{name}:{no}: names the required check {req!r} — keep the list only in {LIST}")
    if name == "owner-verdict-merge.yml" and not re.search(r"^\s+/\.github/required-checks\.json\s*$", text, re.M):
        fails.append(f"{name}: the sparse checkout of main does not include /{LIST}")


def main():
    fails = []
    required = read_list(fails)
    jobs, filters = pr_jobs()
    producers = set()
    for req in required:
        owners = [wf for wf, job in jobs if job == req]
        producers.update(owners)
        if not owners:
            fails.append(f"{LIST}: {req!r} is not the name of a job in a workflow that runs on pull requests")
        elif len(owners) > 1:
            fails.append(f"{LIST}: {req!r} is the name of {len(owners)} pull-request jobs "
                         f"({', '.join(owners)}); exactly one may produce it")
    for wf in sorted(producers):
        fails.extend(f"{p} (it produces a required check; every pull request into main must run it)"
                     for p in filters[wf])
    for wf in MERGE_WORKFLOWS:
        check_merge_workflow(wf, required, fails)
    if fails:
        print("FAIL: required checks list (task-audit-hardening §M2):")
        for f in fails:
            print(f"  - {f}")
        return 1
    print(f"OK: {len(required)} required checks, each produced by a pull-request workflow; "
          f"{len(MERGE_WORKFLOWS)} merge workflows use the shared scripts")
    return 0


if __name__ == "__main__":
    sys.exit(main())
