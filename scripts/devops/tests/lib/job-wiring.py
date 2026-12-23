#!/usr/bin/env python3
"""Wiring assertions on a GitHub Actions workflow, for guard tests.

  job-wiring.py <workflow.yml> --anchor RE [--require RE]... [--forbid RE]...
                [--top-require RE]... [--step-require 'STEP_RE::RE']...
                [--require-line LITERAL]...

Splits the file into jobs (keys indented two spaces under `jobs:`), drops
comment lines, and picks the job whose text matches --anchor (the step that
must not disappear). Fails when no job matches, when a --require does not
match that job, when a --forbid does, or when a --top-require does not match
the text before `jobs:` (triggers, concurrency), or when the first step
(`      - ` item) of that job matching STEP_RE lacks RE. Regexes are MULTILINE.
--require-line pins a whole line verbatim (leading/trailing blanks ignored) and
fails unless it occurs exactly once in the job, so changing or duplicating the
line is caught, not only deleting it.
A text check, not a YAML parser: enough to fail when a step or a guard
condition is deleted, which is what a wiring test is for.
"""
import argparse
import re
import sys


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("workflow")
    ap.add_argument("--anchor", required=True)
    ap.add_argument("--require", action="append", default=[])
    ap.add_argument("--forbid", action="append", default=[])
    ap.add_argument("--top-require", action="append", default=[])
    ap.add_argument("--step-require", action="append", default=[])
    ap.add_argument("--require-line", action="append", default=[])
    a = ap.parse_args()
    try:
        lines = open(a.workflow, encoding="utf-8").read().splitlines()
    except OSError as e:
        print(f"FAIL: cannot read {a.workflow}: {e}")
        return 1
    lines = [l for l in lines if not l.lstrip().startswith("#")]
    top, jobs, cur, in_jobs = [], {}, None, False
    for line in lines:
        if re.match(r"^jobs:\s*$", line):
            in_jobs = True
            continue
        if not in_jobs:
            top.append(line)
            continue
        m = re.match(r"^  ([A-Za-z0-9_-]+):\s*$", line)
        if m:
            cur = m.group(1)
            jobs[cur] = []
            continue
        if cur is not None:
            jobs[cur].append(line)
    flags = re.MULTILINE
    top_text = "\n".join(top)
    bad = 0
    for rx in a.top_require:
        if not re.search(rx, top_text, flags):
            print(f"FAIL: workflow triggers/top level lack /{rx}/")
            bad += 1
    hits = [(n, "\n".join(b)) for n, b in jobs.items() if re.search(a.anchor, "\n".join(b), flags)]
    if not hits:
        print(f"FAIL: no job runs /{a.anchor}/")
        return 1
    name, text = hits[0]
    for rx in a.require:
        if not re.search(rx, text, flags):
            print(f"FAIL: job '{name}' lacks /{rx}/")
            bad += 1
    for lit in a.require_line:
        n = len(re.findall(r"(?m)^[ \t]*" + re.escape(lit.strip()) + r"[ \t]*$", text))
        if n != 1:
            print(f"FAIL: job '{name}' has line {lit.strip()!r} {n} times, not once")
            bad += 1
    steps = re.split(r"(?m)^(?=      - )", text)
    for pair in a.step_require:
        step_rx, _, rx = pair.partition("::")
        step = next((st for st in steps if re.search(step_rx, st, flags)), None)
        if step is None:
            print(f"FAIL: job '{name}' has no step /{step_rx}/")
            bad += 1
        elif not re.search(rx, step, flags):
            print(f"FAIL: step /{step_rx}/ of job '{name}' lacks /{rx}/")
            bad += 1
    for rx in a.forbid:
        if re.search(rx, text, flags):
            print(f"FAIL: job '{name}' must not contain /{rx}/")
            bad += 1
    if bad:
        return 1
    print(f"OK: job '{name}' wired")
    return 0


if __name__ == "__main__":
    sys.exit(main())
