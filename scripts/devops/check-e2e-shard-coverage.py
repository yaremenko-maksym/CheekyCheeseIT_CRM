#!/usr/bin/env python3
"""
E2E Shard Coverage Guard — FM-5 fix.

Verifies that every apps/e2e/tests/**/*.spec.ts is either:
  (a) listed in a shard in .github/workflows/ci.yml, OR
  (b) explicitly listed in KNOWN_UNSHARDED below WITH A REASON that is not a deferral
      ("later", "todo", "debt" ... are rejected).

Fails with a clear error listing uncovered files + instructions.

Also verifies the reverse direction (task-infra-ci-docs-filter-and-dead-shard,
2026-09): every EXACT *.spec.ts token named in a shard's `files:` line must
resolve to a real file, OR be explicitly listed in PENDING_SHARD_FILES below.
Before this, a spec could be deleted (tests/rbac-junior-on-other.spec.ts,
commit d0735fe2 / #162) while its shard entry lived on indefinitely — the
shard silently ran fewer tests than its `files:` line claimed, and nothing
here noticed. Directory-prefix tokens (e.g. `tests/crm`, `tests/landing/`)
need no such check: resolve_sharded_specs() only ever adds specs that already
exist in all_specs for those, so a dangling directory prefix just resolves to
zero files, not a ghost entry.

Also compares the `webkit-iphone` leg's `files:` with that project's `testMatch` in
apps/e2e/playwright.config.ts: the leg runs what `testMatch` names, so a spec that is only in
`files:` would look gated and run nowhere. The same holds for a spec that another leg lists and the
`chromium` project's `testIgnore` excludes, and for a spec outside `**/landing/**` in the `landing` leg.
What a leg's run step does (which projects and arguments it passes) stays outside this guard.

Tests: scripts/devops/tests/test-check-e2e-shard-coverage.sh — positive AND
negative cases, including the two ways a spec can LOOK covered without being run
(named in a ci.yml comment; named under a key that is not a shard's `files:`).

Run: python3 scripts/devops/check-e2e-shard-coverage.py
"""

import os
import sys
import re
from fnmatch import fnmatch

# ---------------------------------------------------------------------------
# Root of the repo — resolve relative to this script location
# ---------------------------------------------------------------------------
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
E2E_TESTS_DIR = os.path.join(REPO_ROOT, "apps", "e2e", "tests")
CI_YML = os.path.join(REPO_ROOT, ".github", "workflows", "ci.yml")
PLAYWRIGHT_CONFIG = os.path.join(REPO_ROOT, "apps", "e2e", "playwright.config.ts")

# ---------------------------------------------------------------------------
# EXCLUDED_DIRS — structural exclusion (NOT debt): whole directories that are
# categorically, permanently outside the CI shard matrix BY DESIGN, as
# opposed to individual files temporarily awaiting migration (that's
# KNOWN_UNSHARDED, below).
#
# tests/landing/ — REMOVED 2026-07-26 (task-landing-e2e-in-ci.md Part 2). The
# `landing` Playwright PROJECT now has a real CI leg: the `landing` entry in
# ci.yml's `e2e` job matrix (`files: tests/landing/`, a directory prefix —
# same convention as `tests/crm` in the `misc` shard) provisions Postgres +
# API + `pnpm --filter @crm/e2e seed:landing` + `apps/landing build:prerender`
# + `vite preview`, then runs `playwright test --project=landing`. Every spec
# under this directory is genuinely covered now via the directory-prefix
# resolution below — a NEW spec here needs no per-file entry (same as before,
# just for a real reason instead of a permanent opt-out). Nothing currently
# needs this set; kept as an empty set (not deleted outright) so a future
# genuinely-structural exclusion has an obvious place to land instead of
# reinventing the directory-prefix convention from scratch.
# ---------------------------------------------------------------------------
EXCLUDED_DIRS: set[str] = set()

# ---------------------------------------------------------------------------
# KNOWN_UNSHARDED — specs deliberately NOT gated by any shard, each with a REASON.
#
# Empty since 2026-10-24: the 54 specs that used to sit here under
# "debt: ... migrate to <shard> later" were run, fixed or deleted, and gated (task
# gate-ungated-e2e-specs). An ungated spec is a check that silently does not exist —
# one of them (finance-smoke-regressions) had been red against main for weeks and
# nobody could see it because nothing ran it.
#
# A path -> reason mapping, not a bare set, so a new exemption must say WHY:
#   "tests/some.spec.ts": "needs a dedicated database the shared CI stack cannot give it (<link>)",
# A reason must be a real, checkable justification. It is rejected (guard goes RED) when
# it is shorter than MIN_REASON_CHARS or when it merely defers the work — "later", "todo",
# "tbd", "someday", "eventually", "for now", "debt", "not gated", "migrate" — because
# deferral is precisely how 54 specs went unrun. An exemption is for a spec that
# CANNOT be gated (and says what blocks it), never for one nobody has got round to.
# To remove an entry: add the file (or its directory) to a shard in ci.yml AND delete it here.
#
# WHAT THIS CHECK CAN AND CANNOT DO — read before trusting the word "exempted":
#   * It is LEXICAL. It catches the old boilerplate ("debt: … migrate … later", a bare "todo",
#     an empty string, anything under MIN_REASON_CHARS). That is a real gain: 54 exemptions
#     hid behind exactly that wording.
#   * It does NOT judge substance. Measured on eight reasons it ACCEPTS 36 repeated "x"
#     characters and "this spec is not worth running in the pipeline at all", and REJECTS a
#     legitimate reason that happens to contain the word "migrate". Whether a reason names a
#     real blocker is still decided by the human reviewing this file.
#   * It does not stop a spec being "covered" and useless: a gated spec that skips every test
#     (conditional `test.skip`, `test.fixme`) counts as sharded. Skips are visible in the run
#     report, not here.
#   * An exemption pointing at a file that no longer exists only WARNS (ghost_debt below).
# ---------------------------------------------------------------------------
KNOWN_UNSHARDED: dict[str, str] = {}

MIN_REASON_CHARS = 20
# Words that make a reason a deferral rather than a justification.
DEFERRAL_PATTERN = re.compile(
    r"\b(later|todo|tbd|someday|eventually|for now|debt|not gated|migrate|backlog|follow[- ]?up)\b",
    re.IGNORECASE,
)


def bad_exemption_reasons(known: dict) -> list:
    """Return (path, why) for every KNOWN_UNSHARDED entry whose reason is not a justification."""
    bad = []
    for path, reason in sorted(known.items()):
        text = (reason or "").strip()
        if len(text) < MIN_REASON_CHARS:
            bad.append((path, "reason is shorter than {} characters".format(MIN_REASON_CHARS)))
        elif DEFERRAL_PATTERN.search(text):
            bad.append((path, "reason only defers the work ({!r})".format(DEFERRAL_PATTERN.search(text).group(0))))
    return bad


# ---------------------------------------------------------------------------
# PENDING_SHARD_FILES — explicit "wired ahead of merge" acknowledgment.
#
# A shard's `files:` line in ci.yml is sometimes intentionally updated to name
# a spec that does not exist on disk yet, because the spec itself lands in a
# separate, not-yet-merged PR (see e.g. the `auth-nav` / `drop-finance` shard
# comments in ci.yml, PRs #521 and #528: "listing it here now is a no-op today
# and self-activates the moment #NNN merges — no follow-up PR needed, no
# window where the spec lands on main unsharded"). That convention exists FOR
# A REASON: the alternative — land the spec unsharded first, shard it in a
# follow-up PR — reopens exactly the gap this whole guard exists to close (a
# spec running on main with zero CI coverage in the meantime).
#
# But an UNACKNOWLEDGED shard entry pointing at nothing is indistinguishable
# from the bug this file's existence check exists to catch (a spec that was
# DELETED and never unwired — tests/rbac-junior-on-other.spec.ts, commit
# d0735fe2 / #162, orphaned in the `team-users` shard for months). Filename
# alone cannot tell "not created yet" from "deleted, never removed" apart, and
# git history can't either in practice: the CI job that runs this script
# checks out with `fetch-depth: 2`, so a deletion from months ago is not even
# in the fetched history to look up.
#
# So: wiring a shard entry ahead of its spec's own PR requires ALSO adding the
# filename here — same "wire it or explicitly acknowledge it, never just
# silently drift" idiom as KNOWN_UNSHARDED above (and as
# check-prod-ddl-wiring.py / check-ssh-action-capture-stdout-version.py use
# for their own incident classes). Remove the entry once the spec lands — a
# stale one (already on disk, or no longer referenced by any shard) is a
# WARNING below, same non-fatal treatment as KNOWN_UNSHARDED's own ghost_debt.
#
# Empty today: every currently-listed shard entry resolves to a real file.
# ---------------------------------------------------------------------------
PENDING_SHARD_FILES: set[str] = set()


def parse_sharded_from_ci(ci_yml_path):
    """
    Parse matrix.shard[].files from ci.yml.
    Returns a set of tokens as written in the YAML (files or directory prefixes).
    """
    with open(ci_yml_path, "r") as f:
        content = f.read()
    files_pattern = re.compile(r"^\s+files:\s+(.+)$", re.MULTILINE)
    sharded = set()
    for m in files_pattern.finditer(content):
        sharded.update(re.sub(r"(^|\s)#.*", "", m.group(1)).split())
    return sharded


def collect_all_specs(tests_dir):
    """Walk apps/e2e/tests/ and return paths relative to apps/e2e/."""
    specs = set()
    e2e_root = os.path.dirname(tests_dir)
    for root, _dirs, files in os.walk(tests_dir):
        for f in files:
            if f.endswith(".spec.ts"):
                abs_path = os.path.join(root, f)
                rel_path = os.path.relpath(abs_path, e2e_root).replace("\\", "/")
                specs.add(rel_path)
    return specs


def resolve_sharded_specs(sharded_patterns, all_specs):
    """
    Expand shard patterns to concrete spec paths.
    Pattern is either an exact *.spec.ts file or a directory prefix (e.g. tests/crm).
    """
    resolved = set()
    for pattern in sharded_patterns:
        if pattern.endswith(".spec.ts"):
            resolved.add(pattern)
        else:
            prefix = pattern.rstrip("/") + "/"
            for spec in all_specs:
                if spec.startswith(prefix):
                    resolved.add(spec)
    return resolved


# What a leg runs besides, or instead of, the `chromium` project (the run step in ci.yml).
OTHER_PROJECT_GLOB = {
    "webkit-iphone": "*",
    "landing": "**/landing/**",
    "cache-docs-money": "**/cache/**",
}


def parse_legs():
    """{leg name: the tokens of its `files:`} from ci.yml, whatever stands between the two keys."""
    legs, name = {}, None
    with open(CI_YML, encoding="utf-8") as f:
        for line in f:
            if m := re.match(r"\s*- name:\s*(.+?)\s*(?: #.*)?$", line):
                name = m.group(1).strip("'\"")
            elif m := re.match(r"\s+files:\s+(.+?)\s*(?: #.*)?$", line):
                legs[name] = m.group(1).split()
    return legs


# A string (kept) or a comment (dropped). Strings first: the `/*` of '**/cache/**' opens no comment.
_STRING_OR_COMMENT = re.compile(
    r"""('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`)|//[^\n]*|/\*.*?\*/""", re.DOTALL
)
# One item of a `testIgnore` array: blank or comma, quoted string, or the closing bracket.
_ARRAY_ITEM = re.compile(r"""[\s,]+|'([^'\\\n]*)'(?=\s*[,\]])|(\])""")
# What `glob_matches` reads the way Playwright does: no braces, extglobs, negation or character classes.
_PLAIN_GLOB = re.compile(r"[\w.*?/-]+")


def glob_matches(glob, path):
    """The absolute `path` against a plain glob, the way Playwright's minimatch call reads it."""
    glob = re.sub("/{2,}", "/", glob)  # minimatch reads `//` as `/`
    regex = "".join(
        "(?:[^/]*/)*" if part == "**" else re.escape(part).replace(r"\*", "[^/]*").replace(r"\?", "[^/]") + "/"
        for part in glob.split("/")
    )
    return re.fullmatch(regex, path + "/", re.IGNORECASE) is not None


def read_globs(array_source):
    """(globs, None) for the text after `testIgnore: [`, or (None, the text that is not a plain glob)."""
    globs, pos = [], 0
    while item := _ARRAY_ITEM.match(array_source, pos):
        glob, end = item.groups()
        if end:
            # `[...].concat(x)` and the like: the array is not the whole value
            if not re.match(r"\s*[,}]", array_source[item.end() :]):
                break
            return globs, None
        if glob is not None:
            if not _PLAIN_GLOB.fullmatch(glob):
                break
            # Playwright matches a relative glob at any depth.
            globs.append(glob if glob.startswith("**/") else "**/" + glob)
        pos = item.end()
    return None, array_source[pos:].split("\n", 1)[0].strip()


def project_problems(all_specs):
    """Specs that a leg lists and its Playwright project does not run, one message per problem."""
    config = ""
    if os.path.isfile(PLAYWRIGHT_CONFIG):
        with open(PLAYWRIGHT_CONFIG, encoding="utf-8") as f:
            # without its comments, so that a commented-out line is never read
            config = _STRING_OR_COMMENT.sub(lambda m: m.group(1) or " ", f.read())
    legs = parse_legs()
    problems = []

    has_webkit = re.search(r"^\s*name: ['\"]webkit-iphone['\"]", config, re.MULTILINE)
    if has_webkit and "webkit-iphone" not in legs:
        problems.append(
            "playwright.config.ts has a `webkit-iphone` project, but no leg `- name: webkit-iphone` with a\n"
            "`files:` line was found in ci.yml: the two lists cannot be compared."
        )
    elif "webkit-iphone" in legs:
        match = re.search(r"name: 'webkit-iphone',\s+testMatch: \[(.*?)\]", config, re.DOTALL)
        # one entry per line, so a commented-out entry does not count
        matched = re.findall(r"^\s*'\*\*/([^']+)'", match.group(1), re.MULTILINE) if match else []
        drift = {os.path.basename(p) for p in legs["webkit-iphone"]} ^ set(matched)
        if drift:
            problems.append(
                "the webkit-iphone leg's `files:` in ci.yml and that project's `testMatch` in\n"
                "playwright.config.ts name different specs; only one of them has:\n  "
                + "\n  ".join(sorted(drift))
                + "\nThe leg runs what `testMatch` names. Add the spec to both, or remove it from both."
            )

    for spec in sorted(resolve_sharded_specs(legs.get("landing", []), all_specs)):
        if not fnmatch(spec, OTHER_PROJECT_GLOB["landing"]):
            problems.append(
                "the leg landing lists {}, which the `landing` project does not run\n"
                "(it matches `**/landing/**` only).".format(spec)
            )

    chromium = re.search(r"^\s*name: ['\"]chromium['\"]", config, re.MULTILINE)
    if not chromium:
        problems.append("no `chromium` project found in playwright.config.ts.")
        return problems
    # Up to the next project, so another project's `testIgnore` is never read as this one's.
    block = re.split(r"^\s*name:", config[chromium.end() :], maxsplit=1, flags=re.MULTILINE)[0]
    # of two equal keys the last one wins at run time, and only the first is read below
    if len(re.findall(r"\btestIgnore\b", block)) > 1:
        problems.append("the `chromium` project names `testIgnore` more than once: keep one key.")
        return problems
    ignore = re.search(r"testIgnore:\s*\[", block)
    if not ignore:
        problems.append("no `testIgnore: [...]` found in the `chromium` project of playwright.config.ts.")
        return problems
    globs, unreadable = read_globs(block[ignore.end() :])
    if globs is None:
        problems.append(
            "the `chromium` project has a `testIgnore` entry the guard cannot read: {}\n"
            "Write each entry as a single-quoted plain glob (letters, digits, `. - _ / * ?`), and only\n"
            "`,` or `}}` after the closing bracket.".format(unreadable)
        )
        return problems
    for leg, tokens in legs.items():
        other = OTHER_PROJECT_GLOB.get(leg, "")
        for spec in sorted(resolve_sharded_specs(tokens, all_specs)):
            # Playwright matches the absolute path of the file
            path = os.path.abspath(os.path.join(os.path.dirname(PLAYWRIGHT_CONFIG), spec)).replace(os.sep, "/")
            if any(glob_matches(g, path) for g in globs) and not fnmatch(spec, other):
                problems.append(
                    "the leg {} lists {}, which the `chromium` project ignores\n"
                    "(`testIgnore` in playwright.config.ts): the leg does not run it.".format(leg, spec)
                )
    return problems


def main():
    if not os.path.isdir(E2E_TESTS_DIR):
        print("ERROR: E2E tests directory not found: {}".format(E2E_TESTS_DIR))
        return 1
    if not os.path.isfile(CI_YML):
        print("ERROR: ci.yml not found: {}".format(CI_YML))
        return 1

    all_specs = collect_all_specs(E2E_TESTS_DIR)
    sharded_patterns = parse_sharded_from_ci(CI_YML)
    sharded_specs = resolve_sharded_specs(sharded_patterns, all_specs)
    excluded_specs = {
        spec for spec in all_specs
        if any(spec.startswith(prefix) for prefix in EXCLUDED_DIRS)
    }

    accounted = sharded_specs | set(KNOWN_UNSHARDED) | excluded_specs

    ghost_debt = sorted(set(KNOWN_UNSHARDED) - all_specs)
    uncovered = sorted(all_specs - accounted)

    # Reverse-direction check: exact *.spec.ts tokens named in a shard's
    # `files:` line (NOT directory-prefix tokens like `tests/crm`) that do not
    # resolve to a real file — unless explicitly acknowledged as a pending,
    # wired-ahead-of-merge entry. resolve_sharded_specs() adds a literal
    # *.spec.ts token to `sharded_specs` unconditionally (it has no way to
    # know the file doesn't exist), so this is the only place that notices.
    sharded_literal_files = {p for p in sharded_patterns if p.endswith(".spec.ts")}
    still_pending = sharded_literal_files - all_specs
    ghost_shard_files = sorted(still_pending - PENDING_SHARD_FILES)
    stale_pending = sorted(PENDING_SHARD_FILES - still_pending)

    print("E2E Shard Coverage Guard")
    print("  Total spec files:    {}".format(len(all_specs)))
    print("  Sharded (gated):     {}".format(len(sharded_specs)))
    print("  Excluded (by design):{}".format(len(excluded_specs)))
    print("  Known unsharded:     {}".format(len(KNOWN_UNSHARDED)))
    print("  Ghost debt entries:  {}".format(len(ghost_debt)))
    print("  Pending shard files: {}".format(len(PENDING_SHARD_FILES)))
    print("  Stale pending:       {}".format(len(stale_pending)))
    print("  GHOST shard entries: {}".format(len(ghost_shard_files)))
    print("  UNCOVERED (new!):    {}".format(len(uncovered)))

    if ghost_debt:
        print()
        print("WARNING: KNOWN_UNSHARDED entries that no longer exist on disk:")
        for f in ghost_debt:
            print("  {}".format(f))
        print("  -> Remove these stale entries from KNOWN_UNSHARDED in this script.")

    if stale_pending:
        print()
        print("WARNING: PENDING_SHARD_FILES entries that are no longer pending")
        print("(the file now exists on disk, or no shard references it anymore):")
        for f in stale_pending:
            print("  {}".format(f))
        print("  -> Remove these stale entries from PENDING_SHARD_FILES in this script.")

    failed = False

    bad_reasons = bad_exemption_reasons(KNOWN_UNSHARDED)
    if bad_reasons:
        failed = True
        print()
        print("FAIL: KNOWN_UNSHARDED exemptions without a real reason:")
        for path, why in bad_reasons:
            print("  {} -- {}".format(path, why))
        print()
        print("An exemption must say what BLOCKS gating the spec (>= {} chars, no".format(MIN_REASON_CHARS))
        print("'later' / 'todo' / 'debt' / 'migrate' ...). Otherwise gate the spec in a shard.")

    if ghost_shard_files:
        failed = True
        print()
        print("FAIL: The following shard `files:` entries in ci.yml name a spec that")
        print("does not exist on disk and is not in PENDING_SHARD_FILES:")
        for f in ghost_shard_files:
            print("  {}".format(f))
        print()
        print("Fix options:")
        print("  1. The spec was deleted/renamed and the shard entry is stale — remove")
        print("     it from the shard's `files:` line in .github/workflows/ci.yml.")
        print("  2. The spec is intentionally wired ahead of a not-yet-merged PR that")
        print("     creates it — add the filename to PENDING_SHARD_FILES in")
        print("     scripts/devops/check-e2e-shard-coverage.py with a comment naming")
        print("     the PR, and remove it again once that PR merges.")
        print()
        print("Rule: a shard `files:` entry must point at a real file, or be an")
        print("explicitly acknowledged pending one — never a silent dangling reference.")

    if uncovered:
        failed = True
        print()
        print("FAIL: The following spec files are NOT in any CI shard and NOT in KNOWN_UNSHARDED:")
        for f in uncovered:
            print("  {}".format(f))
        print()
        print("Fix options:")
        print("  1. Add the file to an existing shard in .github/workflows/ci.yml")
        print("  2. Add a new shard for it in the e2e matrix")
        print("  3. Only if it CANNOT be gated: add it to KNOWN_UNSHARDED in")
        print("     scripts/devops/check-e2e-shard-coverage.py with a reason naming what blocks it")
        print("     (a reason that only defers the work -- 'later', 'todo', 'debt' -- is rejected)")
        print()
        print("Rule: every spec must be either gated in CI or exempted with a real, non-deferral reason.")

    for problem in project_problems(all_specs):
        failed = True
        print()
        print("FAIL: " + problem)

    if failed:
        return 1

    print()
    print("OK: All spec files are either sharded in CI or exempted with a real reason,")
    print("and every shard `files:` entry points at a real (or pending-acknowledged) file.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
