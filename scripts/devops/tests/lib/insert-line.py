#!/usr/bin/env python3
"""A copy of a workflow with one line added (or replaced) inside one job.

  insert-line.py <workflow.yml> <job> <out.yml> ANCHOR OFFSET TEXT

ANCHOR is the stripped text of exactly one line of job <job>. TEXT (with its
own indentation) is inserted after the line OFFSET lines below the anchor
(0 = right after it). OFFSET `replace` replaces the anchor line instead.
Exits 2 unless the anchor is exactly one line of the job.
"""
import re
import sys


def main() -> int:
    src, job, out, anchor, offset, text = sys.argv[1:7]
    lines = open(src, encoding="utf-8").read().split("\n")
    start = next((i for i, l in enumerate(lines) if re.match(rf"^  {re.escape(job)}:\s*$", l)), None)
    if start is None:
        print(f"no job {job}")
        return 2
    end = next((i for i in range(start + 1, len(lines)) if re.match(r"^ {0,2}[A-Za-z0-9_-]+:", lines[i])), len(lines))
    hits = [i for i in range(start, end) if lines[i].strip() == anchor.strip()]
    if len(hits) != 1:
        print(f"anchor {anchor!r} is {len(hits)} lines of job {job}, not one")
        return 2
    if offset == "replace":
        lines[hits[0]] = text
    else:
        lines.insert(hits[0] + int(offset) + 1, text)
    with open(out, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines))
    return 0


if __name__ == "__main__":
    sys.exit(main())
