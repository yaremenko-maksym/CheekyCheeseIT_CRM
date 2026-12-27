#!/usr/bin/env python3
"""
Origin-gate flip guard (backlog FilterC, 2026-12-15).

What this guards. The origin-IP gate's mode lives in ONE value threaded through two places:
  * `.github/workflows/deploy.yml` top-level `env:` entry `ORIGIN_GATE_MODE: <mode>` (passed
    to the nginx image as `ORIGIN_GATE_MODE=${{ env.ORIGIN_GATE_MODE }}`);
  * `nginx/Dockerfile` default `ARG ORIGIN_GATE_MODE=<mode>`.
`scripts/devops/origin-gate-rollout-runbook.md` (sections 3.2 and 5) makes a clean
`check-cloudflare-ips-freshness.sh` the mandatory precondition of flipping that value to
`enforce`: with a stale `nginx/cloudflare-ips.txt`, enforce returns 403 to real Cloudflare
traffic. Until this guard the precondition was procedural only.

What it does. Reads the mode at the base ref and at HEAD in both places (`git show`). It
also counts every OTHER way deploy.yml can set `enforce` (CR-M-2): a job- or step-level
`env: ORIGIN_GATE_MODE: enforce` (it overrides the top-level value), a literal
`ORIGIN_GATE_MODE=enforce` in a `build-args:` value, and a literal
`--build-arg ORIGIN_GATE_MODE=enforce` (a `run: docker build`). More such sites at HEAD than
at base is a flip too. A nested `env:` entry or a build-arg value that is neither observe,
enforce nor the pass-through `${{ env.ORIGIN_GATE_MODE }}` (or shell `$ORIGIN_GATE_MODE`)
is exit 2: `${{ env.OTHER }}` / `${{ vars.X }}` may be enforce at run time. If nothing moves to `enforce`, it prints `no flip to enforce`
and exits 0 without doing anything else. If a flip is detected it runs the freshness check
(default `bash scripts/devops/check-cloudflare-ips-freshness.sh`, overridable through env
`ORIGIN_GATE_FRESHNESS_CMD` for tests) and passes only when that check exits 0.

Exit codes: 0 clean, 1 violation (flip without a clean freshness check), 2 could not look
(base ref missing or unresolvable, value not found at HEAD, git failure, crash). A value it
cannot find at HEAD is exit 2 on purpose: the wiring moved, so this guard must be updated,
never silently pass. A file absent at the base counts as `observe`.

Run: python3 scripts/devops/check-origin-gate-flip.py --base <ref>   (or env BASE_SHA)
     [--root <git repo>]  (tests point it at a fixture repo)
Tests: scripts/devops/tests/test-check-origin-gate-flip.sh
"""

import argparse
import collections
import os
import re
import shlex
import shutil
import subprocess
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
DEFAULT_FRESHNESS_CMD = "bash scripts/devops/check-cloudflare-ips-freshness.sh"
RUNBOOK = "scripts/devops/origin-gate-rollout-runbook.md (sections 3.2 and 5)"

DEPLOY = ".github/workflows/deploy.yml"
DOCKERFILE = "nginx/Dockerfile"

ENV_KEY_RE = re.compile(r"^env:\s*(?:#.*)?$")
ENV_ENTRY_RE = re.compile(r"^[ ]+ORIGIN_GATE_MODE:\s*(?P<v>[^#]*?)\s*(?:#.*)?$")
ARG_RE = re.compile(r"^ARG[ \t]+ORIGIN_GATE_MODE=(?P<v>\S*)")
BUILD_ARGS_KEY_RE = re.compile(r"^(?P<ind>[ ]*)(?:-[ ]+)?build-args:(?P<rest>.*)$")
BLOCK_IND_RE = re.compile(r"^\s*[|>][-+0-9]*\s*(?:#.*)?$")
_VAL = r"ORIGIN_GATE_MODE=[\"']?(?P<v>\$\{\{.*?\}\}|[^\s\"']*)"
LITERAL_RE = re.compile(r"^\s*[\"']?" + _VAL)
CLI_LITERAL_RE = re.compile(r"--build-arg(?:=|\s+)[\"']?" + _VAL)
# the value passed on unchanged: `${{ env.ORIGIN_GATE_MODE }}`, or `$X` / `${X}` in a shell
PASSTHROUGH_RE = re.compile(r"^(?:\$\{\{\s*env\.ORIGIN_GATE_MODE\s*\}\}"
                            r"|\$ORIGIN_GATE_MODE|\$\{ORIGIN_GATE_MODE\})$")


class CannotLook(Exception):
    pass


def unquote(v):
    v = v.strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in "'\"":
        v = v[1:-1]
    return v.strip()


def git(root, *args):
    return subprocess.run(["git", "-C", root] + list(args), capture_output=True, text=True)


def read_at(root, ref, path):
    """File text at ref, or None when the path does not exist at that commit."""
    if git(root, "cat-file", "-e", "%s:%s" % (ref, path)).returncode != 0:
        return None
    r = git(root, "show", "%s:%s" % (ref, path))
    if r.returncode != 0:
        raise CannotLook("git show %s:%s failed: %s" % (ref, path, r.stderr.strip()))
    return r.stdout


def deploy_mode(text):
    """Value of ORIGIN_GATE_MODE under the column-0 `env:` block only (not comments, not
    the build-arg line, not a job-level env)."""
    in_env = False
    for line in text.splitlines():
        if ENV_KEY_RE.match(line):
            in_env = True
            continue
        if in_env:
            if line.strip() == "" or line.lstrip().startswith("#"):
                continue
            if not line.startswith(" "):
                in_env = False
                continue
            m = ENV_ENTRY_RE.match(line)
            if m:
                return unquote(m.group("v"))
    return None


def deploy_enforce_sites(text, top_level):
    """Counter of `enforce` assignments in deploy.yml OTHER than the top-level env entry
    (CR-M-2): a job- or step-level `env: ORIGIN_GATE_MODE`, a literal
    `ORIGIN_GATE_MODE=enforce` line in a `build-args:` value, and a literal
    `--build-arg ORIGIN_GATE_MODE=enforce` anywhere (a `run: docker build`). Comment lines
    never count. Positions are not compared (lines move); counts are."""
    sites = collections.Counter()
    lines = text.splitlines()
    env_entries, arg_values = [], []
    i = 0
    while i < len(lines):
        line = lines[i]
        i += 1
        if line.lstrip().startswith("#"):
            continue
        m = ENV_ENTRY_RE.match(line)
        if m:
            env_entries.append(unquote(m.group("v")))
        for c in CLI_LITERAL_RE.finditer(line):
            arg_values.append(("--build-arg literal", unquote(c.group("v"))))
        b = BUILD_ARGS_KEY_RE.match(line)
        if not b:
            continue
        rest = b.group("rest")
        if rest.strip() and not BLOCK_IND_RE.match(rest):
            vals = [rest]
        else:
            vals = []
            while i < len(lines) and (not lines[i].strip() or len(lines[i])
                                      - len(lines[i].lstrip(" ")) > len(b.group("ind"))):
                if not lines[i].lstrip().startswith("#"):
                    vals.append(lines[i])
                i += 1
        for v in vals:
            m2 = LITERAL_RE.match(v)
            if m2:
                arg_values.append(("build-args literal", unquote(m2.group("v"))))
    for kind, v in arg_values:
        if v == "enforce":
            sites[kind] += 1
        elif v != "observe" and not PASSTHROUGH_RE.match(v):
            # `${{ env.OTHER }}` or `${{ vars.X }}` may be enforce at run time
            raise CannotLook("a build-arg ORIGIN_GATE_MODE in %s is %r, neither observe, enforce "
                             "nor ${{ env.ORIGIN_GATE_MODE }}" % (DEPLOY, v))
    for v in env_entries:
        # a nested `${{ env.ORIGIN_GATE_MODE }}` passes the top-level value on: neutral
        if v not in ("observe", "enforce") and not PASSTHROUGH_RE.match(v):
            raise CannotLook("an `env:` entry ORIGIN_GATE_MODE in %s is %r, neither observe, "
                             "enforce nor ${{ env.ORIGIN_GATE_MODE }}" % (DEPLOY, v))
    sites["job/step-level env"] = env_entries.count("enforce") - (top_level == "enforce")
    return sites


def dockerfile_mode(text):
    for line in text.splitlines():
        m = ARG_RE.match(line)
        if m:
            return unquote(m.group("v"))
    return None


PLACES = ((DEPLOY, deploy_mode), (DOCKERFILE, dockerfile_mode))


def run(args):
    root = os.path.abspath(args.root)
    base = args.base or os.environ.get("BASE_SHA", "")
    if not base:
        raise CannotLook("no base ref: pass --base <ref> or set BASE_SHA")
    r = git(root, "rev-parse", "--verify", "--quiet", base + "^{commit}")
    if r.returncode != 0:
        raise CannotLook("base ref %r does not resolve to a commit in %s" % (base, root))
    base_sha = r.stdout.strip()

    flips = []
    for path, parse in PLACES:
        head_text = read_at(root, "HEAD", path)
        if head_text is None:
            raise CannotLook("%s is missing at HEAD; the ORIGIN_GATE_MODE wiring moved, update "
                             "this guard" % path)
        head_v = parse(head_text)
        if head_v is None:
            raise CannotLook("ORIGIN_GATE_MODE not found in %s at HEAD; the wiring moved, update "
                             "this guard" % path)
        if head_v not in ("observe", "enforce"):
            # e.g. `${{ vars.X }}`: not checkable statically, so not a silent pass either
            raise CannotLook("ORIGIN_GATE_MODE in %s at HEAD is %r, neither observe nor enforce"
                             % (path, head_v))
        base_text = read_at(root, base_sha, path)
        base_v = "observe" if base_text is None else parse(base_text)
        print("  %-30s base=%-10s head=%s" % (path, base_v, head_v))
        if head_v == "enforce" and base_v != "enforce":
            flips.append(path)
        if path == DEPLOY:
            head_s = deploy_enforce_sites(head_text, head_v)
            base_s = (collections.Counter() if base_text is None
                      else deploy_enforce_sites(base_text, base_v))
            for kind in sorted(head_s):
                if head_s[kind] > base_s[kind]:
                    print("  %-30s %s enforce: base=%d head=%d" % (path, kind, base_s[kind],
                                                                   head_s[kind]))
                    flips.append("%s (%s)" % (path, kind))

    if not flips:
        print("no flip to enforce")
        return 0

    print("flip to enforce detected in: %s" % ", ".join(flips))
    cmd = os.environ.get("ORIGIN_GATE_FRESHNESS_CMD") or DEFAULT_FRESHNESS_CMD
    print("running freshness check: %s" % cmd)
    sys.stdout.flush()
    argv = shlex.split(cmd)
    # which() reads a relative path from the current directory; the run below is from `root`.
    if os.path.dirname(argv[0]):
        argv[0] = os.path.join(root, argv[0])
    # Resolve by PATH: Windows runs the WSL bash in System32 for a bare name, ahead of PATH.
    exe = shutil.which(argv[0])
    if exe is None:
        raise CannotLook("cannot run the freshness check: %r is not on PATH" % argv[0])
    # The exit code is the verdict: output that does not decode must not hide it.
    res = subprocess.run([exe] + argv[1:], cwd=root, capture_output=True, text=True,
                         errors="backslashreplace")
    out = (res.stdout + res.stderr).rstrip()
    if out:
        print(out)
    if res.returncode == 0:
        print("flip to enforce: Cloudflare range check clean")
        return 0
    print("FAIL: ORIGIN_GATE_MODE flips to enforce, but the Cloudflare range freshness check "
          "exited %d." % res.returncode)
    print("  Fix: refresh nginx/cloudflare-ips.txt (both ips-v4 and ips-v6) until the check is "
          "clean, then re-run. See %s." % RUNBOOK)
    return 1


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--base", default=None)
    ap.add_argument("--root", default=DEFAULT_ROOT)
    args = ap.parse_args()
    print("== Origin gate flip guard ==")
    try:
        return run(args)
    except CannotLook as e:
        print("ERROR (could not look): %s" % e)
        return 2
    except Exception as e:  # a crash is "did not look", never a violation
        print("ERROR (could not look): unexpected %s: %s" % (type(e).__name__, e))
        return 2


if __name__ == "__main__":
    sys.exit(main())
