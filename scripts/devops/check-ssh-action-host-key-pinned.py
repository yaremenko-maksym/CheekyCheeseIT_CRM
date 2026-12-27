#!/usr/bin/env python3
"""
appleboy ssh/scp Host-Key Pinning Guard — task-hostkey-rollout, 2026-10-20.

What this guards. Every `appleboy/ssh-action` / `appleboy/scp-action` step connects
to the production VPS. Without the `fingerprint:` input, easyssh-proxy (the Go SSH
library under both) falls back to `ssh.InsecureIgnoreHostKey()` — the connection
works, the deploy is green, and the VPS identity is never checked. A step that
simply forgets the input looks exactly like a step that has it. The pilot
("Write .env.production via SSH" in deploy.yml) pinned the host key and was proven
by a green production deploy; this guard keeps the rollout from decaying one new
step at a time.

Three states per (action, commit SHA), enumerated in the two tables below. Keys are the
40-hex commit SHA a step is pinned to (backlog 258: a tag is mutable, a SHA is not); each
entry carries the human tag it resolves to (`git ls-remote`, peeled) as a label. A step
must be written `uses: appleboy/<action>@<40-hex sha> # <tag>`:
  * a ref that is not a 40-hex SHA (a tag, a branch, an expression) FAILS;
  * a SHA in neither table FAILS (unknown: add it with the tag it resolves to);
  * the trailing `# <tag>` comment is required and its first word must equal the table's
    tag for that SHA — a stale comment lies to a reviewer about what runs.

  PINNING_SUPPORTED  the version's action.yml declares `fingerprint` AND the binary
                     it runs enforces it (checked at the pinned tag, not at latest
                     docs). A step on such a version MUST carry a literal fingerprint.
  PINNING_EXEMPT     the version cannot pin. Listed WITH a reason, so an exemption
                     is something a person can enumerate and challenge. Such a step
                     must NOT carry `fingerprint:` — an input the action does not
                     declare is silently ignored, which would make the diff look
                     pinned while verifying nothing (strictly worse than an honest
                     unpinned step, because nobody believes the latter is protected).
  (unclassified)     any other appleboy action or SHA. FAILS: someone bumped a pin or
                     added an action and must decide which table it belongs in by
                     reading that version's action.yml — never by assumption.

DISCOVERY FAILS CLOSED. A guard whose silence can mean "I could not parse that" is
indistinguishable from one that checked and found nothing. The steps come from a YAML parser
(workflow_yaml.py), so every way to write a step is read alike. Beyond that:
  * a use of appleboy that is not `uses: appleboy/<action>@<version>` with a plain `with:` map
    (`docker://appleboy/...`, an `image:`, a script or a variable with the image) is itself a violation;
  * the owner is matched case-insensitively (GitHub resolves `Appleboy/...` to the same
    action) and normalised to lower case, so it is held to the same rule;
  * a subpath after the repo name, and a version with spaces or expressions, are read
    (and then fail classification) instead of being dropped;
  * `.github/actions/**` (composite actions) is scanned as well as `.github/workflows/*`;
  * a run that finds NO steps at all fails (MIN_STEPS): zero is how a broken scan looks.

The fingerprint must be a LITERAL (`SHA256:<43 base64 chars>`), not `${{ vars.* }}` /
`${{ secrets.* }}`: an empty or renamed variable makes these actions fall back to
InsecureIgnoreHostKey silently, so a green step would prove nothing. A literal cannot
be empty. The value is public (a host-key hash); rotating it is a PR, as a trust
anchor should be. All steps must carry the SAME literal (one VPS) — a typo in one
step is caught here instead of failing that step's deploy.

CANARY EXEMPTION. The canary workflow listed in CANARY_FILES is a negative control that runs
steps with a deliberately WRONG fingerprint (CANARY_WRONG_LITERAL) and expects them to fail.
It would trip the one-literal rule, so CANARY_FILES enumerates it: that literal is tolerated
only in a listed file and only in the exact declared count; elsewhere, in another count, or
with the file missing, the guard fails. The table is printed on every run.

Tests: scripts/devops/tests/test-check-ssh-action-host-key-pinned.sh — both
directions, by running, including the discovery forms and the zero-steps run.

Run: python3 scripts/devops/check-ssh-action-host-key-pinned.py
"""

import os
import re
import sys

from workflow_yaml import read_all

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))

# A scan that finds fewer steps than this is a broken scan, not a clean repo.
MIN_STEPS = 1

# ---------------------------------------------------------------------------
# Version tables. Evidence = what was read to decide (the pinned tag's files).
# To add a version: read its action.yml AND the binary/library it runs, then add
# it to exactly one table. Do not copy a neighbouring version's row on trust.
# Keys are (lower-cased action, 40-hex commit SHA); values are (tag the SHA resolves
# to via `git ls-remote` peeled, reason). Backlog 258.
# ---------------------------------------------------------------------------
PINNING_SUPPORTED = {
    ("appleboy/ssh-action", "7eaf76671a0d7eec5d98ee897acda4f968735a17"): (
        "v1.2.0",
        "action.yml declares `fingerprint` -> INPUT_FINGERPRINT; runs drone-ssh 1.8.0 "
        "(entrypoint.sh) -> easyssh-proxy v1.5.0; proven by the pilot's green deploy",
    ),
    ("appleboy/ssh-action", "91f3272fc5907f4699dcf59761eb622a07342f5a"): (
        "v1.2.3",
        "action.yml declares `fingerprint` -> INPUT_FINGERPRINT; runs drone-ssh 1.8.1 "
        "(entrypoint.sh) -> easyssh-proxy v1.5.0 (same enforcement as v1.2.0)",
    ),
    ("appleboy/scp-action", "917f8b81dfc1ccd331fef9e2d61bdc6c8be94634"): (
        "v0.1.7",
        "action.yml declares `fingerprint`; Dockerfile = ghcr.io/appleboy/drone-scp:1.6.14 "
        "(reads INPUT_FINGERPRINT) -> easyssh-proxy v1.5.0",
    ),
}

# (action, sha) -> (tag, reason it cannot pin). Empty today: every version in use
# supports pinning. Entries here are the ONLY way for an appleboy step to be unpinned.
PINNING_EXEMPT = {}

# The deliberately WRONG fingerprint carried by the negative-control canary: the real
# literal with its case inverted (43 chars, valid format, cannot collide with a real key).
# TEST VALUE ONLY. It is tolerated nowhere except inside a CANARY_FILES entry, and only in
# the exact count declared there.
CANARY_WRONG_LITERAL = "SHA256:AuHfbJTFqiPWuLmua9z5OkwxN8CieDEDRQT2EhnNgZO"

# relpath -> (reason, exact number of steps that carry CANARY_WRONG_LITERAL).
# An exemption of the "steps disagree on the literal" check, ENUMERATED and printed on every
# run, never a silent skip. The exact count is the anti-widening lock: one wrong step too
# many (or too few) fails, so the wrong value cannot spread inside the canary unnoticed.
# The `{` must stay alone on its line: the guard test blanks the table by rewriting it.
CANARY_FILES = {
    ".github/workflows/host-key-pin-canary.yml": (
        "negative-control canary: 3 pairs, each pair one step with a deliberately wrong "
        "fingerprint that MUST be rejected by the host-key check",
        3,
    ),
}

FINGERPRINT_LITERAL_RE = re.compile(r"^SHA256:[A-Za-z0-9+/]{43}$")
SHA_RE = re.compile(r"^[0-9a-f]{40}$")


def evaluate(all_steps, all_unparsed):
    """all_steps: list of (relpath, Step); all_unparsed: list of (relpath, line_no, text).
    Returns (violations, pinned, exempt, literals, canary_counts)."""
    violations, pinned, exempt = [], 0, 0
    literals = set()
    canary_counts = {}

    for rel, line_no, text in all_unparsed:
        violations.append(
            "{}:{} — uses appleboy, but not as a `uses: appleboy/<action>@<version>` step with a plain "
            "`with:` map: {!r}. Rewrite it so it can be checked; unreadable is a failure, not a pass".format(
                rel, line_no, text[:120]
            )
        )

    for rel, s in all_steps:
        key = (s.action, s.version)
        where = "{}:{} — {}@{}".format(rel, s.line, s.action, s.version)
        if not SHA_RE.match(s.version):
            violations.append(
                where + " — pin appleboy actions by commit SHA, backlog 258: write "
                "`@<40-hex sha> # <tag>` (a tag or branch is mutable; an expression cannot be checked)"
            )
            continue
        entry = PINNING_SUPPORTED.get(key) or PINNING_EXEMPT.get(key)
        if entry is None:
            violations.append(
                where + " — unknown appleboy SHA (unclassified appleboy action/version): add it to "
                "the table with the tag it resolves to, verified by `git ls-remote`, after reading "
                "that tag's action.yml and the binary it runs (PINNING_SUPPORTED or PINNING_EXEMPT)"
            )
            continue
        tag = entry[0]
        if s.tag_comment is None:
            violations.append(
                where + " — missing trailing `# {}` comment: a bare SHA hides from a reviewer "
                "which release runs".format(tag)
            )
        elif s.tag_comment != tag:
            violations.append(
                where + " — comment says `# {}` but the table resolves this SHA to {}; a stale "
                "comment lies to a reviewer about what runs".format(s.tag_comment, tag)
            )
        fp = s.inputs.get("fingerprint", (None,))[0]
        if key in PINNING_SUPPORTED:
            if fp is None or fp == "":
                violations.append(where + " — supports pinning but has no `fingerprint:` (unverified host key)")
            elif not FINGERPRINT_LITERAL_RE.match(fp):
                violations.append(
                    where + " — fingerprint is not a literal `SHA256:<43 base64 chars>` (got {!r}); "
                    "an expression can be empty and silently disable verification".format(fp)
                )
            elif fp == CANARY_WRONG_LITERAL:
                if rel in CANARY_FILES:
                    # Counted apart: not "pinned", not part of the one-literal check. The
                    # exact count per file is verified below.
                    canary_counts[rel] = canary_counts.get(rel, 0) + 1
                else:
                    violations.append(
                        where + " — carries the canary's deliberately WRONG fingerprint outside a "
                        "CANARY_FILES entry; that value is a test value and is tolerated nowhere else"
                    )
            else:
                pinned += 1
                literals.add(fp)
        elif key in PINNING_EXEMPT:
            exempt += 1
            if fp is not None:
                violations.append(
                    where + " — listed as unable to pin ({}) but carries `fingerprint:`; "
                    "the action ignores it silently, so it only LOOKS verified".format(PINNING_EXEMPT[key][1])
                )
    if len(literals) > 1:
        violations.append(
            "pinned steps disagree on the fingerprint ({}); one VPS must mean one literal".format(
                ", ".join(sorted(literals))
            )
        )
    for rel, (_reason, declared) in sorted(CANARY_FILES.items()):
        if not os.path.isfile(os.path.join(REPO_ROOT, rel)):
            violations.append(
                "CANARY_FILES lists {} but the file does not exist: a dangling exemption is how "
                "this table rots; remove the entry or restore the file".format(rel)
            )
        elif canary_counts.get(rel, 0) != declared:
            violations.append(
                "{} — canary declares exactly {} step(s) with the wrong fingerprint but has {}; "
                "the exemption is an exact count, so it cannot widen or shrink silently".format(
                    rel, declared, canary_counts.get(rel, 0)
                )
            )
    return violations, pinned, exempt, literals, canary_counts


def main():
    n_files, all_steps, all_unparsed = read_all(REPO_ROOT)
    if not n_files:
        print("ERROR: no workflow or action files found under {}".format(os.path.join(REPO_ROOT, ".github")))
        return 1

    violations, pinned, exempt, _, canary_counts = evaluate(all_steps, all_unparsed)
    if len(all_steps) < MIN_STEPS:
        violations.append(
            "found {} appleboy steps (minimum {}): a scan that finds nothing is a broken scan, "
            "not a clean repo".format(len(all_steps), MIN_STEPS)
        )

    print("appleboy ssh/scp Host-Key Pinning Guard")
    print("  Files scanned (workflows + actions): {}".format(n_files))
    print("  appleboy steps found:         {}".format(len(all_steps)))
    print("  Pinned (literal fingerprint): {}".format(pinned))
    print("  Exempt (cannot pin, listed):  {}".format(exempt))
    print("  Unreadable appleboy mentions: {}".format(len(all_unparsed)))
    print("  Violations found:             {}".format(len(violations)))
    if PINNING_EXEMPT:
        print("  Exemptions:")
        for (action, sha), (tag, reason) in sorted(PINNING_EXEMPT.items()):
            print("    {}@{} # {} — {}".format(action, sha, tag, reason))

    if CANARY_FILES:
        print("  Canary exemptions (wrong literal tolerated ONLY here, exact count):")
        for rel, (reason, declared) in sorted(CANARY_FILES.items()):
            print("    {} — {} wrong step(s) declared, {} found — {}".format(
                rel, declared, canary_counts.get(rel, 0), reason))

    if violations:
        print()
        print("FAIL: host-key pinning is incomplete, misleading, or could not be checked:")
        for v in violations:
            print("  " + v)
        print()
        print("Fix: add `fingerprint: SHA256:...` (the literal used by the pilot step in")
        print("deploy.yml — never vars.*/secrets.*) to the step, or, if the version truly")
        print("cannot pin, list it in PINNING_EXEMPT with a reason and leave the input off.")
        return 1

    print()
    print("OK: every appleboy ssh/scp step that can pin the VPS host key does, with one literal.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
