#!/usr/bin/env python3
"""Wiring assertions on a GitHub Actions workflow, for guard tests.

  job-wiring.py <workflow.yml> --anchor RE [--job NAME] [--require RE]...
                [--forbid RE]... [--top-require RE]... [--top-forbid RE]...
                [--step-require 'STEP_RE::RE']... [--require-line LITERAL]...
                [--line-count 'N::LITERAL']... [--count 'N::RE']...
                [--raw-forbid RE]...

Splits the file into jobs (keys indented two spaces under `jobs:`), drops
comment lines, and picks the job whose text matches --anchor (the step that
must not disappear). Fails when no job matches, when that job is not named
--job, when a --require does not match that job, when a --forbid does, or when
a --top-require does not match the top level (triggers, concurrency, and any
top-level key, before or after `jobs:`), when a --top-forbid does, or when the first step (`      - ` item) of that job matching
STEP_RE lacks RE. Regexes are MULTILINE.
--require-line pins a whole line verbatim (leading/trailing blanks ignored) and
fails unless it occurs exactly once in the job, so changing or duplicating the
line is caught, not only deleting it. --line-count does the same for a line
that must occur exactly N times; --count counts the lines matching RE.
--raw-forbid works like --forbid on the same job with its comment lines kept:
inside a multi-line quoted shell string a line starting with `#` is data, and
the shell runs what follows the closing quote. Only --raw-forbid sees those
lines; job boundaries and every other option are unchanged.
A text check, not a YAML parser: enough to fail when a step or a guard
condition is deleted, which is what a wiring test is for.
check(text, argv) is the same check on workflow text, for wiring-walk.py.
"""
import argparse
import re
import sys


def parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser()
    ap.add_argument("--anchor", required=True)
    ap.add_argument("--job")
    ap.add_argument("--require", action="append", default=[])
    ap.add_argument("--forbid", action="append", default=[])
    ap.add_argument("--top-require", action="append", default=[])
    ap.add_argument("--top-forbid", action="append", default=[])
    ap.add_argument("--step-require", action="append", default=[])
    ap.add_argument("--require-line", action="append", default=[])
    ap.add_argument("--line-count", action="append", default=[])
    ap.add_argument("--count", action="append", default=[])
    ap.add_argument("--raw-forbid", action="append", default=[])
    return ap


def line_rx(lit: str) -> str:
    return r"(?m)^[ \t]*" + re.escape(lit.strip()) + r"[ \t]*$"


def check(workflow_text: str, argv: list) -> tuple:
    """Returns (job name or None, failure lines); no failure lines means wired."""
    a = parser().parse_args(argv)
    top, jobs, raw, cur, in_jobs = [], {}, {}, None, False
    for line in workflow_text.splitlines():
        if line.lstrip().startswith("#"):
            if in_jobs and cur is not None:
                raw[cur].append(line)  # comment lines: seen only by --raw-forbid
            continue
        if re.match(r"^jobs:\s*$", line):
            in_jobs = True
            continue
        if in_jobs and re.match(r"^[^\s-]", line):
            in_jobs, cur = False, None  # a top-level key after the jobs block
        if not in_jobs:
            top.append(line)
            continue
        m = re.match(r"^  ([A-Za-z0-9_-]+):\s*$", line)
        if m:
            cur = m.group(1)
            jobs[cur], raw[cur] = [], []
            continue
        if cur is not None:
            jobs[cur].append(line)
            raw[cur].append(line)
    flags = re.MULTILINE
    top_text = "\n".join(top)
    fails = []
    for rx in a.top_require:
        if not re.search(rx, top_text, flags):
            fails.append(f"FAIL: workflow triggers/top level lack /{rx}/")
    for rx in a.top_forbid:
        if re.search(rx, top_text, flags):
            fails.append(f"FAIL: workflow top level must not contain /{rx}/")
    hits = [(n, "\n".join(b)) for n, b in jobs.items() if re.search(a.anchor, "\n".join(b), flags)]
    if not hits:
        return None, fails + [f"FAIL: no job runs /{a.anchor}/"]
    name, text = hits[0]
    if a.job is not None and name != a.job:
        fails.append(f"FAIL: the anchored job is '{name}', not '{a.job}'")
    for rx in a.require:
        if not re.search(rx, text, flags):
            fails.append(f"FAIL: job '{name}' lacks /{rx}/")
    pins = [(1, lit) for lit in a.require_line]
    for pair in a.line_count:
        n, _, lit = pair.partition("::")
        pins.append((int(n), lit))
    for want, lit in pins:
        n = len(re.findall(line_rx(lit), text))
        if n != want:
            fails.append(f"FAIL: job '{name}' has line {lit.strip()!r} {n} times, not {want}")
    for pair in a.count:
        want, _, rx = pair.partition("::")
        n = len(re.findall(rx, text, flags))
        if n != int(want):
            fails.append(f"FAIL: job '{name}' has {n} lines matching /{rx}/, not {want}")
    steps = re.split(r"(?m)^(?=      - )", text)
    for pair in a.step_require:
        step_rx, _, rx = pair.partition("::")
        step = next((st for st in steps if re.search(step_rx, st, flags)), None)
        if step is None:
            fails.append(f"FAIL: job '{name}' has no step /{step_rx}/")
        elif not re.search(rx, step, flags):
            fails.append(f"FAIL: step /{step_rx}/ of job '{name}' lacks /{rx}/")
    for rx in a.forbid:
        if re.search(rx, text, flags):
            fails.append(f"FAIL: job '{name}' must not contain /{rx}/")
    raw_text = "\n".join(raw[name])
    for rx in a.raw_forbid:
        if re.search(rx, raw_text, flags):
            fails.append(f"FAIL: job '{name}' with comment lines kept must not contain /{rx}/")
    return name, fails


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: job-wiring.py <workflow.yml> --anchor RE ...")
        return 2
    path = sys.argv[1]
    try:
        text = open(path, encoding="utf-8").read()
    except OSError as e:
        print(f"FAIL: cannot read {path}: {e}")
        return 1
    name, fails = check(text, sys.argv[2:])
    for f in fails:
        print(f)
    if fails:
        return 1
    print(f"OK: job '{name}' wired")
    return 0


if __name__ == "__main__":
    sys.exit(main())
