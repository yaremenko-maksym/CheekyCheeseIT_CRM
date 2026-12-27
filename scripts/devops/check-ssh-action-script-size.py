#!/usr/bin/env python3
"""
ssh-action Inline Script Size Guard — task-infra-deploy-arglist-too-long, 2026-10-19.

Incident this guards against: on 2026-10-19 the deploy of b2054f8a1 failed before
its main step had started, with a runner error and no SQL anywhere in sight —

    An error occurred trying to start process '/usr/bin/bash' with working
    directory '...'. Argument list too long

appleboy/ssh-action is a composite action: it forwards the `script:` input to its
own `entrypoint.sh` step as the single environment string `INPUT_SCRIPT=<the whole
script>` (see the action's action.yml: `INPUT_SCRIPT: ${{ inputs.script }}`). On
Linux, execve refuses with E2BIG when ANY single argv OR envp string exceeds
MAX_ARG_STRLEN = 32 * PAGE_SIZE = 32 * 4096 = 131072 bytes — the limit is
per-string, and environment strings are counted exactly like arguments. deploy.yml's
"Pull, up, migrate, health-check via SSH" step had grown, one honest DDL apply block
at a time, to 133905 bytes across 2358 lines. PR #1027 added the last three blocks
and crossed the line.

Nothing warned. The script was correct, every guard was green, prettier was clean,
the YAML parsed — and `main` simply could not deploy any more, for any commit,
until the step was restructured. That is the defining property of this failure
class and the reason this guard exists: the cost is paid entirely in production,
all at once, by whoever merges the few hundred bytes that happen to tip it over.

The fix was NOT to shrink the script. The comments in a deploy script are what stop
the next person re-breaking an invariant that cost an incident to learn; trading
them for a few hundred bytes buys one merge and fails on the next. The script moved
to scripts/devops/deploy-stack-on-vps.sh and is now passed by `script_path:`, which
drone-ssh reads with os.ReadFile — so it is never an environment string and has no
size ceiling at all. This guard then keeps the REMAINING inline scripts (and any new
one) from walking into the same wall: it refuses at MAX_INLINE_BYTES, deliberately
well below the OS limit, so there is room to notice and restructure rather than a
cliff edge.

Same "wire it or explicitly acknowledge it, never silently drift" family as
scripts/devops/check-prod-ddl-wiring.py, check-e2e-shard-coverage.py and
check-ssh-action-capture-stdout-version.py — and, like the last of those, it is
repo-wide rather than scoped to the one step that broke.

WHAT IS IN SCOPE: whatever the step ships to the remote AS A COMMAND STRING. That
is `script:` — and ALSO the FILE behind `script_path:`.

That second half is not symmetry for its own sake; it is the bug this guard shipped
with. The first version scoped itself to the inline `script:` only, on the belief
that `script_path:` escaped the limit. It does not. drone-ssh `os.ReadFile`s the
referenced file into the SAME `scripts` slice `INPUT_SCRIPT` feeds, then sends
`strings.Join(p.Config.Script, "\n")` to `ssh.Stream` as one command string
(plugin.go) — so the body still crosses as a single SSH exec argument and the
REMOTE `/bin/bash` refuses it. The deploy of 3928ba00e failed exactly that way
while this guard reported `Violations found: 0`, because the step's inline script
was 0 bytes. A guard that is green through the failure it was written for is worse
than no guard: it is a green light.

So: `script_path:` is measured by the size of the file it names. What is genuinely
out of scope is a step whose script is a short DISPATCH to a file already on the
far side (`script: bash /opt/crm/.../x.sh`), because then the only thing crossing
as a command is a path of tens of bytes and the content travelled by scp, where no
argument limit applies. That is the escape hatch this guard pushes people toward,
and it is the ONLY one.

The steps come from a YAML parser (workflow_yaml.py), so the text measured is the one the
runner reads. A secret or a variable in it is replaced before the step runs, and its length is
not known here: STORED_VALUE_BYTES are added for each and shown apart from the script's own
bytes. Both inputs in one step are added up: they are joined into one string.

Tests: scripts/devops/tests/test-check-ssh-action-script-size.sh — positive AND
negative cases, including the oversized inline script that caused the incident, a
comment claiming the script "is small now", a `script:` belonging to a LATER
non-ssh-action step (which must not be charged to an earlier ssh-action step), and
a big file behind `script_path:`, which is red like a big `script:`.

Run: python3 scripts/devops/check-ssh-action-script-size.py
"""

import os
import re
import sys

from workflow_yaml import read_all, refuse_unreadable

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))

# Linux MAX_ARG_STRLEN — the hard ceiling on any single argv/envp string:
# 32 * PAGE_SIZE, and PAGE_SIZE is 4096 on every x86_64/arm64 GitHub runner.
# Reaching it does not degrade anything; the process cannot be spawned at all.
MAX_ARG_STRLEN = 32 * 4096  # 131072

# `INPUT_SCRIPT=` — the env string is the NAME, `=`, and the value, so the name
# eats into the same budget. Small, but counted, because the whole point of a
# guard is to not hand-wave at the boundary.
ENV_NAME_OVERHEAD = len("INPUT_SCRIPT=")

# Where we actually refuse. Far below the ceiling on purpose: a guard that fires
# at 130000 would be true and useless — it would land on the same unlucky PR, just
# with a better error message. At 100000 there is ~31KB of warning, which is room
# to move a script to `script_path:` as a considered change rather than a hotfix
# against a dead deploy pipeline.
MAX_INLINE_BYTES = 100000

WORKSPACE_PREFIX = "${{ github.workspace }}/"

# An expression in `script:` is replaced before the step runs, so its own length says nothing.
# A `github.x` is short, a secret or a variable is counted with the most GitHub stores in one;
# any other (a step output) has no limit. `secrets.*` and `vars.*` become the word "Array".
BOUNDED_EXPRESSION_RE = re.compile(r"\$\{\{\s*(secrets|vars|github)\.([\w-]+|\*)\s*\}\}")
STORED_VALUE_BYTES = 48 * 1024

def measure_script_path(rel_path, line_no, ref):
    """Bytes of the FILE a `script_path:` names — that file is read and shipped
    as the command string, so its size is the thing under the limit."""
    if not ref.startswith(WORKSPACE_PREFIX):
        raise SystemExit(
            "ERROR: {}:{} has `script_path: {}`, which this guard cannot resolve.\n"
            "Only `{}<repo-relative path>` is understood. An unmeasured script_path is\n"
            "how this guard went green through the very failure it exists to catch, so\n"
            "this is a hard failure rather than a skip.".format(
                rel_path, line_no, ref, WORKSPACE_PREFIX
            )
        )
    rel = ref[len(WORKSPACE_PREFIX) :]
    target = os.path.join(REPO_ROOT, rel)
    if not os.path.isfile(target):
        raise SystemExit(
            "ERROR: {}:{} points `script_path:` at {}, which does not exist.\n"
            "That is a broken deploy, not a guard problem.".format(
                rel_path, line_no, rel
            )
        )
    with open(target, "rb") as f:
        data = f.read()
    return len(data), data.count(b"\n")


def measure_step(rel_path, step):
    """(line_no, own bytes, bytes added for stored values, lines, kind) of what the step ships as
    a command string: `script:`, the FILE named by `script_path:`, or both joined."""
    line_no, n_bytes, n_added, n_lines, kinds = step.line, 0, 0, 0, []
    for name in ("script", "script_path"):
        value, line = step.inputs.get(name, ("", 0))
        if not value:
            continue
        if name == "script":
            if "${{" in BOUNDED_EXPRESSION_RE.sub("", value):
                raise SystemExit(
                    "ERROR: {}:{} has an expression in `script:` whose length is known only when it runs.\n"
                    "Pass the value through `env:` and `envs:`, or ship the script as a file.".format(rel_path, line)
                )
            stored = sum(context != "github" and key != "*" for context, key in BOUNDED_EXPRESSION_RE.findall(value))
            n_added = stored * STORED_VALUE_BYTES
            size = len(value.encode("utf-8")), len(value.splitlines())
        else:
            size = measure_script_path(rel_path, line, value)
        line_no, n_bytes, n_lines = line, n_bytes + size[0], n_lines + size[1]
        kinds.append(name)
    return line_no, n_bytes, n_added, n_lines, " + ".join(kinds)


def shown(n_bytes, n_added):
    return "{}B".format(n_bytes) + (" + {}B for stored values".format(n_added) if n_added else "")


def main():
    n_files, steps, unreadable = read_all(REPO_ROOT)
    refuse_unreadable(unreadable)

    ssh_steps = [(rel, s) for rel, s in steps if s.action == "appleboy/ssh-action"]
    if not ssh_steps:
        print("ERROR: read 0 appleboy/ssh-action steps in {} files: a scan that finds nothing is not a pass".format(n_files))
        return 1
    measured = []
    for rel, step in ssh_steps:
        line_no, n_bytes, n_added, n_lines, kind = measure_step(rel, step)
        if kind:
            measured.append((rel, line_no, step.line, n_bytes, n_added, n_lines, kind))

    measured.sort(key=lambda m: -(m[3] + m[4]))
    violations = [m for m in measured if m[3] + m[4] + ENV_NAME_OVERHEAD > MAX_INLINE_BYTES]
    largest = shown(*measured[0][3:5]) if measured else "0B"

    print("ssh-action Remote Command Size Guard")
    print("  Workflow and action files:     {}".format(n_files))
    print("  ssh-action steps read:         {}".format(len(ssh_steps)))
    print("  ssh-action command payloads:   {}".format(len(measured)))
    print("  Budget per payload:            {} bytes (OS limit MAX_ARG_STRLEN = {})".format(MAX_INLINE_BYTES, MAX_ARG_STRLEN))
    print("  Largest payload:               {}".format(largest))
    print("  Violations found:              {}".format(len(violations)))

    if measured:
        print()
        print("  Inventory (bytes shipped as the remote command string, largest first):")
        for rel, line_no, _step, n_bytes, n_added, n_lines, kind in measured:
            print("    {:>8} / {:5d} lines  {}:{} ({}:)".format(shown(n_bytes, n_added), n_lines, rel, line_no, kind))

    if violations:
        print()
        print("FAIL: the following appleboy/ssh-action steps ship a command string at or near")
        print("MAX_ARG_STRLEN ({} bytes). Both `script:` and `script_path:` end up in the".format(MAX_ARG_STRLEN))
        print("same place: drone-ssh joins them into ONE string and hands it to ssh.Stream, and")
        print("the runner passes `script:` through the env var INPUT_SCRIPT on the way. Linux")
        print("execve fails with E2BIG when any single argv/envp string exceeds that limit, so")
        print("the script does not run slowly or partially — it cannot start at all, on the")
        print("runner or on the VPS:")
        print("  \"An error occurred trying to start process '/usr/bin/bash' ...")
        print("   Argument list too long\"           (runner, inline script:)")
        print("  \"/bin/bash: Argument list too long\"  (VPS, script_path: — PR #1035)")
        for rel, line_no, step_line, n_bytes, n_added, n_lines, kind in violations:
            print(
                "  {}:{} — {} / {} lines via {}: (step at line {}), over budget by {} bytes".format(
                    rel, line_no, shown(n_bytes, n_added), n_lines, kind, step_line,
                    n_bytes + n_added + ENV_NAME_OVERHEAD - MAX_INLINE_BYTES,
                )
            )
        if any(m[4] for m in violations):
            print()
            print("\"for stored values\": each `secrets.X` or `vars.X` in a `script:` counts as {} bytes, the".format(STORED_VALUE_BYTES))
            print("most GitHub stores in one, because its length is not known here. Pass the value")
            print("through `env:` and `envs:` instead, and it no longer counts.")
        print()
        print("Fix: `script_path:` is NOT the fix — it is measured here for exactly that")
        print("reason. Ship the body as a FILE and keep the command short:")
        print("  1. put it in scripts/devops/<name>.sh;")
        print("  2. scp it to the VPS (appleboy/scp-action, target '/opt/crm' — the source")
        print("     tree is preserved under the target);")
        print("  3. make the ssh step's whole script `bash /opt/crm/scripts/devops/<name>.sh`.")
        print("Then the command is a path of tens of bytes and the content never crosses as an")
        print("argument. Remember the script needs a checkout before the scp, and that any")
        print("variable it uses must be in BOTH the step's `env:` block and its `envs:` list.")
        print("Worked example: deploy.yml's 'Pull, up, migrate, health-check via SSH' step +")
        print("scripts/devops/deploy-stack-on-vps.sh.")
        print()
        print("Do NOT fix this by deleting comments to get under the limit. That buys one")
        print("merge, and the reasoning in a deploy script is worth more than the bytes.")
        return 1

    print()
    print("OK: every ssh-action command payload is within budget — none can hit MAX_ARG_STRLEN")
    print("on the runner or on the remote.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
