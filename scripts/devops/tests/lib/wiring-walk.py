#!/usr/bin/env python3
"""Every line of a job is guarded, or allow-listed with a reason.

  wiring-walk.py <workflow.yml> <job> <allow-list> -- <job-wiring.py options>

For each non-blank, non-comment line of job <job> (its key line included),
builds two copies of the workflow: one without that line, one with the line
changed to `<key>: x-mutated` (or `x-mutated`). Each copy must fail the
job-wiring check given after `--`, unless the line is on the allow-list.
Also fails when the real file is not wired, when an allow-list entry is not a
line of the job, or when every copy of an allow-listed line already fails
(the entry is not needed). One process, no subprocess per line.

Allow-list format: `why: <reason>` starts an entry; each following line is one
job line it covers (compared with blanks stripped). `#` lines are comments.
"""
import importlib.util
import pathlib
import re
import sys

sys.dont_write_bytecode = True  # no __pycache__ beside the tests


def load_wiring():
    path = pathlib.Path(__file__).with_name("job-wiring.py")
    spec = importlib.util.spec_from_file_location("job_wiring", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def read_allow(path: str) -> dict:
    allow, why = {}, None
    for raw in open(path, encoding="utf-8").read().splitlines():
        if not raw.strip() or raw.lstrip().startswith("#"):
            continue
        if raw.startswith("why: "):
            why = raw[5:].strip()
            continue
        if why is None:
            raise SystemExit(f"allow-list line before any 'why:': {raw!r}")
        allow[raw.strip()] = why
    return allow


def mutate(line: str) -> str:
    indent = line[: len(line) - len(line.lstrip())]
    key, sep, _ = line.strip().partition(": ")
    return f"{indent}{key}: x-mutated" if sep else f"{indent}x-mutated"


def main() -> int:
    if len(sys.argv) < 5 or sys.argv[4] != "--":
        print(__doc__)
        return 2
    src, job, allow_path, argv = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[5:]
    wiring = load_wiring()
    text = open(src, encoding="utf-8").read()
    allow = read_allow(allow_path)
    _, fails = wiring.check(text, argv)
    if fails:
        print("FAIL: the real workflow is not wired:", *fails, sep="\n  ")
        return 1
    lines = text.split("\n")
    start = next((i for i, l in enumerate(lines) if re.match(rf"^  {re.escape(job)}:\s*$", l)), None)
    if start is None:
        print(f"FAIL: no job {job}")
        return 1
    end = next((i for i in range(start + 1, len(lines)) if re.match(r"^ {0,2}[A-Za-z0-9_-]+:", lines[i])), len(lines))
    bad, walked, green_by_lit = 0, 0, {}
    for i in range(start, end):
        line = lines[i]
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        walked += 1
        lit = line.strip()
        for mode, copy in (("deleted", lines[:i] + lines[i + 1:]),
                           ("changed", lines[:i] + [mutate(line)] + lines[i + 1:])):
            _, f = wiring.check("\n".join(copy), argv)
            if f:
                continue
            green_by_lit.setdefault(lit, []).append(mode)
            if lit not in allow:
                print(f"FAIL: line {i + 1} {mode} keeps the guard green and is not allow-listed: {lit}")
                bad += 1
    job_lits = {lines[i].strip() for i in range(start, end)}
    for lit in allow:
        if lit not in job_lits:
            print(f"FAIL: allow-list entry is not a line of job {job}: {lit}")
            bad += 1
        elif lit not in green_by_lit:
            print(f"FAIL: allow-list entry is guarded already, remove it: {lit}")
            bad += 1
    if bad:
        return 1
    print(f"OK: {walked} lines of job {job} walked; {len(allow)} allow-listed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
