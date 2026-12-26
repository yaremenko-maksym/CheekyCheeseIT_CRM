#!/usr/bin/env bash
# test-husky-pre-push.sh — proves .husky/pre-push actually scopes / skips /
# forces-full / aborts-on-failure by EXECUTION against synthetic repos with a
# stubbed pnpm, not by reading the script and trusting the branches.
# (task-prepush-scope fix-round 2, CR-M-5, review 5113333031)
#
# WHY: this hook gates every `git push` in the repo (via husky's `sh -e`
# wrapper — see .husky/_/h) and had zero automated coverage before this file.
# Every verification of it, across two prior review rounds (PR #653, #657),
# was a human running `bash .husky/pre-push` by hand against the real
# 6600-test monorepo and pasting the output into a PR body. CR-M-3 (same
# review as this file) found exactly the gap that methodology hides: `bash
# .husky/pre-push` (no -e) can let a failing `pnpm typecheck` be silently
# outrun by the `&&`-chain after it and still exit 0, while the REAL
# production invocation (`sh -e`, from husky's own wrapper) would not — the
# reviewer could not reproduce a claimed "Exit status 1". This file replaces
# "someone ran it once against the real repo and it seemed to work" with a
# repeatable, offline case for every branch, including the one that matters
# most: a test failure must make the hook exit non-zero, and must stop the
# rest of the chain from running at all.
#
# FIXTURES: a real (tiny) git repo per case, with a fake `pnpm` on PATH that
# records every invocation to a log file and exits 0 unless the invocation's
# argv contains $FAKE_PNPM_FAIL_ON as a substring. No real pnpm/turbo/vitest
# ever runs — this tests the HOOK'S OWN branching and command construction,
# not turbo's package selection (that was verified empirically against the
# real monorepo in PR #653's body: --dry-run=json, the --filter="...[$base]"
# semantics, the @crm/e2e exclusion). Testing both here would be redundant;
# testing turbo's real filter semantics through a fake pnpm would be circular
# — a fake cannot prove what the real thing does.
#
# INVOCATION: every case below runs the hook via plain `bash "$HOOK"` — no
# `-e` flag, no husky wrapper. That is deliberately the WEAKER of the two real
# invocation paths (see CR-M-3 above): if the hook's own `set -e` makes THIS
# invocation correct, it is correct under husky's `sh -e` too, because that
# invocation only adds strictness this one already has to supply for itself.
# The node-pinning refuse/switch cases at the end of the file ALSO run under
# `sh -e` (HOOK_SHELL, CR-L-2): that is husky's real invocation (.husky/_/h), and
# the pinning code is plain POSIX sh that must behave the same under both.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

HOOK="$REPO_ROOT/.husky/pre-push"

WS="$(guard_test_workspace)"
# Normalized (TMPDIR may end in "/", giving "T//guard-test-X"): the hook resolves
# NVM_DIR to an absolute path with `cd && pwd` and prints THAT, so the expected
# strings below must be built from the same normalized form.
WS="$(cd "$WS" && pwd)"
trap 'rm -rf "$WS"' EXIT

echo "== test-husky-pre-push.sh =="
echo

# ── gate 0: syntax, before anything else (same reasoning as every other hook
#    test here — a script that cannot parse exits non-zero for a reason that
#    has nothing to do with what this file is trying to prove) ─────────────
if ! bash -n "$HOOK" 2>/dev/null; then
  echo "FATAL: syntax error in $HOOK"
  bash -n "$HOOK"
  exit 1
fi

# ── fake pnpm ─────────────────────────────────────────────────────────────────
# Every pnpm invocation the hook makes — `pnpm typecheck`, `pnpm --filter X
# test`, `pnpm exec turbo run ...` — goes through this one binary, so faking
# `pnpm` alone is enough; `pnpm exec turbo` never reaches a real turbo.
#
# The shim also records which `node` it was launched under ("node-seen vX"): the
# hook now pins the runtime (ensure_node, 2026-10-17), and the only honest proof
# that it did is what a child process of the hook actually resolves.
PNPM_SHIM='args="$*"
if [ "$args" = "--version" ]; then
  echo "${FAKE_PNPM_VERSION:-7.32.4}"
  exit 0
fi
echo "pnpm $args" >> "$FAKE_PNPM_LOG"
echo "node-seen $(node -v)" >> "$FAKE_PNPM_LOG"
if [ -n "${FAKE_PNPM_FAIL_ON:-}" ]; then
  case "$args" in
    *"$FAKE_PNPM_FAIL_ON"*) exit 1 ;;
  esac
fi
if [ "$args" = "i18n:extract" ] && [ -n "${FAKE_PNPM_EXTRACT:-}" ]; then
  echo "a new message" >> "$FAKE_PNPM_EXTRACT"
fi
case "$args" in
  *" test"*)
    [ -z "${FAKE_PNPM_EDIT_IN_TEST:-}" ] || echo "an edit" >> "$FAKE_PNPM_EDIT_IN_TEST"
    [ -z "${FAKE_PNPM_COMMIT_IN_TEST:-}" ] || git commit -q -a -m "wip: during the checks"
    ;;
esac
exit 0'
guard_test_shim "$WS" pnpm "$PNPM_SHIM"

# Fake `node`: prints $FAKE_NODE_VERSION (default: a version the hook accepts), so
# every case below is independent of whichever node the machine running this test
# happens to have -- the hook's runtime check must not make the existing cases
# depend on the host.
guard_test_shim "$WS" node 'echo "${FAKE_NODE_VERSION:-v22.23.1}"'

# An nvm-layout fixture: $1 = nvm root, remaining args = versions to install. Each
# install is a bin/node that reports its own version -- the hook probes them with
# `-v`, exactly as it would real installs.
make_nvm() {
  local root="$1" v
  shift
  for v in "$@"; do
    mkdir -p "$root/versions/node/$v/bin"
    printf '#!/bin/sh\necho %s\n' "$v" >"$root/versions/node/$v/bin/node"
    chmod +x "$root/versions/node/$v/bin/node"
  done
}

# package.json for a fixture. $FAKE_ENGINES = the engines.node value (default: the
# real repo's), $FAKE_DECOY=1 puts a ">=22.1.0" node range in a block BEFORE
# engines -- the shape that used to mask the real minimum (CR-M-1). The pnpm pin
# mirrors the real repo's "packageManager".
#
# $FAKE_PM overrides the packageManager value (corepack's "pnpm@7.32.4+sha512.<hex>"
# form, CR-M-3); $FAKE_PKG_RAW, when set, is written verbatim -- for the one-line
# `engines` shapes that the structured options above cannot express (CR-L-5).
write_pkg() {
  if [ -n "${FAKE_PKG_RAW:-}" ]; then
    printf '%s\n' "$FAKE_PKG_RAW"
    return 0
  fi
  printf '{\n  "packageManager": "%s",\n' "${FAKE_PM:-pnpm@7.32.4}"
  if [ "${FAKE_DECOY:-0}" = "1" ]; then
    printf '  "volta": {\n    "node": ">=22.1.0"\n  },\n'
  fi
  printf '  "engines": {\n    "node": "%s"\n  }\n}\n' "${FAKE_ENGINES:->=22.19 <23}"
}

# ── fixtures ────────────────────────────────────────────────────────────────
# $1 = dir name, $2 = space-separated relative file paths to add on top of an
# initial commit that origin/main stays pinned to — this is what makes
# `git diff --name-only "$base"...HEAD` inside the hook see exactly $2.
make_repo() {
  local root="$WS/$1" files="$2"
  mkdir -p "$root"
  (
    cd "$root" || exit 1
    git init -q -b main
    git config user.email test@example.invalid
    git config user.name "guard test"
    git config commit.gpgsign false
    echo seed >README.md
    # The runtime contract the hook's ensure_node reads: .nvmrc major + the
    # package.json engines minimum. In the SEED commit (before origin/main is
    # pinned), so they never show up as part of any case's diff.
    echo 22 >.nvmrc
    write_pkg >package.json
    git add README.md .nvmrc package.json
    git commit -q -m "init"
    git update-ref refs/remotes/origin/main HEAD
    local f
    for f in $files; do
      mkdir -p "$(dirname "$f")"
      echo "$f" >"$f"
      git add "$f"
    done
    if [ -n "$files" ]; then
      git commit -q -m "diff: $files"
    fi
  ) >/dev/null 2>&1
  printf '%s' "$root"
}

# Same as make_repo, but with NO refs/remotes/origin/main at all — the
# "could not resolve merge-base" fallback branch.
make_repo_no_origin() {
  local root="$WS/$1"
  mkdir -p "$root"
  (
    cd "$root" || exit 1
    git init -q -b main
    git config user.email test@example.invalid
    git config user.name "guard test"
    git config commit.gpgsign false
    echo seed >README.md
    echo 22 >.nvmrc
    write_pkg >package.json
    git add README.md .nvmrc package.json
    git commit -q -m "init"
  ) >/dev/null 2>&1
  printf '%s' "$root"
}

# Runs the REAL hook against a fixture repo. Plain `bash "$HOOK"` (see file
# header — this is the invocation CR-M-3 needs to be correct on its own).
# Prints the hook's own stdout/stderr followed by the fake pnpm's call log, so
# a single assert_green/assert_red call can check both what the hook SAID and
# what it actually RAN. The function's own return value is the hook's exit
# code, not `cat`'s — that would silently launder every case to green.
run_hook() {
  local root="$1"
  local log="$root/pnpm.log"
  : >"$log"
  local rc
  (
    cd "$root" || exit 1
    # NVM_DIR points at an EMPTY fixture by default so the host's real
    # ~/.nvm can never rescue (or contaminate) a case; the node-pinning cases
    # below override FAKE_NVM_DIR with their own layout.
    PATH="$WS/bin:$PATH" FAKE_PNPM_LOG="$log" \
      FAKE_PNPM_FAIL_ON="${FAKE_PNPM_FAIL_ON:-}" PREPUSH_FULL="${PREPUSH_FULL:-}" \
      FAKE_NODE_VERSION="${FAKE_NODE_VERSION:-v22.23.1}" NVM_DIR="${FAKE_NVM_DIR:-$WS/no-nvm}" \
      FAKE_PNPM_VERSION="${FAKE_PNPM_VERSION:-7.32.4}" \
      ${HOOK_SHELL:-bash} "$HOOK" <<<"${FAKE_PUSH_REFS:-}"
  )
  rc=$?
  cat "$log"
  return "$rc"
}

# ── case 1: docs-only diff -> skip entirely, no pnpm call at all ───────────────
assert_green "docs-only diff -> skip (exit 0), no pnpm/turbo invocation at all" \
  --contains "no product code in diff" \
  --not-contains "pnpm " \
  -- run_hook "$(make_repo c1-docs "README.md docs/notes.md")"

# ── case 2: apps/api-only -> scoped turbo, both typecheck and test, e2e excluded
assert_green "apps/api-only diff -> scoped turbo run with --filter, e2e excluded from test" \
  --contains "turbo run typecheck --filter=" \
  --contains "turbo run test --filter=" \
  --contains "--filter=!@crm/e2e" \
  --not-contains "pnpm typecheck" \
  -- run_hook "$(make_repo c2-api "apps/api/src/foo.ts")"

# ── case 3: pnpm-lock.yaml-only -> CR-M-2's full-suite trigger, not scoped ─────
assert_green "pnpm-lock.yaml-only diff -> full suite (CR-M-2), turbo never invoked" \
  --contains "dependency/build-config file changed" \
  --contains "pnpm typecheck" \
  --contains "pnpm --filter @crm/shared test" \
  --contains "pnpm --filter @crm/landing test" \
  --not-contains "exec turbo run" \
  -- run_hook "$(make_repo c3-lock "pnpm-lock.yaml")"

# ── case 3b: a NESTED package.json (not root) still forces the full suite —
#    the CR-M-2 pattern is "(^|/)package.json$", not "^package.json$"; this is
#    the one detail in that regex most likely to regress silently ────────────
assert_green "apps/api/package.json (nested, not root) -> also forces full suite" \
  --contains "dependency/build-config file changed" \
  --not-contains "exec turbo run" \
  -- run_hook "$(make_repo c3b-nested-pkgjson "apps/api/package.json")"

# ── case 3c: pnpm-workspace.yaml -> also forces full suite (CR-M-4) ───────────
assert_green "pnpm-workspace.yaml-only diff -> full suite (CR-M-4)" \
  --contains "dependency/build-config file changed" \
  --not-contains "exec turbo run" \
  -- run_hook "$(make_repo c3c-workspace-yaml "pnpm-workspace.yaml")"

# ── case 4: apps/e2e-only -> matches product-code check (not skipped); the
#    test call's own command line still carries the e2e exclusion regardless
#    of what the diff touched, because that filter is unconditional in the
#    hook (turbo's OWN selection, verified for real in PR #653's body, is what
#    actually decides nothing runs for @crm/e2e's "test" task) ────────────────
assert_green "apps/e2e-only diff -> not skipped, test call still carries !@crm/e2e" \
  --not-contains "no product code in diff" \
  --contains "turbo run typecheck --filter=" \
  --contains "turbo run test --filter=" \
  --contains "--filter=!@crm/e2e" \
  -- run_hook "$(make_repo c4-e2e "apps/e2e/tests/foo.spec.ts")"

# ── case 4b (backlog 384): the catalog gate. CI re-extracts the catalogs and fails on a
#    difference; the hook now finds it before the push. `FAKE_PNPM_EXTRACT` makes the
#    fake `pnpm i18n:extract` change a committed catalog, which is what a forgotten
#    extract looks like ─────────────────────────────────────────────────────────
CATALOG="packages/shared/src/i18n/locales/uk/messages.po"
assert_green "product source in the diff -> catalogs re-extracted, in sync -> goes on to the tests" \
  --contains "pnpm i18n:extract" \
  --contains "turbo run test --filter=" \
  -- run_hook "$(make_repo c4b-catalog-ok "apps/web/app/foo.tsx $CATALOG")"

export FAKE_PNPM_EXTRACT="$CATALOG"
assert_red "stale catalogs -> refused before any typecheck or test, with the command to run" \
  --contains "pnpm i18n:extract" \
  --contains "commit the updated .po catalogs" \
  --not-contains "turbo run" \
  -- run_hook "$(make_repo c4c-catalog-stale "apps/api/src/foo.ts $CATALOG")"

assert_red "stale catalogs in a full-suite run -> refused as well" \
  --contains "commit the updated .po catalogs" \
  --not-contains "pnpm typecheck" \
  -- run_hook "$(make_repo c4d-catalog-full "pnpm-lock.yaml $CATALOG")"
unset FAKE_PNPM_EXTRACT

assert_green "only tests and E2E in the diff -> no catalog gate (the extractor does not read them)" \
  --not-contains "i18n:extract" \
  --contains "turbo run typecheck --filter=" \
  -- run_hook "$(make_repo c4e-catalog-skip "apps/e2e/tests/foo.spec.ts apps/web/app/foo.test.tsx apps/web/app/__tests__/bar.tsx")"

# ── case 4f (backlog 384): `routeTree.gen.ts` is gitignored and written by the web build,
#    so in a fresh worktree the web typecheck failed with TS2307 / TS7053 ────────
assert_green "no route tree + web in the diff -> web is built before the typecheck" \
  --contains "pnpm build --filter=@crm/web" \
  --contains "turbo run typecheck --filter=" \
  -- run_hook "$(make_repo c4f-routetree "apps/web/app/foo.test.tsx")"

assert_green "no route tree + shared in the diff (web is typechecked as its dependent) -> built too" \
  --contains "pnpm build --filter=@crm/web" \
  -- run_hook "$(make_repo c4g-routetree-shared "packages/shared/src/foo.spec.ts")"

assert_green "no route tree, but nothing that typechecks web -> no build" \
  --not-contains "pnpm build" \
  -- run_hook "$(make_repo c4h-routetree-api "apps/api/src/foo.ts")"

assert_green "a route tree is there -> no build" \
  --not-contains "pnpm build" \
  -- run_hook "$(make_repo c4i-routetree-present "apps/web/app/foo.test.tsx apps/web/app/routeTree.gen.ts")"

# Backlog 582 (CR-L-1 of #1729): four breakages of the code above that left this file green.
export FAKE_PNPM_FAIL_ON="i18n:extract"
assert_red "a failed extraction stops the push: unchanged catalogs prove nothing" \
  --contains "pnpm i18n:extract" \
  --not-contains "turbo run" \
  -- run_hook "$(make_repo c4k-extract-fails "apps/api/src/foo.ts $CATALOG")"
export FAKE_PNPM_FAIL_ON="build --filter=@crm/web"
assert_red "a failed web build stops the push before the typecheck" \
  --contains "pnpm build --filter=@crm/web" \
  --not-contains "turbo run" \
  -- run_hook "$(make_repo c4l-build-fails "apps/web/app/foo.test.tsx")"
unset FAKE_PNPM_FAIL_ON
assert_green "no route tree in a full-suite run -> web is built too" \
  --contains "pnpm build --filter=@crm/web" \
  --contains "pnpm typecheck" \
  -- run_hook "$(make_repo c4m-routetree-full "pnpm-lock.yaml")"
assert_green "shared source in the diff -> catalogs re-extracted" \
  --contains "pnpm i18n:extract" \
  -- run_hook "$(make_repo c4n-extract-shared "packages/shared/src/foo.ts")"

# ── case 4j (backlog 166): the checks read the working tree, the push sends the commit ──
# $1 and $2 as in make_repo, $3 = a file to edit or create after the commit.
dirty_repo() {
  local root
  root="$(make_repo "$1" "$2")"
  mkdir -p "$(dirname "$root/$3")"
  echo "an uncommitted edit" >>"$root/$3"
  printf '%s' "$root"
}

assert_red "a tracked file differs from the commit -> refused before any check, and named" \
  --contains "REFUSING" \
  --contains "apps/api/src/foo.ts" \
  --contains "commit these edits" \
  --not-contains "pnpm " \
  -- run_hook "$(dirty_repo c4j-tracked "apps/api/src/foo.ts" "apps/api/src/foo.ts")"

assert_red "an untracked spec under apps/ (vitest would run it) -> refused" \
  --contains "apps/api/src/new.spec.ts" \
  --not-contains "pnpm " \
  -- run_hook "$(dirty_repo c4k-untracked "apps/api/src/foo.ts" "apps/api/src/new.spec.ts")"

assert_red "uncommitted edits in a full-suite run -> refused as well" \
  --contains "REFUSING" \
  --not-contains "pnpm " \
  -- run_hook "$(dirty_repo c4l-full "pnpm-lock.yaml" "README.md")"

assert_green "an untracked file outside apps/ and packages/ (a screenshot, a note) -> not a reason to refuse" \
  --contains "turbo run test --filter=" \
  -- run_hook "$(dirty_repo c4m-note "apps/api/src/foo.ts" "notes.txt")"

assert_green "docs-only push with uncommitted edits -> nothing is checked, nothing is refused" \
  --contains "no product code in diff" \
  -- run_hook "$(dirty_repo c4n-docs "docs/notes.md" "docs/notes.md")"

export FAKE_PNPM_EDIT_IN_TEST="apps/api/src/foo.ts"
assert_red "a file edited while the scoped tests run -> refused at the end" \
  --contains "turbo run test --filter=" \
  --contains "files changed while the checks were running" \
  -- run_hook "$(make_repo c4o-edit-scoped "apps/api/src/foo.ts")"

assert_red "a file edited while the full suite runs -> refused at the end" \
  --contains "@crm/landing test" \
  --contains "files changed while the checks were running" \
  -- run_hook "$(make_repo c4p-edit-full "pnpm-lock.yaml apps/api/src/foo.ts")"
unset FAKE_PNPM_EDIT_IN_TEST

# ── case 4q (#1741 CR-L-1): the edit is committed too, so the tree is clean at the second look ──
export FAKE_PNPM_EDIT_IN_TEST="apps/api/src/foo.ts" FAKE_PNPM_COMMIT_IN_TEST=1
assert_red "an edit made and committed while the scoped tests run -> refused at the end" \
  --contains "turbo run test --filter=" \
  --contains "HEAD moved while the checks were running" \
  -- run_hook "$(make_repo c4q-commit-scoped "apps/api/src/foo.ts")"

assert_red "an edit made and committed while the full suite runs -> refused at the end" \
  --contains "@crm/landing test" \
  --contains "HEAD moved while the checks were running" \
  -- run_hook "$(make_repo c4r-commit-full "pnpm-lock.yaml apps/api/src/foo.ts")"
unset FAKE_PNPM_EDIT_IN_TEST FAKE_PNPM_COMMIT_IN_TEST

# ── case 4s (#1741 CR-L-2): what is pushed comes on stdin ──
ZERO=0000000000000000000000000000000000000000
OTHER=1111111111111111111111111111111111111111
export FAKE_PUSH_REFS="(delete) $ZERO refs/heads/old $OTHER"
assert_green "a push that only deletes a remote branch, from a dirty product branch -> no checks" \
  --contains "only deletes refs" \
  --not-contains "pnpm " \
  -- run_hook "$(dirty_repo c4s-delete "apps/api/src/foo.ts" "apps/api/src/foo.ts")"

export FAKE_PUSH_REFS="(delete) $ZERO refs/heads/old $OTHER
refs/heads/other $OTHER refs/heads/other $ZERO"
assert_green "a delete together with a real push -> the checks run" \
  --contains "turbo run test --filter=" \
  -- run_hook "$(make_repo c4t-delete-and-push "apps/api/src/foo.ts")"

export FAKE_PUSH_REFS="refs/heads/other $OTHER refs/heads/other $ZERO"
assert_red "another ref pushed from a dirty product branch -> refused with advice that fits" \
  --contains "you push another ref" \
  --not-contains "commit these edits" \
  --not-contains "pnpm " \
  -- run_hook "$(dirty_repo c4u-other "apps/api/src/foo.ts" "apps/api/src/foo.ts")"

root="$(dirty_repo c4v-tag "apps/api/src/foo.ts" "apps/api/src/foo.ts")"
git -C "$root" -c user.name=t -c user.email=t@example.invalid -c tag.gpgsign=false tag -a -m t v1
FAKE_PUSH_REFS="refs/tags/v1 $(git -C "$root" rev-parse v1) refs/tags/v1 $ZERO"
assert_red "an annotated tag of HEAD is HEAD, not another ref" \
  --contains "commit these edits" \
  -- run_hook "$root"

# ── case 4x (#1747 CR-L-1): git prints an expression as typed, and it may contain spaces ──
root="$(make_repo c4x-expression "apps/api/src/foo.ts")"
FAKE_PUSH_REFS="HEAD^{/bump 0 deps} $(git -C "$root" rev-parse HEAD) refs/heads/n $ZERO"
assert_green "a local ref with spaces is a push of HEAD, not a delete and not another ref" \
  --contains "turbo run test --filter=" \
  --not-contains "only deletes refs" \
  --not-contains "does not check that ref" \
  -- run_hook "$root"

# ── case 4y (#1747 CR-L-2) ──
FAKE_PUSH_REFS="refs/heads/other $OTHER refs/heads/other $ZERO"
assert_green "another ref pushed from a docs-only branch -> says that the ref is not checked" \
  --contains "does not check that ref" \
  -- run_hook "$(make_repo c4y-other-docs "docs/a.md")"
unset FAKE_PUSH_REFS

# ── case 4w (#1741 CR-L-3): git quotes a non-ASCII path unless told not to ──
assert_green "the only product file has a non-ASCII name -> the checks run" \
  --contains "turbo run test --filter=" \
  -- run_hook "$(make_repo c4w-non-ascii "apps/api/src/тест.ts")"

# ── case 4z (#1747 CR-L-3): a quoted name, and a file that leaves apps/ ──
assert_green "the only product file has a double quote in its name -> the checks run" \
  --contains "turbo run test --filter=" \
  -- run_hook "$(make_repo c4z-quote 'apps/api/src/quo"te.ts')"

assert_green "a package.json below a directory with a double quote -> the full suite" \
  --contains "@crm/landing test" \
  -- run_hook "$(make_repo c4z-quote-end 'apps/we"b/package.json')"

root="$(make_repo c4z-move "apps/api/src/foo.ts")"
git -C "$root" update-ref refs/remotes/origin/main HEAD
mkdir -p "$root/docs"
git -C "$root" mv apps/api/src/foo.ts docs/foo.ts
git -C "$root" commit -q -m "move out of apps"
assert_green "a product file moved out of apps/ -> the checks run" \
  --contains "turbo run test --filter=" \
  -- run_hook "$root"

# ── case 5: PREPUSH_FULL=1 -> full suite regardless of diff, turbo never called
export PREPUSH_FULL=1
assert_green "PREPUSH_FULL=1 -> full unscoped suite regardless of diff" \
  --contains "PREPUSH_FULL=1" \
  --contains "pnpm typecheck" \
  --contains "pnpm --filter @crm/shared test" \
  --contains "pnpm --filter @crm/api test" \
  --contains "pnpm --filter @crm/web test" \
  --contains "pnpm --filter @crm/landing test" \
  --not-contains "exec turbo run" \
  -- run_hook "$(make_repo c5-full "apps/api/src/foo.ts")"
unset PREPUSH_FULL

# ── case 6: no origin/main ref -> merge-base unresolvable -> full-suite fallback
assert_green "no origin/main ref -> merge-base unresolvable, falls back to full suite" \
  --contains "could not resolve merge-base" \
  --contains "pnpm typecheck" \
  --contains "pnpm --filter @crm/landing test" \
  -- run_hook "$(make_repo_no_origin c6-noorigin)"

# ── case 7 (THE case CR-M-5 exists for): a test failure inside the scoped run
#    makes the hook exit non-zero, AND stops the rest of the chain ────────────
export FAKE_PNPM_FAIL_ON="@crm/api test"
assert_red "a failing test in a full-suite run makes the hook exit non-zero (CR-M-5)" \
  --contains "pnpm --filter @crm/api test" \
  --not-contains "@crm/web test" \
  --not-contains "@crm/landing test" \
  -- run_hook "$(make_repo c7-fail-mid "pnpm-lock.yaml")"
unset FAKE_PNPM_FAIL_ON

# ── case 8 (CR-M-3's exact regression): a failing `pnpm typecheck` must abort
#    BEFORE any `pnpm --filter ... test` call runs at all — this is the branch
#    that was silently wrong without an explicit `set -e`: without it, `bash
#    .husky/pre-push` would let `pnpm typecheck`'s failure be outrun by the
#    `&&`-chain right after it and still exit 0 if all four tests passed ──────
export PREPUSH_FULL=1
export FAKE_PNPM_FAIL_ON="typecheck"
assert_red "PREPUSH_FULL=1 + failing typecheck -> exits before ANY test call runs" \
  --not-contains "@crm/shared test" \
  --not-contains "@crm/api test" \
  --not-contains "@crm/web test" \
  --not-contains "@crm/landing test" \
  -- run_hook "$(make_repo c8-typecheck-fail "")"
unset PREPUSH_FULL FAKE_PNPM_FAIL_ON

# ── cases 9-14: the hook runs on the project's Node, or refuses (2026-10-17) ───
# Incident: the hook inherited the caller's `node` (Node 20 in the agent sandbox);
# @crm/shared + @crm/api uk-catalog specs fail on anything but Node 22 (see the
# ensure_node header in .husky/pre-push). Every red case below FAILS if ensure_node
# is reverted: the hook would then run pnpm under the wrong node and exit 0.

# case 9: wrong node, nothing to switch to, SCOPED path -> loud refusal, and the
# gate never starts (no pnpm call at all -- not even typecheck).
export FAKE_NODE_VERSION="v20.15.1"
assert_red "node v20 + no v22 install, scoped path -> refuses loudly, pnpm never runs" \
  --contains "REFUSING" \
  --contains "nvm use 22" \
  --not-contains "pnpm " \
  -- run_hook "$(make_repo c9-node20-scoped "apps/api/src/foo.ts")"

# case 9b: same, full-suite path (the OTHER call site of ensure_node).
assert_red "node v20 + no v22 install, full-suite path -> refuses loudly, pnpm never runs" \
  --contains "REFUSING" \
  --not-contains "pnpm typecheck" \
  -- run_hook "$(make_repo c9b-node20-full "pnpm-lock.yaml")"

# case 10: a docs-only push needs no node, so it must not be refused over one.
assert_green "node v20 + docs-only diff -> still skips cleanly (the check is lazy)" \
  --contains "no product code in diff" \
  --not-contains "REFUSING" \
  -- run_hook "$(make_repo c10-node20-docs "docs/notes.md")"

# case 11: wrong node on PATH, a right one in the nvm layout -> the hook switches,
# SAYS so, and the child process really runs under it. Picks the NEWEST satisfying
# install, skipping both the wrong major (v20) and the one below the engines
# minimum (v22.4.0 < 22.19).
NVM_OK="$WS/nvm-ok"
make_nvm "$NVM_OK" v20.15.1 v22.4.0 v22.19.0 v22.23.1
export FAKE_NVM_DIR="$NVM_OK"
assert_green "node v20 on PATH + v22 in nvm -> switches to the newest satisfying v22 and says so" \
  --contains "using $NVM_OK/versions/node/v22.23.1/bin" \
  --contains "node-seen v22.23.1" \
  --not-contains "node-seen v20" \
  --not-contains "REFUSING" \
  -- run_hook "$(make_repo c11-switch "apps/api/src/foo.ts")"

# case 12: the only v22 installs are below the engines minimum -> refuse, do not
# settle for "a v22".
NVM_OLD="$WS/nvm-old"
make_nvm "$NVM_OLD" v22.4.0 v22.18.9
export FAKE_NVM_DIR="$NVM_OLD"
assert_red "only v22 installs below the engines minimum (>=22.19) -> refuses" \
  --contains "REFUSING" \
  --not-contains "pnpm " \
  -- run_hook "$(make_repo c12-too-old "apps/api/src/foo.ts")"
unset FAKE_NVM_DIR

# case 13: engines is "<23" -- a NEWER major is as wrong as an older one.
export FAKE_NODE_VERSION="v24.13.0"
assert_red "node v24 (above engines <23), no v22 install -> refuses" \
  --contains "REFUSING" \
  --not-contains "pnpm " \
  -- run_hook "$(make_repo c13-node24 "apps/api/src/foo.ts")"

# case 14: a node that satisfies the contract is left completely alone.
export FAKE_NODE_VERSION="v22.19.0"
assert_green "node v22.19.0 (exactly the engines minimum) -> no switch, no refusal" \
  --not-contains "using " \
  --not-contains "REFUSING" \
  --contains "node-seen v22.19.0" \
  -- run_hook "$(make_repo c14-node-ok "apps/api/src/foo.ts")"
unset FAKE_NODE_VERSION

# ── cases 15-16 (CR-M-2): the sort must be NUMERIC -- the property this fix exists for.
# The fixtures above (minors 4, 19, 23) order identically under a lexical sort, so
# they pinned nothing. These pairs order DIFFERENTLY lexically ("9" > "10"), so a
# lexical `sort -r` (or per-key lexical) picks the older install and goes red.
export FAKE_NODE_VERSION="v20.15.1"
NVM_MINOR="$WS/nvm-minor"
make_nvm "$NVM_MINOR" v22.9.0 v22.10.0
export FAKE_NVM_DIR="$NVM_MINOR"
# engines ">=22" (declared minimum 0) so BOTH installs qualify and only the order decides.
assert_green "minor pair v22.9.0 vs v22.10.0 -> numeric order picks v22.10.0" \
  --contains "using $NVM_MINOR/versions/node/v22.10.0/bin" \
  --contains "node-seen v22.10.0" \
  --not-contains "node-seen v22.9.0" \
  -- run_hook "$(FAKE_ENGINES=">=22" make_repo c15-sort-minor "apps/api/src/foo.ts")"

NVM_PATCH="$WS/nvm-patch"
make_nvm "$NVM_PATCH" v22.19.9 v22.19.10
export FAKE_NVM_DIR="$NVM_PATCH"
assert_green "patch pair v22.19.9 vs v22.19.10 -> numeric order picks v22.19.10" \
  --contains "using $NVM_PATCH/versions/node/v22.19.10/bin" \
  --contains "node-seen v22.19.10" \
  --not-contains "node-seen v22.19.9" \
  -- run_hook "$(make_repo c16-sort-patch "apps/api/src/foo.ts")"
unset FAKE_NVM_DIR

# ── cases 17-24 (CR-M-1): the engines minimum is parsed from engines.node, and a
# miss REFUSES instead of degrading to "any v22". Node v22.5.0 is on PATH, no nvm.
export FAKE_NODE_VERSION="v22.5.0"
assert_red "engines '>=22.19 <23' + an earlier '>=22.1.0' decoy block -> decoy cannot mask it; v22.5.0 refused" \
  --contains "REFUSING" \
  --not-contains "pnpm " \
  -- run_hook "$(FAKE_DECOY=1 make_repo c17-decoy "apps/api/src/foo.ts")"

assert_red "engines '^22.19.0' -> minimum 19 understood; v22.5.0 refused" \
  --contains "REFUSING" \
  --not-contains "pnpm " \
  -- run_hook "$(FAKE_ENGINES="^22.19.0" make_repo c18-caret "apps/api/src/foo.ts")"

assert_red "engines '22.19' -> minimum 19 understood; v22.5.0 refused" \
  --contains "REFUSING" \
  --not-contains "pnpm " \
  -- run_hook "$(FAKE_ENGINES="22.19" make_repo c19-bare "apps/api/src/foo.ts")"

assert_red "engines '~22.19.0' -> minimum 19 understood; v22.5.0 refused" \
  --contains "REFUSING" \
  --not-contains "pnpm " \
  -- run_hook "$(FAKE_ENGINES="~22.19.0" make_repo c20-tilde "apps/api/src/foo.ts")"

assert_red "engines 'latest' (undeterminable) -> refuses loudly, naming the field" \
  --contains "REFUSING" \
  --contains "engines.node" \
  --not-contains "pnpm " \
  -- run_hook "$(FAKE_ENGINES="latest" make_repo c21-unparseable "apps/api/src/foo.ts")"

assert_red "engines '>=22.19 || >=24' (alternation, ambiguous) -> refuses loudly" \
  --contains "engines.node" \
  --not-contains "pnpm " \
  -- run_hook "$(FAKE_ENGINES=">=22.19 || >=24" make_repo c22-alternation "apps/api/src/foo.ts")"

# The author DECLARING no minor-level minimum is determinable, not a miss.
assert_green "engines '22.x' -> declared minimum 0; v22.5.0 accepted" \
  --not-contains "REFUSING" \
  --contains "node-seen v22.5.0" \
  -- run_hook "$(FAKE_ENGINES="22.x" make_repo c23-x "apps/api/src/foo.ts")"

assert_green "engines '>=22' -> declared minimum 0; v22.5.0 accepted" \
  --not-contains "REFUSING" \
  --contains "node-seen v22.5.0" \
  -- run_hook "$(FAKE_ENGINES=">=22" make_repo c24-ge-major "apps/api/src/foo.ts")"

export FAKE_NODE_VERSION="v22.19.0"
assert_green "engines '^22.19.0' + node v22.19.0 -> accepted (the parse is not merely refusing everything)" \
  --not-contains "REFUSING" \
  --contains "node-seen v22.19.0" \
  -- run_hook "$(FAKE_ENGINES="^22.19.0" make_repo c25-caret-ok "apps/api/src/foo.ts")"
unset FAKE_NODE_VERSION

# ── case 26 (CR-L-1): a RELATIVE NVM_DIR must not become a relative PATH entry.
export FAKE_NODE_VERSION="v20.15.1"
REL_ROOT="$(make_repo c26-relative-nvm "apps/api/src/foo.ts")"
make_nvm "$REL_ROOT/rel-nvm" v22.23.1
export FAKE_NVM_DIR="rel-nvm"
assert_green "relative NVM_DIR -> resolved to an absolute PATH entry before use" \
  --contains "using /" \
  --contains "rel-nvm/versions/node/v22.23.1/bin" \
  --contains "node-seen v22.23.1" \
  -- run_hook "$REL_ROOT"
unset FAKE_NVM_DIR

# ── case 27 (CR-L-4): the switched-to install's global pnpm can shadow the pinned
# one; the hook verifies the packageManager pin after a switch and refuses on a
# mismatch. With no switch (node already right) pnpm resolution is untouched, so
# a different pnpm there is not this hook's business.
make_nvm "$WS/nvm-pnpm" v22.23.1
export FAKE_NVM_DIR="$WS/nvm-pnpm"
export FAKE_PNPM_VERSION="8.15.0"
assert_red "switch to v22 whose pnpm (8.15.0) shadows the pinned pnpm@7.32.4 -> refuses" \
  --contains "REFUSING" \
  --contains "pnpm@7.32.4" \
  --not-contains "pnpm exec" \
  -- run_hook "$(make_repo c27-pnpm-shadow "apps/api/src/foo.ts")"
unset FAKE_NVM_DIR
export FAKE_NODE_VERSION="v22.23.1"
assert_green "node already v22 + a different pnpm -> not checked (no switch happened)" \
  --not-contains "REFUSING" \
  -- run_hook "$(make_repo c28-pnpm-noswitch "apps/api/src/foo.ts")"
unset FAKE_PNPM_VERSION FAKE_NODE_VERSION

# ── cases 29-31 (CR-L-2): husky invokes hooks as `sh -e "$s"` (.husky/_/h), not
# `bash`. The refusal and the switch must behave identically under it.
export HOOK_SHELL="sh -e"
export FAKE_NODE_VERSION="v20.15.1"
assert_red "[sh -e] node v20 + no v22 install, scoped path -> refuses, pnpm never runs" \
  --contains "REFUSING" \
  --not-contains "pnpm " \
  -- run_hook "$(make_repo c29-sh-refuse-scoped "apps/api/src/foo.ts")"

assert_red "[sh -e] node v20 + no v22 install, full-suite path -> refuses, pnpm never runs" \
  --contains "REFUSING" \
  --not-contains "pnpm typecheck" \
  -- run_hook "$(make_repo c30-sh-refuse-full "pnpm-lock.yaml")"

export FAKE_NVM_DIR="$NVM_OK"
assert_green "[sh -e] node v20 + v22 in nvm -> switches to the newest satisfying v22" \
  --contains "using $NVM_OK/versions/node/v22.23.1/bin" \
  --contains "node-seen v22.23.1" \
  --not-contains "REFUSING" \
  -- run_hook "$(make_repo c31-sh-switch "apps/api/src/foo.ts")"
unset FAKE_NVM_DIR HOOK_SHELL FAKE_NODE_VERSION

# ── case 32 (CR-M-3): a corepack-style pin carries an integrity suffix
# ("pnpm@7.32.4+sha512.<hex>"); `pnpm --version` prints only "7.32.4". The suffix
# must be stripped, or every push from a switched shell would refuse with a
# misleading "shadows" message the moment the pin moves to corepack's format.
export FAKE_NODE_VERSION="v20.15.1"
export FAKE_NVM_DIR="$NVM_OK"
assert_green "corepack pin 'pnpm@7.32.4+sha512.<hex>' + matching pnpm after a switch -> accepted" \
  --contains "node-seen v22.23.1" \
  --not-contains "REFUSING" \
  --not-contains "shadows" \
  -- run_hook "$(FAKE_PM="pnpm@7.32.4+sha512.0a1b2c3d4e5f60718293a4b5c6d7e8f9" make_repo c32-corepack-pin "apps/api/src/foo.ts")"

# The strip must not turn the check off: a suffixed pin still catches a real mismatch.
export FAKE_PNPM_VERSION="8.15.0"
assert_red "corepack pin + a DIFFERENT pnpm (8.15.0) after a switch -> still refuses, naming the bare version" \
  --contains "REFUSING" \
  --contains "pnpm@7.32.4 --" \
  -- run_hook "$(FAKE_PM="pnpm@7.32.4+sha512.0a1b2c3d4e5f60718293a4b5c6d7e8f9" make_repo c33-corepack-mismatch "apps/api/src/foo.ts")"
unset FAKE_PNPM_VERSION FAKE_NVM_DIR

# ── cases 34-36 (CR-L-5): the engines scan is bounded by the engines object's OWN
# braces. Node v22.5.0 on PATH, no nvm; a later "volta" block carries a decoy node.
export FAKE_NODE_VERSION="v22.5.0"
assert_red "empty one-line engines {} + a later volta node '22.1.0' -> refuses (decoy not read)" \
  --contains "engines.node" \
  --not-contains "pnpm " \
  -- run_hook "$(FAKE_PKG_RAW='{
  "packageManager": "pnpm@7.32.4",
  "engines": {},
  "volta": { "node": "22.1.0" }
}' make_repo c34-empty-engines "apps/api/src/foo.ts")"

assert_red "one-line engines with no node key + a later volta node -> refuses (decoy not read)" \
  --contains "engines.node" \
  --not-contains "pnpm " \
  -- run_hook "$(FAKE_PKG_RAW='{
  "packageManager": "pnpm@7.32.4",
  "engines": { "pnpm": "7" },
  "volta": { "node": "22.1.0" }
}' make_repo c35-no-node-key "apps/api/src/foo.ts")"

# A later "node" on the SAME line as a one-line engines must not win over engines.node:
# engines says >=22.5 (v22.5.0 satisfies it); the decoy "22.19.0" would refuse it.
assert_green "one-line engines {node >=22.5} followed on the same line by a volta node '22.19.0' -> engines.node wins" \
  --not-contains "REFUSING" \
  --contains "node-seen v22.5.0" \
  -- run_hook "$(FAKE_PKG_RAW='{
  "packageManager": "pnpm@7.32.4",
  "engines": { "node": ">=22.5" }, "volta": { "node": "22.19.0" }
}' make_repo c36-same-line-decoy "apps/api/src/foo.ts")"

# Minified package.json (everything on one line) with a later volta decoy: the scan
# must stop at engines' own closing brace -> minimum 19 -> v22.5.0 refused.
assert_red "minified package.json: engines {node >=22.19} then volta node '22.1.0' -> decoy not read, v22.5.0 refused" \
  --contains "REFUSING" \
  --not-contains "pnpm " \
  -- run_hook "$(FAKE_PKG_RAW='{"packageManager":"pnpm@7.32.4","engines":{"node":">=22.19 <23","pnpm":"7.32.4"},"volta":{"node":"22.1.0"}}' make_repo c37-minified "apps/api/src/foo.ts")"

# Braces and escaped quotes INSIDE strings must not move the object boundaries: a
# description that merely looks like an engines key, and a "}" string value inside
# engines. Parsed correctly -> ^22.19.0 (minimum 19): v22.19.0 accepted.
export FAKE_NODE_VERSION="v22.19.0"
assert_green "braces / escaped quotes inside strings do not confuse the engines scan -> ^22.19.0 read, v22.19.0 accepted" \
  --not-contains "REFUSING" \
  --contains "node-seen v22.19.0" \
  -- run_hook "$(FAKE_PKG_RAW='{ "description": "an \"engines\": { fake } string", "engines": { "x": "}", "node": "^22.19.0" } }' make_repo c38-strings "apps/api/src/foo.ts")"

# The REAL repo package.json through the same parser: its engines (">=22.19 <23")
# must read as minimum 19 -- v22.19.0 accepted above the floor, v22.5.0 refused below.
REAL_PKG="$(cat "$REPO_ROOT/package.json")"
export FAKE_NODE_VERSION="v22.19.0"
assert_green "the repo's real package.json: node v22.19.0 satisfies its engines" \
  --not-contains "REFUSING" \
  --contains "node-seen v22.19.0" \
  -- run_hook "$(FAKE_PKG_RAW="$REAL_PKG" make_repo c39-real-pkg-ok "apps/api/src/foo.ts")"
export FAKE_NODE_VERSION="v22.5.0"
assert_red "the repo's real package.json: node v22.5.0 is below its engines minimum" \
  --contains "REFUSING" \
  --not-contains "pnpm " \
  -- run_hook "$(FAKE_PKG_RAW="$REAL_PKG" make_repo c40-real-pkg-low "apps/api/src/foo.ts")"
unset FAKE_NODE_VERSION

guard_test_summary "test-husky-pre-push.sh"
