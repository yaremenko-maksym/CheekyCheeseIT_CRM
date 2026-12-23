#!/usr/bin/env python3
"""Mutated copies of a workflow, one per pinned line, for wiring guard tests.

  mutate-line.py <workflow.yml> <job> <outdir> LITERAL...

For the i-th LITERAL writes <outdir>/<i>.yml: the workflow with that line,
inside job <job> only, changed to `<key>: x-mutated` (or `x-mutated` when the
line has no `key: `). Exits 2 unless each literal is exactly one line of the
job, so a pin that cannot be broken on its own is caught here.
"""
import pathlib
import re
import sys


def main() -> int:
    src, job, outdir, lits = sys.argv[1], sys.argv[2], pathlib.Path(sys.argv[3]), sys.argv[4:]
    lines = open(src, encoding="utf-8").read().split("\n")
    start = next((i for i, l in enumerate(lines) if re.match(rf"^  {re.escape(job)}:\s*$", l)), None)
    if start is None:
        print(f"no job {job}")
        return 2
    end = next((i for i in range(start + 1, len(lines)) if re.match(r"^ {0,2}[A-Za-z0-9_-]+:", lines[i])), len(lines))
    outdir.mkdir(parents=True, exist_ok=True)
    for n, lit in enumerate(lits, 1):
        hits = [i for i in range(start, end) if lines[i].strip() == lit.strip()]
        if len(hits) != 1:
            print(f"pin {lit!r} is {len(hits)} lines of job {job}, not one")
            return 2
        i = hits[0]
        indent = lines[i][: len(lines[i]) - len(lines[i].lstrip())]
        key, sep, _ = lit.strip().partition(": ")
        copy = list(lines)
        copy[i] = f"{indent}{key}: x-mutated" if sep else f"{indent}x-mutated"
        (outdir / f"{n}.yml").write_text("\n".join(copy), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
