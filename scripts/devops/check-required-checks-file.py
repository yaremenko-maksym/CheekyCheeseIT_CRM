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
    `paths-ignore` or `branches-ignore`, `branches` that do not cover `main`, `types` without
    `opened`, `synchronize` or `reopened`, or a form this guard cannot read (a flow mapping);
  - a merge workflow (MERGE_WORKFLOWS) does not run resolve-required-checks.sh and
    wait-required-checks.sh, does not pin the merge with MATCH_HEAD, contains `--admin` outside
    a comment, or grants the job that runs the waiter (its own `permissions:`, else the workflow's) no
    `checks: read` or `actions: read` (write counts);
  - the `if` of a step that runs gh-merge-pr-with-retry.sh does not require
    `steps.<wait id>.outcome == 'success'`, or holds anything else than `<value> == '<text>'`
    terms joined by `&&` (so no `||`, no `!`, and the implicit success() stays);
  - the wait step's `run` is not exactly the call of wait-required-checks.sh;
  - a squash step does not run wait-required-checks.sh before each attempt (PRE_ATTEMPT), sets no
    REPORT_FILE (the PR comment takes its reason from there), or does not also run the script that
    reads the approval again: owner-verdict-recheck.sh in owner-verdict-merge.yml, and
    merge-approval-recheck.sh, as the last one, in auto-merge-on-label.yml;
  - a line of a merge workflow holds the adjacent words `gh pr merge`, or names
    gh-merge-pr-with-retry.sh in another form than MERGE_CALL as the whole line. Any other way to
    merge (`gh api`, an option between the words) is not recognised;
  - REQUIRED_CONTEXTS of the wait step or of a squash step is not the `list` output of the resolve
    step;
  - a merge workflow keeps its own list: a non-comment line that names a required check, reads
    `branches/main/protection` or mentions `required_status_checks`;
  - owner-verdict-merge.yml's sparse checkout of main does not include the list file.

A job `name:` is a line indented four spaces inside the top-level `jobs:` block; quotes and a
trailing comment are stripped. A workflow runs on pull requests when its `on:` value or block
names `pull_request` or `pull_request_target`, or cannot be read.

Boundary: this is a text check. It catches an accidental or careless edit of the two merge
workflows and the list; it is not a defence against a writer who disguises a command on purpose.
What covers that: a pull request that touches `.github/workflows/**` is never auto-merged.
Tests: scripts/devops/tests/test-check-required-checks-file.sh
"""
import itertools
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
LIST = ".github/required-checks.json"
MERGE_WORKFLOWS = ("auto-merge-on-label.yml", "owner-verdict-merge.yml")
RESOLVE_CALL = "bash scripts/devops/resolve-required-checks.sh"
WAIT_CALL = "bash scripts/devops/wait-required-checks.sh"
MERGE_CALL = "bash scripts/devops/gh-merge-pr-with-retry.sh"
WAIT_SCRIPT = "scripts/devops/wait-required-checks.sh"
VERDICT_SCRIPT = "scripts/devops/owner-verdict-recheck.sh"
LABEL_SCRIPT = "scripts/devops/merge-approval-recheck.sh"
MUST_HAVE = (RESOLVE_CALL, WAIT_CALL, "MATCH_HEAD", MERGE_CALL)
FORBIDDEN = ("branches/main/protection", "required_status_checks")
# The token scopes wait-required-checks.sh reads with (write includes read).
SCOPES = (
    ("checks: read", r"^\s+checks:\s*(read|write)\s*(#.*)?$"),
    ("actions: read", r"^\s+actions:\s*(read|write)\s*(#.*)?$"),
)
PR_EVENT = re.compile(r"\bpull_request(_target)?\b")
JOB_NAME = re.compile(r"^    name:\s*(.+?)\s*$")
DEFAULT_TYPES = ("opened", "synchronize", "reopened")
# One entry of a YAML list: quoted, or plain without YAML syntax (alias, tag, mapping, flow).
ITEM = re.compile(r"""'([^']*)'|"([^"\\]*)"|([^\s'"\[\]{}:*&!|>%@`][^\s'"\[\]{}:]*)""")
# One term of the squash `if`.
TERM = re.compile(r"[\w.-]+\s*==\s*'[^']*'")
MERGE_LINE = re.compile(rf"\s*(?:(?:- )?run:\s+)?{re.escape(MERGE_CALL)}")
RAW_MERGE = re.compile(r"\bgh\s+pr\s+merge\b")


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


def uncomment(line):
    """The line without its YAML comment. Not for text where `#` can stand in quotes."""
    return re.split(r"(?:^|\s)#", line, maxsplit=1)[0].rstrip()


def code_of(line):
    """The line without its comment, for a check that must not miss code: with a quote or a
    backslash on the line a `#` may be part of a string, so only a whole comment line is dropped."""
    if line.lstrip().startswith("#"):
        return ""
    return line if re.search(r"""['"\\]""", line) else uncomment(line)


def scalar(value):
    """A one-line YAML value without its quotes and trailing comment."""
    m = re.fullmatch(r"""(?:'([^']*)'|"([^"]*)")(?:\s+#.*)?""", value.strip())
    return (m.group(1) or m.group(2) or "") if m else uncomment(value).strip()


def items(lines):
    """The strings of a scalar, a `[a, b]` list or a `- a` list (stripped lines without
    comments); None when the value has another form."""
    if all(line.startswith("- ") for line in lines):
        parts = [line[2:] for line in lines]
    else:
        text = " ".join(lines)
        parts = text[1:-1].split(",") if text[0] == "[" and text[-1] == "]" else [text]
        if len(parts) > 1 and not parts[-1].strip():
            parts.pop()  # the comma after the last item, as prettier writes it
    found = [ITEM.fullmatch(part.strip()) for part in parts]
    return ["".join(m.groups("")) for m in found] if all(found) else None


def covers_main(patterns):
    """GitHub's branch filter for `main`: the last matching pattern decides, `!` excludes. A
    pattern with `?`, `+` or `[]` is not evaluated: it never covers main, and with `!` it excludes."""
    covered = False
    for pattern in patterns:
        glob = pattern.lstrip("!")
        if re.search(r"[?+\\\[\]]", glob):
            hit = glob != pattern
        else:
            # `main` has no `/`, so `*` and `**` match alike.
            hit = re.fullmatch(".*".join(map(re.escape, re.split(r"\*+", glob))), "main")
        if hit:
            covered = glob == pattern
    return covered


def event_problems(event, body):
    """What in the block of a pull-request trigger would leave a pull request without the run."""
    keys, cur = {}, None
    for line in body:
        m = re.match(r"^    ([\w-]+):(?:\s+(.*))?$", line)
        if m:
            cur = keys[m.group(1)] = [m.group(2)] if m.group(2) else []
        elif cur is not None and re.match(r"^    (- | )", line):
            cur.append(line.strip())
        else:
            return [f"cannot read the {event} trigger at `{line.strip()}`; "
                    "write each key plain, with one `- name` per line under it"]
    problems = []
    for key, value in keys.items():
        found = items(value) if key in ("branches", "types") else []
        if found is None:
            problems.append(f"cannot read `{key}` of the {event} trigger; write one `- name` per line under it")
        elif key == "branches":
            if not covers_main(found):
                problems.append(f"the {event} trigger has `branches` without main")
        elif key == "types":
            problems.extend(f"the {event} trigger has `types` without {t}" for t in DEFAULT_TYPES if t not in found)
        else:
            problems.append(f"the {event} trigger has `{key}`")
    return problems


def read_triggers(value, block):
    """(runs on pull requests, problems) of an `on:` value and the lines under it. A form that
    cannot be read counts as running on pull requests, with a problem."""
    unread = "cannot read the `on:` block; write each event on its own line, indented two spaces"
    names = items(([value] if value else []) + [line.strip() for line in block])
    if names is not None:
        return any(PR_EVENT.fullmatch(n) for n in names), []
    if value:
        return True, [unread]
    events, body = {}, None
    for line in block:
        m = re.match(r"^  ([\w-]+):\s*(.*)$", line)
        if m:
            body = events[m.group(1)] = []
            if m.group(2) not in ("", "{}"):
                body.append(m.group(2))
        elif body is not None and line.startswith("    "):
            body.append(line)
        else:
            return True, [unread]
    pr_events = {e: b for e, b in events.items() if PR_EVENT.fullmatch(e)}
    return bool(pr_events), [p for e, b in pr_events.items() for p in event_problems(e, b)]


def pr_jobs():
    """(workflow, job name) of every job in a workflow that runs on pull requests, and per
    workflow what in its triggers would leave a pull request without the run."""
    jobs, filters = [], {}
    for wf in sorted((ROOT / ".github/workflows").glob("*.y*ml")):
        section, value, block, found = None, "", [], []
        for line in wf.read_text(encoding="utf-8").splitlines():
            code = uncomment(line)
            m = re.match(r"""^['"]?([\w-]+)['"]?\s*:(.*)$""", code)
            if m:
                section = m.group(1)
                if section == "on":
                    value = m.group(2).strip()
            elif section == "on" and code:
                block.append(code)
            elif section == "jobs" and JOB_NAME.match(line):
                found.append((wf.name, scalar(JOB_NAME.match(line).group(1))))
        on_pr, problems = read_triggers(value, block)
        if on_pr:
            jobs.extend(found)
            filters[wf.name] = [f"{wf.name}: {p}" for p in problems]
    return jobs, filters


def steps_of(lines):
    """The steps of a workflow as lists of lines (a step starts at `      - `; a comment line
    stays in its step at any indent)."""
    steps, cur = [], None
    for line in lines:
        if re.match(r"^      - ", line):
            cur = [line]
            steps.append(cur)
        elif cur is not None and (line.startswith("        ") or not uncomment(line)):
            cur.append(line)
        else:
            cur = None
    return steps


def step_key(step, key):
    """The value of `key:` in a step with its continuation lines joined, or None."""
    for i, line in enumerate(step):
        m = re.match(rf"^      (?:- |  ){key}:\s*(.*)$", line)
        if m:
            value = scalar(m.group(1))
            more = itertools.takewhile(lambda l: not l.strip() or l.startswith("         "), step[i + 1:])
            parts = ["" if re.fullmatch(r"[|>][-+\d]*", value) else value, *map(uncomment, more)]
            return " ".join(p.strip() for p in parts if p.strip())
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


def env_values(step, key):
    """The values of the lines `KEY: value` of a step."""
    found = (re.match(rf"^\s+{key}:\s*(.+)$", line) for line in step)
    return [scalar(m.group(1)) for m in found if m]


def check_order(name, resolve, wait, squash_steps, fails):
    """The wait reads the resolved list and is the bare call; every squash step requires that the
    wait step passed, and repeats the check before each attempt."""
    source = re.escape(f"steps.{step_key(resolve, 'id')}.outputs.list")
    for label, step in [("wait", wait), *(("squash", s) for s in squash_steps)]:
        uses = [l for l in step if "REQUIRED_CONTEXTS" in code_of(l)]
        if len(uses) != 1 or not re.fullmatch(
                rf"""\s+REQUIRED_CONTEXTS:\s*(["']?)\$\{{\{{\s*{source}\s*\}}\}}\1""", uncomment(uses[0])):
            fails.append(f"{name}: the {label} step must set REQUIRED_CONTEXTS once, from the `list` output of the resolve step")
    if step_key(wait, "run") != WAIT_CALL:
        fails.append(f"{name}: the wait step's `run` must be exactly `{WAIT_CALL}` (its exit status decides the merge)")
    passed = re.compile(rf"steps\.{re.escape(step_key(wait, 'id') or '<no id>')}\.outcome\s*==\s*'success'")
    for squash in squash_steps:
        cond = step_key(squash, "if")
        terms = [t.strip() for t in cond.split("&&")] if cond else []
        if not any(passed.fullmatch(t) for t in terms):
            fails.append(f"{name}: the squash step's `if` does not require `steps.<wait id>.outcome == 'success'`")
        if not all(TERM.fullmatch(t) for t in terms):
            fails.append(f"{name}: the squash step's `if` may hold only `<value> == '<text>'` terms joined by `&&` "
                         "(no `||`, `!`, function or `${{ }}`); it must run only after the wait passed")
        checks = " ".join(env_values(squash, "PRE_ATTEMPT")).split()
        if WAIT_SCRIPT not in checks:
            fails.append(f"{name}: the squash step must run {WAIT_SCRIPT} before each attempt (PRE_ATTEMPT)")
        if name == "owner-verdict-merge.yml" and VERDICT_SCRIPT not in checks:
            fails.append(f"{name}: the squash step must also run {VERDICT_SCRIPT} before each attempt (PRE_ATTEMPT)")
        if name == "auto-merge-on-label.yml" and checks[-1:] != [LABEL_SCRIPT]:
            fails.append(f"{name}: the squash step must run {LABEL_SCRIPT} as the last check before each attempt (PRE_ATTEMPT)")
        if not env_values(squash, "REPORT_FILE"):
            fails.append(f"{name}: the squash step must set REPORT_FILE, so the PR comment can name why the merge stopped")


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
    for no, line in code:
        if "--admin" in code_of(line):
            fails.append(f"{name}:{no}: contains `--admin`")
        # `gh pr merge` in backticks inside a single-quoted string is text for a reader
        if RAW_MERGE.search(re.sub(r"'[^']*'", lambda m: re.sub(r"`gh pr merge\b[^`]*`", "", m.group()), code_of(line))):
            fails.append(f"{name}:{no}: runs `gh pr merge` itself; merge only with `{MERGE_CALL}`")
        if "gh-merge-pr-with-retry.sh" in code_of(line) and not MERGE_LINE.fullmatch(uncomment(line)):
            fails.append(f"{name}:{no}: names gh-merge-pr-with-retry.sh in another form; "
                         f"write `{MERGE_CALL}` as the whole line")
    lines = text.splitlines()
    perms = merge_job_permissions(lines)
    for scope, pattern in SCOPES:
        if not any(re.match(pattern, line) for line in perms):
            fails.append(f"{name}: the merge job has no `{scope}` permission (wait-required-checks.sh reads it)")
    steps = steps_of(lines)
    resolve, wait = ([s for s in steps if any(call in uncomment(l) for l in s)] for call in (RESOLVE_CALL, WAIT_CALL))
    squash = [s for s in steps if any(MERGE_CALL in code_of(l) for l in s)]
    if not (resolve and wait and squash):
        fails.append(f"{name}: cannot find the resolve, wait and squash steps (a step starts at six spaces and `- `)")
    else:
        check_order(name, resolve[0], wait[0], squash, fails)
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
