#!/usr/bin/env python3
"""deploy-alert-decide.py — what deploy-alert.yml does with a finished `Deploy` run.

task-audit-hardening J7. A `Deploy` run ends `cancelled` for two different
reasons, and only one of them is safe to ignore:

  superseded  the next merge started a Deploy run on the same concurrency group
              (`cancel-in-progress`). A job annotation says
              "Canceling since a higher priority waiting request for <group> exists".
  timed out   a job hit its own `timeout-minutes`. The job ends `cancelled`, the
              run ends `cancelled`, and a job annotation says "The job has exceeded
              the maximum execution time of <N>". Measured in run 51371263528.

Verdict (written to $GITHUB_OUTPUT when set, always printed):

  result=success  the run succeeded (closes an open alert)
  result=failure  the run failed or timed out, a job failed or timed out, or the run was
                  cancelled for a reason this script cannot prove is supersession
                  (a manual cancel, an unreadable job list or annotation): in doubt
                  it alerts
  result=skip     cancelled, and the annotation proves supersession on GROUP, and
                  no job failed or timed out
  failed_legs     the failed jobs, and each timed-out job as "<name> (timed out)"

Env: RUN_CONCLUSION, RUN_ID, REPO, GROUP (the Deploy concurrency group),
GH_TOKEN for `gh`. TEST-ONLY: GH_CMD. Exit 0 with a verdict; 2 on a missing env
value or an unknown conclusion (the workflow then fails loudly).
"""
import json
import os
import shlex
import subprocess
import sys

TIMEOUT_MARK = "has exceeded the maximum execution time"
SUPERSEDED = "Canceling since a higher priority waiting request for {} exists"
UNHAPPY = ("failure", "cancelled", "timed_out")


def gh_api(path):
    cmd = shlex.split(os.environ.get("GH_CMD") or "gh") + ["api", path]
    out = subprocess.run(cmd, capture_output=True, text=True)
    if out.returncode != 0:
        raise RuntimeError(f"gh api {path}: exit {out.returncode}: {out.stderr.strip()[:300]}")
    return json.loads(out.stdout)


def read_jobs(repo, run_id):
    """[(name, conclusion, [annotation messages])], or a reason string when a read failed."""
    try:
        jobs = gh_api(f"repos/{repo}/actions/runs/{run_id}/jobs?per_page=100")["jobs"]
        out = []
        for j in jobs:
            msgs = []
            if j.get("conclusion") in UNHAPPY:
                msgs = [a.get("message") or "" for a in gh_api(f"repos/{repo}/check-runs/{j['id']}/annotations?per_page=100")]
            name = j.get("name") or "?"
            if not all(isinstance(x, str) for x in [name, *msgs]):
                raise TypeError("a job name or annotation message is not a string")
            out.append((name, j.get("conclusion"), msgs))
        return out
    except (RuntimeError, ValueError, KeyError, TypeError, AttributeError) as e:  # AttributeError: an item is not an object
        return str(e)


def decide(conclusion, group, jobs):
    """(result, failed_legs, reason). `jobs` is read_jobs() output."""
    if conclusion == "success":
        return "success", "", "Deploy succeeded"
    if isinstance(jobs, str):
        return "failure", "deploy", f"Deploy {conclusion}; job list unreadable, alerting: {jobs}"
    timed = [n for n, c, m in jobs if c == "timed_out" or any(TIMEOUT_MARK in x for x in m)]
    failed = [n for n, c, m in jobs if c == "failure" and n not in timed]
    legs = ", ".join(failed + [f"{n} (timed out)" for n in timed])
    if conclusion in ("failure", "timed_out") or timed or failed:  # a failed job alerts even in a superseded run
        return "failure", legs or "deploy", f"Deploy {conclusion}: {legs or 'no failed job named'}"
    mark = SUPERSEDED.format(group)
    if any(x.startswith(mark) for _, _, m in jobs for x in m):
        return "skip", "", f"Deploy cancelled: superseded on {group} (annotation)"
    return ("failure", "Deploy cancelled, not superseded by a newer run (manual cancel or unknown cause)",
            "Deploy cancelled with no supersession annotation: alerting")


def main():
    env = {k: os.environ.get(k, "") for k in ("RUN_CONCLUSION", "RUN_ID", "REPO", "GROUP")}
    missing = [k for k, v in env.items() if not v]
    if missing:
        print(f"::error::deploy-alert-decide: missing {', '.join(missing)}")
        return 2
    conclusion = env["RUN_CONCLUSION"]
    if conclusion not in ("success",) + UNHAPPY:
        print(f"::error::deploy-alert-decide: conclusion {conclusion!r} is not handled")
        return 2
    jobs = [] if conclusion == "success" else read_jobs(env["REPO"], env["RUN_ID"])
    result, legs, reason = decide(conclusion, env["GROUP"], jobs)
    legs = legs.replace("\r", " ").replace("\n", " ")  # one GITHUB_OUTPUT line per key
    if isinstance(jobs, str):
        print(f"::warning::deploy-alert-decide: {jobs}")
    print(f"deploy-alert-decide: result={result} legs={legs or '-'}: {reason}")
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a", encoding="utf-8") as f:
            f.write(f"result={result}\nfailed_legs={legs}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
