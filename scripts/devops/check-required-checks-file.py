#!/usr/bin/env python3
"""check-required-checks-file.py — the required-checks list stays true and is read in one place.

task-audit-hardening §M2. The merge automation enforces `.github/required-checks.json` itself
(scripts/devops/resolve-required-checks.sh + wait-required-checks.sh). This guard fails (exit 1)
when:
  - the file is not a non-empty JSON array of distinct, non-blank, single-line names;
  - a name is not the `name:` of a job in a workflow that runs on `pull_request` or
    `pull_request_target` (a check nobody produces would hold every merge until the timeout);
  - a merge workflow (MERGE_WORKFLOWS) does not run resolve-required-checks.sh and
    wait-required-checks.sh, does not pin the merge with MATCH_HEAD, or contains `--admin`;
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


def pr_job_names():
    """Job names of every workflow that runs on pull requests."""
    names = set()
    for wf in sorted((ROOT / ".github/workflows").glob("*.y*ml")):
        lines = wf.read_text(encoding="utf-8").splitlines()
        on_pr = False
        in_on = in_jobs = False
        for line in lines:
            top = line[:1] not in ("", " ", "#")
            if top:
                in_on = re.match(r"^['\"]?on['\"]?:", line) is not None
                in_jobs = line.startswith("jobs:")
                if in_on and PR_EVENT.search(line):
                    on_pr = True
                continue
            if in_on and PR_EVENT.search(line.split("#", 1)[0]):
                on_pr = True
            if in_jobs:
                m = JOB_NAME.match(line)
                if m:
                    names.add((wf.name, unquote(m.group(1))))
        if not on_pr:
            names = {n for n in names if n[0] != wf.name}
    return {n for _, n in names}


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
    produced = pr_job_names()
    for req in required:
        if req not in produced:
            fails.append(f"{LIST}: {req!r} is not the name of a job in a workflow that runs on pull requests")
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
