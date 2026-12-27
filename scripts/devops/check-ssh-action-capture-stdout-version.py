#!/usr/bin/env python3
"""
ssh-action capture_stdout Version Guard — fix/backup-freshness-wiring, 2026-08-04.

Incident this guards against: deploy.yml's "Check backup freshness on VPS (SSH)"
step was written against appleboy/ssh-action's CURRENT docs (`capture_stdout: true`
+ `steps.<id>.outputs.stdout`), but the step's `uses:` pin was left at v1.2.0 — a
version whose `action.yml` has neither the `capture_stdout` input nor ANY `outputs:`
section at all (verified directly against the v1.2.0 tag; the feature was added in
v1.2.1). The result: SSH_OUTCOME=success + SSH_STDOUT="" on every single run, not a
flake — a permanent no-op that made scripts/devops/interpret-backup-freshness.sh
crash under `set -e` before it could ever write a verdict, which in turn made the
alert step (back then gated on `verdict != 'inconclusive'`, which an empty string
satisfies) open a false "backups are broken" alert on every green, fully-healthy
deploy. A second, independently-introduced instance of the exact same mistake
(deploy.yml's "Fetch drop-share-pending-parity DDL summary via SSH" step, PR #443)
was found by this guard's own first real run against origin/main — see that step's
own comment for details.

This is exactly the class of bug the project's own zero-tolerance-for-drift
philosophy exists to catch: a feature written correctly against current docs,
paired with a version pin nothing ever re-checked against that feature's actual
introduction — see scripts/devops/check-prod-ddl-wiring.py and
scripts/devops/check-e2e-shard-coverage.py for the same "wire it or explicitly
acknowledge it, never just silently drift" pattern applied to other incident
classes in this repo.

Verifies that every `appleboy/ssh-action` step in .github/workflows and .github/actions
that sets `capture_stdout: true` is pinned to at least MIN_VERSION (see below).
Steps that do NOT set `capture_stdout: true` are untouched by this guard — bumping
them is unforced regression risk on a real rollout path for zero benefit (see the
"VERSION PIN" comment on the backup-freshness step in deploy.yml).

The steps come from a YAML parser (workflow_yaml.py).

Fails with a clear error listing violations + instructions.

Tests: scripts/devops/tests/test-check-ssh-action-capture-stdout-version.sh —
positive AND negative cases, including a comment claiming the pin was bumped
above a `uses:` line that was not, and the precision cases proving an old pin
that never asks for capture_stdout is NOT flagged (a false positive there would
push someone to bump a version on a live deploy path for no benefit).

Run: python3 scripts/devops/check-ssh-action-capture-stdout-version.py
"""

import os
import re
import sys

from workflow_yaml import read_all, refuse_unreadable

# ---------------------------------------------------------------------------
# Root of the repo — resolve relative to this script location
# ---------------------------------------------------------------------------
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))

# `capture_stdout` / `outputs.stdout` were introduced in appleboy/ssh-action v1.2.1
# (verified directly against the v1.2.0/v1.2.1/v1.2.2/v1.2.3 `action.yml` tags: v1.2.0
# has no `capture_stdout` input and no `outputs:` section at all; v1.2.1 onward has
# both). Any step that sets `capture_stdout: true` below this version is silently
# broken — `outputs.stdout` will always be empty, never an error, so nothing turns
# red on its own.
MIN_VERSION = (1, 2, 1)

# The version is the tag (`@v1.2.3`) or, for a commit SHA pin, the comment behind it
# (`@<40 hex> # v1.2.3`).
SHA_RE = re.compile(r"^[0-9a-f]{40}$")
VERSION_RE = re.compile(r"^v([0-9]+(?:\.[0-9]+){0,2})$")


def parse_version(v):
    parts = [int(p) for p in v.split(".")]
    while len(parts) < 3:
        parts.append(0)
    return tuple(parts[:3])


def format_version(v):
    return ".".join(str(p) for p in v)


def find_violations(steps):
    """[(relpath, line_no, version)] of the steps that set capture_stdout below MIN_VERSION. Any
    value but `false` counts as set: an expression can turn out true."""
    violations = []
    for rel, step in steps:
        label = step.tag_comment if SHA_RE.match(step.version) else step.version
        m = VERSION_RE.match(label or "")
        if not m:
            raise SystemExit(
                "ERROR: {}:{} uses appleboy/ssh-action in a form this guard cannot read.\n"
                "Write `uses: appleboy/ssh-action@<tag>`, or `@<commit SHA> # <tag>`: without\n"
                "the version the step is unchecked, so this is a hard failure.".format(rel, step.line)
            )
        captures = step.inputs.get("capture_stdout", ("",))[0].strip().lower() not in ("", "false")
        if captures and parse_version(m.group(1)) < MIN_VERSION:
            violations.append((rel, step.line, m.group(1)))
    return violations


def main():
    n_files, steps, unreadable = read_all(REPO_ROOT)
    refuse_unreadable(unreadable)

    ssh_steps = [(rel, s) for rel, s in steps if s.action == "appleboy/ssh-action"]
    if not ssh_steps:
        print("ERROR: read 0 appleboy/ssh-action steps in {} files: a scan that finds nothing is not a pass".format(n_files))
        return 1
    all_violations = find_violations(ssh_steps)

    print("ssh-action capture_stdout Version Guard")
    print("  Workflow and action files: {}".format(n_files))
    print("  ssh-action steps read:   {}".format(len(ssh_steps)))
    print("  Minimum version when capture_stdout is used: v{}".format(format_version(MIN_VERSION)))
    print("  Violations found:        {}".format(len(all_violations)))

    if all_violations:
        print()
        print("FAIL: the following appleboy/ssh-action steps set `capture_stdout: true`")
        print("but are pinned below v{} — `capture_stdout`/`outputs.stdout` do not exist".format(format_version(MIN_VERSION)))
        print("on that version's action.yml, so `outputs.stdout` will silently always be")
        print("empty (SSH_OUTCOME=success + SSH_STDOUT=\"\" on every run — not a flake, a")
        print("permanent no-op):")
        for rel_path, line_no, version_str in all_violations:
            print("  {}:{} — pinned @v{}".format(rel_path, line_no, version_str))
        print()
        print("Fix: bump ONLY that step's `uses: appleboy/ssh-action@vX.Y.Z` pin to at")
        print("least v{} (v1.2.3 is the newest tag this repo has verified still carries".format(format_version(MIN_VERSION)))
        print("the feature — see .github/workflows/deploy.yml's 'VERSION PIN' comment on")
        print("the backup-freshness step for the full story and the reasoning for why")
        print("OTHER appleboy/ssh-action steps that do NOT use capture_stdout should stay")
        print("on their existing pin rather than being bumped along with it.")
        return 1

    print()
    print("OK: every appleboy/ssh-action step that relies on capture_stdout/outputs.stdout")
    print("is pinned to a version that actually supports it.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
