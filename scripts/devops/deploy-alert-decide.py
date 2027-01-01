#!/usr/bin/env python3
"""deploy-alert-decide.py — what deploy-alert.yml does with a finished `Deploy` run.

task-audit-hardening J7. A `Deploy` run ends `cancelled` for two different
reasons, and only one of them is safe to ignore:

  superseded  the next merge started a Deploy run on the same concurrency group. A run
              that had jobs carries the annotation "Canceling since a higher priority
              waiting request for <group> exists". A run replaced while it still waited
              has no job and no annotation: there the proof is another run of the same
              workflow and branch (a run from another branch has its own group) that
              started while this one waited.
  timed out   a job hit its own `timeout-minutes`. The job ends `cancelled`, the
              run ends `cancelled`, and a job annotation says "The job has exceeded
              the maximum execution time of <N>". Measured in run 51371263528.

Verdict (written to $GITHUB_OUTPUT when set, always printed):

  result=success  the run succeeded (closes an open alert)
  result=failure  the run failed or timed out, a job failed or timed out, or the run was
                  cancelled for a reason this script cannot prove is supersession
                  (a manual cancel, an unreadable job list or annotation): in doubt
                  it alerts
  result=skip     cancelled, the annotation (or, with no jobs, the newer run) proves
                  supersession on GROUP, and no job failed or timed out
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


def replaced_while_waiting(repo, run_id):
    """Did another run of the workflow on the same branch start while this one waited? A reason string when a read failed."""
    try:
        me = gh_api(f"repos/{repo}/actions/runs/{run_id}")
        runs = gh_api(f"repos/{repo}/actions/workflows/{me['workflow_id']}/runs?per_page=100")["workflow_runs"]
        # UTC ISO timestamps: string order is time order. They have one-second steps, so the id breaks a tie.
        start = (me["run_started_at"], me["id"])
        return any(start < (r["run_started_at"], r["id"]) and r["run_started_at"] <= me["updated_at"]
                   for r in runs if r["head_branch"] == me["head_branch"])
    except (RuntimeError, ValueError, KeyError, TypeError, AttributeError) as e:
        return str(e)


def decide(conclusion, group, jobs, replaced=False):
    """(result, failed_legs, reason). `jobs` is read_jobs() output, `replaced` replaced_while_waiting() output."""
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
    if not jobs and replaced is True:
        return "skip", "", f"Deploy cancelled while it waited: replaced on {group} by a newer run"
    return ("failure", "Deploy cancelled, not superseded by a newer run (manual cancel or unknown cause)",
            "Deploy cancelled with no proof of supersession: alerting")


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
    replaced = conclusion == "cancelled" and jobs == [] and replaced_while_waiting(env["REPO"], env["RUN_ID"])
    result, legs, reason = decide(conclusion, env["GROUP"], jobs, replaced)
    legs = legs.replace("\r", " ").replace("\n", " ")  # one GITHUB_OUTPUT line per key
    for problem in (jobs, replaced):
        if isinstance(problem, str):
            print(f"::warning::deploy-alert-decide: {problem}")
    print(f"deploy-alert-decide: result={result} legs={legs or '-'}: {reason}")
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a", encoding="utf-8") as f:
            f.write(f"result={result}\nfailed_legs={legs}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
