#!/usr/bin/env python3
"""Offline stand-in for the `gh` CLI, for test-check-scheduled-workflows.sh.

Driven by files in $FAKE_GH_DIR. Every call is appended to calls.log.
  run list --workflow F   -> runs-F.json (or []); fail-runs-F makes it fail
  api .../workflows/F     -> wf-F.json; missing file or fail-api-F makes it fail
  issue list              -> issues.json (or []); fail-issues makes it fail
  issue create            -> prints a fake URL, saves --body to created-body.txt
  issue edit/close/comment, label create -> exit 0; fail-write makes them fail
"""
import os
import sys

d = os.environ["FAKE_GH_DIR"]
args = sys.argv[1:]
with open(os.path.join(d, "calls.log"), "a", encoding="utf-8") as log:
    log.write(" ".join(args) + "\n")


def emit(name, fail_marker):
    if os.path.exists(os.path.join(d, fail_marker)):
        sys.stderr.write("HTTP 502: fake gh failure\n")
        sys.exit(1)
    path = os.path.join(d, name)
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            sys.stdout.write(f.read())
    else:
        sys.stdout.write("[]")
    sys.exit(0)


def flag(name):
    return args[args.index(name) + 1] if name in args else ""


if args[:2] == ["run", "list"]:
    wf = flag("--workflow")
    emit(f"runs-{wf}.json", f"fail-runs-{wf}")
if args[:1] == ["api"]:
    wf = args[1].rsplit("/", 1)[-1]
    if not os.path.exists(os.path.join(d, f"wf-{wf}.json")):
        sys.stderr.write("HTTP 404: Not Found\n")
        sys.exit(1)
    emit(f"wf-{wf}.json", f"fail-api-{wf}")
if args[:2] == ["issue", "list"]:
    emit("issues.json", "fail-issues")
if os.path.exists(os.path.join(d, "fail-write")):
    sys.stderr.write("HTTP 403: fake write failure\n")
    sys.exit(1)
if args[:2] == ["issue", "create"]:
    with open(os.path.join(d, "created-body.txt"), "w", encoding="utf-8") as f:
        f.write(flag("--body"))
    print("https://example.invalid/issues/99")
sys.exit(0)
