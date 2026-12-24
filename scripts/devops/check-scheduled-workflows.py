#!/usr/bin/env python3
"""check-scheduled-workflows.py — one alert issue per unhealthy scheduled workflow.

task-audit-hardening F5. Every `.github/workflows/*.yml` with a `schedule:`
trigger is checked against its scheduled runs on GitHub:

  red          the newest conclusive run is red (failure / timed_out /
               startup_failure) and the red streak began more than 2 days ago
  not running  the workflow is disabled; or its newest scheduled run, or its
               newest conclusive (success or red) run, is older than its cron
               interval plus 2 days (with no such run, its creation is)
  healthy      a conclusive run inside that limit and no red streak older than
               2 days; a younger red streak began after a green run
  no verdict   no conclusive run, on a workflow younger than that limit

Cancelled / skipped / neutral / unfinished runs are neither red nor green. An
open issue whose workflow is no longer scheduled is closed.

An unhealthy workflow gets one open issue in ALERT_REPO (stable title, edited in
place only when its body changed); a healthy one has its open issue closed. The
body is metadata only: ALERT_REPO may be the public fallback channel.

Env: REPO (runs source), ALERT_REPO (issue target), READ_TOKEN (optional: token
for the run reads; issue calls use GH_TOKEN). TEST-ONLY: NOW_EPOCH, GH_CMD.

Dry run (verdicts printed, no issue read or written): `--dry-run`, or outside
GitHub Actions (GITHUB_ACTIONS is not `true`), or with no ALERT_REPO. Inside
Actions a missing ALERT_REPO still exits 2, after the verdicts.

Exit: 0 = every workflow judged and every issue call done (unhealthy workflows
are reported through issues, not through this exit code); 2 = a GitHub call
failed, no scheduled workflow was found, or ALERT_REPO is missing in Actions. A workflow whose read failed has its
issue left untouched: a failed read never closes or rewrites an alert.
"""
import calendar
import json
import os
import re
import shlex
import subprocess
import sys
import time

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
WORKFLOWS_DIR = os.path.join(REPO_ROOT, ".github", "workflows")
GRACE = 2 * 86400
RUN_LIMIT = 200
RED = {"failure", "timed_out", "startup_failure"}
LABEL = "scheduled-workflow-health"
TITLE = "Scheduled workflow unhealthy: {}"

SCHEDULE_RE = re.compile(r"^(\s*)schedule:(.*)$")
CRON_RE = re.compile(r"""^\s*-\s*cron:\s*(['"]?)([^'"#]+?)\1\s*(?:#.*)?$""")


def discover():
    """({file: [cron, ...]}, [files whose schedule: key gave no cron])."""
    found, unparsed = {}, []
    for name in sorted(os.listdir(WORKFLOWS_DIR)):
        if not name.endswith((".yml", ".yaml")):
            continue
        with open(os.path.join(WORKFLOWS_DIR, name), encoding="utf-8") as f:
            lines = f.read().splitlines()
        crons, indent, has_key = [], None, False
        for line in lines:
            m = SCHEDULE_RE.match(line)
            if m:
                has_key, indent = True, len(m.group(1))
                continue
            if indent is None or not line.strip() or line.lstrip().startswith("#"):
                continue
            if len(line) - len(line.lstrip()) <= indent and not line.lstrip().startswith("-"):
                indent = None
                continue
            c = CRON_RE.match(line)
            if c:
                crons.append(c.group(2))
        if crons:
            found[name] = crons
        elif has_key:
            unparsed.append(name)
    return found, unparsed


def interval(cron):
    """Upper bound, in seconds, of the gap between two fires of one cron."""
    _minute, hour, dom, month, dow = cron.split()[:5]
    if month != "*":
        return 366 * 86400
    if dom != "*":
        return 31 * 86400
    if dow != "*":
        return 7 * 86400
    if hour != "*":
        return 86400
    return 3600


def epoch(ts):
    return calendar.timegm(time.strptime(ts.replace("Z", "")[:19], "%Y-%m-%dT%H:%M:%S"))


GH = shlex.split(os.environ.get("GH_CMD", "gh"))


def gh(args, token=None):
    env = dict(os.environ)
    if token:
        env["GH_TOKEN"] = token
    p = subprocess.run(GH + args, capture_output=True, text=True, encoding="utf-8", env=env)
    if p.returncode != 0:
        raise RuntimeError(f"gh {' '.join(args[:2])} failed ({p.returncode}): {p.stderr.strip()[:300]}")
    return p.stdout


def judge(name, crons, meta, runs, now):
    """(verdict, summary line, issue body or None)."""
    path = f".github/workflows/{name}"
    every = min(interval(c) for c in crons)
    newest = runs[0] if runs else None
    if meta.get("state") != "active":
        reason = f"workflow state is {meta.get('state')}"
    elif newest and now - epoch(newest["createdAt"]) > every + GRACE:
        reason = f"newest scheduled run {newest['createdAt']}"
    elif not newest and now - epoch(meta["created_at"]) > every + GRACE:
        reason = f"no scheduled run in the last {RUN_LIMIT}"
    elif not newest:
        return "unknown", f"{name}: too new to judge (created {meta['created_at']}, no scheduled run yet)", None
    else:
        reason = None
    if reason:
        last = f"{newest['url']} ({newest['createdAt']}, {newest.get('conclusion') or newest.get('status')})" if newest else "none"
        body = (
            f"`{path}` is not running on schedule.\n\n"
            f"- Reason: {reason}\n"
            f"- Expected a scheduled run at least every {every // 3600} h\n"
            f"- Newest scheduled run: {last}\n\n"
            "Closed automatically once the workflow is green again."
        )
        return "unhealthy", f"{name}: not running ({reason})", body

    conclusive = [r for r in runs if r.get("status") == "completed" and (r.get("conclusion") in RED or r.get("conclusion") == "success")]
    streak = []
    for r in conclusive:
        if r["conclusion"] == "success":
            break
        streak.append(r)
    if not streak or now - epoch(streak[-1]["createdAt"]) <= GRACE:
        # SR-M-1: cancelled / skipped runs on top of an old success are not green.
        last_done = conclusive[0] if conclusive else None
        since = last_done["createdAt"] if last_done else meta["created_at"]
        if now - epoch(since) <= every + GRACE:
            if last_done:
                return "healthy", f"{name}: healthy", None
            return "unknown", f"{name}: no verdict (no conclusive scheduled run in the last {len(runs)})", None
        done = f"{last_done['url']} ({last_done['createdAt']}, {last_done['conclusion']})" if last_done else f"none in the last {len(runs)}"
        reason = f"no scheduled run finished with success or failure since {since}"
        body = (
            f"`{path}` is not running on schedule.\n\n"
            f"- Reason: {reason}\n"
            f"- Expected a scheduled run at least every {every // 3600} h\n"
            f"- Newest conclusive scheduled run: {done}\n"
            f"- Newest scheduled run: {newest['url']} ({newest['createdAt']}, {newest.get('conclusion') or newest.get('status')})\n\n"
            "Closed automatically once the workflow is green again."
        )
        return "unhealthy", f"{name}: not running ({reason})", body
    first = streak[-1]
    # shortcut: a streak filling the whole fetched window is reported from its oldest fetched run.
    body = (
        f"`{path}` has been red for more than 2 days.\n\n"
        f"- First red run: {first['url']} ({first['createdAt']})\n"
        f"- Red runs since then: {len(streak)}\n"
        f"- Newest red run: {streak[0]['url']} ({streak[0]['createdAt']}, {streak[0]['conclusion']})\n\n"
        "Closed automatically once the workflow is green again."
    )
    return "unhealthy", f"{name}: red since {first['createdAt']} (first red run {first['url']})", body


def main(argv):
    if any(a != "--dry-run" for a in argv):
        print("::error::check-scheduled-workflows: usage: check-scheduled-workflows.py [--dry-run]")
        return 2
    repo, alert_repo = os.environ.get("REPO", ""), os.environ.get("ALERT_REPO", "")
    if not repo:
        print("::error::check-scheduled-workflows: REPO is required")
        return 2
    in_actions = os.environ.get("GITHUB_ACTIONS") == "true"
    # The reason for a print-only run, or None when issues are written.
    if argv:
        dry = "--dry-run"
    elif not in_actions:
        dry = "outside GitHub Actions"
    elif not alert_repo:
        dry = "no ALERT_REPO"
    else:
        dry = None
    read_token = os.environ.get("READ_TOKEN") or None
    now = int(os.environ.get("NOW_EPOCH") or time.time())
    workflows, unparsed = discover()
    for name in unparsed:
        print(f"::error::check-scheduled-workflows: {name} has a schedule: key but no cron this check can read; it is not monitored")
    if not workflows and not unparsed:
        print(f"::error::check-scheduled-workflows: no workflow with schedule: under {WORKFLOWS_DIR}")
        return 2

    failed = bool(unparsed)
    verdicts = {}
    for name, crons in workflows.items():
        try:
            meta = json.loads(gh(["api", f"repos/{repo}/actions/workflows/{name}"], read_token))
            runs = json.loads(gh(["run", "list", "--repo", repo, "--workflow", name, "--event", "schedule",
                                  "--limit", str(RUN_LIMIT), "--json", "databaseId,status,conclusion,createdAt,url"], read_token))
        except (RuntimeError, ValueError) as e:
            print(f"::error::check-scheduled-workflows: {name}: cannot read its runs, its issue is left as it is: {e}")
            failed = True
            continue
        runs.sort(key=lambda r: r["createdAt"], reverse=True)
        verdict, line, body = judge(name, crons, meta, runs, now)
        print(line)
        green = next((r["url"] for r in runs if r.get("conclusion") == "success"), "")
        verdicts[name] = (verdict, body, green)

    if dry:
        print(f"dry run ({dry}): no issue was read or written")
        if in_actions and not alert_repo:
            print("::error::check-scheduled-workflows: ALERT_REPO is required in GitHub Actions")
            return 2
        return 2 if failed else 0

    try:
        issues = json.loads(gh(["issue", "list", "--repo", alert_repo, "--label", LABEL, "--state", "open",
                                "--limit", "100", "--json", "number,title,body"]))
    except (RuntimeError, ValueError) as e:
        print(f"::error::check-scheduled-workflows: cannot list open alert issues in the alert repo, no issue was changed: {e}")
        return 2
    open_by_title = {i["title"]: i for i in issues}

    if any(v == "unhealthy" for v, _, _ in verdicts.values()):
        # Best effort, the one call allowed to fail: without label-create rights the
        # label must already exist (it is declared in .github/labels.yml), and
        # issue create below fails loudly if it does not.
        try:
            gh(["label", "create", LABEL, "--repo", alert_repo, "--color", "b60205",
                "--description", "Scheduled workflow red for more than 2 days or not running"])
        except RuntimeError:
            pass

    for name, (verdict, body, green_url) in verdicts.items():
        title = TITLE.format(name)
        issue = open_by_title.get(title)
        try:
            if verdict == "unhealthy" and not issue:
                gh(["issue", "create", "--repo", alert_repo, "--title", title, "--label", LABEL, "--body", body])
                print(f"opened issue for {name}")
            elif verdict == "unhealthy" and issue["body"].strip() != body.strip():
                gh(["issue", "edit", str(issue["number"]), "--repo", alert_repo, "--body", body])
                print(f"updated issue #{issue['number']} for {name}")
            elif verdict == "unhealthy":
                print(f"issue #{issue['number']} for {name} unchanged")
            elif verdict == "healthy" and issue:
                gh(["issue", "close", str(issue["number"]), "--repo", alert_repo,
                    "--comment", f"`.github/workflows/{name}` is green again: {green_url}"])
                print(f"closed issue #{issue['number']} for {name}")
        except RuntimeError as e:
            print(f"::error::check-scheduled-workflows: {name}: issue update failed: {e}")
            failed = True

    # An issue whose workflow file is gone or no longer has a schedule: key. A
    # workflow whose read failed is still discovered, so its issue stays.
    prefix = TITLE.format("")
    known = set(workflows) | set(unparsed)
    for title, issue in open_by_title.items():
        name = title[len(prefix):]
        if not title.startswith(prefix) or name in known:
            continue
        try:
            gh(["issue", "close", str(issue["number"]), "--repo", alert_repo,
                "--comment", f"`.github/workflows/{name}` is no longer scheduled: closed by check-scheduled-workflows.py."])
            print(f"closed issue #{issue['number']} for {name} (no longer scheduled)")
        except RuntimeError as e:
            print(f"::error::check-scheduled-workflows: {name}: issue close failed: {e}")
            failed = True
    return 2 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
