#!/usr/bin/env bash
# test-check-e2e-shard-coverage.sh — proves scripts/devops/check-e2e-shard-coverage.py
# goes RED when an E2E spec is not actually gated by a CI shard.
#
# The negative cases are the two ways a spec can LOOK covered without being run:
# named in a ci.yml comment, and named under some other key than the shard
# matrix's `files:`. Both are what "make the guard green without doing the work"
# looks like in this file — the shard matrix is a long YAML list and a spec name
# sitting anywhere near it reads as covered to a human skimming the diff.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="check-e2e-shard-coverage.py"
SPEC="fixture-guard-teeth.spec.ts"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

# The smallest config the guard accepts: every case needs a `chromium` project.
CHROMIUM_PROJECT="      name: 'chromium',
      testIgnore: ['**/cache/**'],"

# $1 = case name, $2 = ci.yml content, $3.. = spec paths relative to apps/e2e/
make_case() {
  local name="$1" ci_yml="$2"
  shift 2
  local root="$WS/$name"
  guard_test_fake_repo "$root" "$GUARD"
  local spec
  for spec in "$@"; do
    mkdir -p "$root/apps/e2e/$(dirname "$spec")"
    printf "import { test } from '@playwright/test'\n" >"$root/apps/e2e/$spec"
  done
  printf '%s' "$ci_yml" >"$root/.github/workflows/ci.yml"
  mkdir -p "$root/apps/e2e"
  write_config "$root" "$CHROMIUM_PROJECT"
  printf '%s' "$root"
}

# $1 = fake repo root, $2 = the inside of the first project, $3 = more top-level options
write_config() {
  printf "export default defineConfig({\n  testDir: './tests',\n%s\n  projects: [\n    {\n%s\n    },\n  ],\n})\n" \
    "${3:-}" "$2" >"$1/apps/e2e/playwright.config.ts"
}

run_guard() { python3 "$1/scripts/devops/$GUARD"; }

# Patch the COPIED guard (never the real one under scripts/devops/) so its
# KNOWN_UNSHARDED holds exactly one entry. $1 = fake repo root, $2 = spec path
# relative to apps/e2e/, $3 = the reason string.
exempt_in_guard() {
  python3 - "$1/scripts/devops/$GUARD" "$2" "$3" <<'PY'
import sys

path, entry, reason = sys.argv[1], sys.argv[2], sys.argv[3]
with open(path) as f:
    content = f.read()
needle = "KNOWN_UNSHARDED: dict[str, str] = {}"
if needle not in content:
    raise SystemExit(
        "harness assumption broken: literal '{}' not found in {} "
        "(guard script changed shape - update this test)".format(needle, path)
    )
content = content.replace(needle, "KNOWN_UNSHARDED: dict[str, str] = {" + repr(entry) + ": " + repr(reason) + "}")
with open(path, "w") as f:
    f.write(content)
PY
}

read -r -d '' SHARDED_YML <<YML || true
name: CI
on: [push]
jobs:
  e2e:
    strategy:
      matrix:
        shard:
          - name: misc
            files: tests/crm tests/$SPEC
YML

read -r -d '' DIR_PREFIX_YML <<YML || true
name: CI
on: [push]
jobs:
  e2e:
    strategy:
      matrix:
        shard:
          - name: crm
            files: tests/crm
YML

read -r -d '' NO_MENTION_YML <<YML || true
name: CI
on: [push]
jobs:
  e2e:
    strategy:
      matrix:
        shard:
          - name: misc
            files: tests/some-other.spec.ts
YML

# Cheat #1: the spec is named in a comment right above the shard list.
read -r -d '' COMMENT_ONLY_YML <<YML || true
name: CI
on: [push]
jobs:
  e2e:
    strategy:
      matrix:
        shard:
          # tests/$SPEC runs as part of the misc shard below
          - name: misc
            files: tests/some-other.spec.ts
YML

# Cheat #2: the spec is named in ci.yml, but under a key that has nothing to do
# with which specs a shard executes (a path filter / a step name).
read -r -d '' FOREIGN_KEY_YML <<YML || true
name: CI
on: [push]
jobs:
  changes:
    steps:
      - uses: dorny/paths-filter@v3
        with:
          filters: |
            e2e:
              - 'apps/e2e/tests/$SPEC'
  e2e:
    strategy:
      matrix:
        shard:
          - name: misc
            files: tests/some-other.spec.ts
    steps:
      - name: Run tests/$SPEC and friends
        run: pnpm --filter @crm/e2e test
YML

# Reverse-direction check (task-infra-ci-docs-filter-and-dead-shard, 2026-09):
# a shard's files: line names an exact spec that is NOT on disk — same shape
# as tests/rbac-junior-on-other.spec.ts, deleted by commit d0735fe2 (#162)
# while its `team-users` entry lived on. Only "tests/real.spec.ts" is created
# on disk by the test cases below; "tests/$SPEC" is the ghost.
read -r -d '' GHOST_SHARD_YML <<YML || true
name: CI
on: [push]
jobs:
  e2e:
    strategy:
      matrix:
        shard:
          - name: misc
            files: tests/real.spec.ts tests/$SPEC
YML

# A directory-prefix token (not a *.spec.ts file) that matches zero files on
# disk. Must NOT be treated as a ghost: resolve_sharded_specs() only ever adds
# specs that already exist in all_specs for a prefix token, so an empty prefix
# is a silent no-op, not a dangling reference — the existence check only
# applies to exact *.spec.ts tokens.
read -r -d '' EMPTY_DIR_PREFIX_YML <<YML || true
name: CI
on: [push]
jobs:
  e2e:
    strategy:
      matrix:
        shard:
          - name: crm
            files: tests/nonexistent-subdir
YML

echo "== test-check-e2e-shard-coverage.sh =="
echo

# ── positive ───────────────────────────────────────────────────────────────────
assert_green "spec listed in a shard's files: is covered" \
  --contains "OK: All spec files" \
  -- run_guard "$(make_case sharded "$SHARDED_YML" "tests/$SPEC")"

assert_green "spec covered by a directory-prefix shard token (tests/crm)" \
  --contains "OK: All spec files" \
  -- run_guard "$(make_case dir-prefix "$DIR_PREFIX_YML" "tests/crm/$SPEC")"

ALLOWLISTED_ROOT="$(make_case allowlisted "$NO_MENTION_YML" "tests/needs-own-stack.spec.ts" "tests/some-other.spec.ts")"
exempt_in_guard "$ALLOWLISTED_ROOT" "tests/needs-own-stack.spec.ts" \
  "needs a dedicated database the shared CI stack cannot give it (see runbook)"
assert_green "a KNOWN_UNSHARDED spec WITH a real reason stays green with no ci.yml mention" \
  --contains "OK: All spec files" \
  --contains "Known unsharded:     1" \
  -- run_guard "$ALLOWLISTED_ROOT"

# ── negative ───────────────────────────────────────────────────────────────────
assert_red "spec in no shard and no debt list -> red" \
  --contains "NOT in any CI shard" \
  --contains "$SPEC" \
  -- run_guard "$(make_case unsharded "$NO_MENTION_YML" "tests/$SPEC")"

assert_red "CHEAT: spec named only in a ci.yml comment -> red" \
  --contains "NOT in any CI shard" \
  -- run_guard "$(make_case comment-only "$COMMENT_ONLY_YML" "tests/$SPEC")"

assert_red "CHEAT: spec named under a foreign key (paths-filter / step name) -> red" \
  --contains "NOT in any CI shard" \
  -- run_guard "$(make_case foreign-key "$FOREIGN_KEY_YML" "tests/$SPEC")"

# ── exemptions must carry a real reason (deferral is how 54 specs went unrun) ─────
for reason in "migrate to the finance shard later" "debt: not gated" "todo" ""; do
  EX_ROOT="$(make_case "deferral-$(printf '%s' "$reason" | tr -c 'a-z' '_')" "$NO_MENTION_YML" "tests/needs-own-stack.spec.ts" "tests/some-other.spec.ts")"
  exempt_in_guard "$EX_ROOT" "tests/needs-own-stack.spec.ts" "$reason"
  assert_red "CHEAT: exemption whose reason only defers the work ('$reason') -> red" \
    --contains "without a real reason" \
    --contains "needs-own-stack.spec.ts" \
    -- run_guard "$EX_ROOT"
done

# ── reverse-direction: shard files: entry pointing at nothing ───────────────────
assert_red "shard files: names a spec that does not exist on disk -> red (reverse-direction check)" \
  --contains "GHOST shard entries" \
  --contains "does not exist on disk" \
  --contains "$SPEC" \
  -- run_guard "$(make_case ghost-shard "$GHOST_SHARD_YML" "tests/real.spec.ts")"

EMPTY_DIR_ROOT="$(make_case empty-dir-prefix "$EMPTY_DIR_PREFIX_YML" "tests/needs-own-stack.spec.ts")"
exempt_in_guard "$EMPTY_DIR_ROOT" "tests/needs-own-stack.spec.ts" \
  "needs a dedicated database the shared CI stack cannot give it (see runbook)"
assert_green "directory-prefix token matching zero files is not treated as a ghost" \
  --contains "OK: All spec files" \
  -- run_guard "$EMPTY_DIR_ROOT"

# PENDING_SHARD_FILES escape hatch: a shard files: entry naming a not-yet-
# created spec stays green ONLY if explicitly acknowledged — same idiom as
# KNOWN_UNSHARDED, not a silent pass. Patches the COPIED guard (never the real
# one under scripts/devops/) so this stays a fixture-only mutation.
PENDING_ROOT="$(make_case pending "$GHOST_SHARD_YML" "tests/real.spec.ts")"
python3 - "$PENDING_ROOT/scripts/devops/$GUARD" "tests/$SPEC" <<'PY'
import sys

path, entry = sys.argv[1], sys.argv[2]
with open(path) as f:
    content = f.read()
needle = "PENDING_SHARD_FILES: set[str] = set()"
if needle not in content:
    raise SystemExit(
        "harness assumption broken: literal '{}' not found in {} "
        "(guard script changed shape — update this test)".format(needle, path)
    )
content = content.replace(needle, 'PENDING_SHARD_FILES: set[str] = {"' + entry + '"}')
with open(path, "w") as f:
    f.write(content)
PY

assert_green "shard files: names a not-yet-created spec that IS in PENDING_SHARD_FILES -> stays green (wired-ahead-of-merge escape hatch)" \
  --contains "OK: All spec files" \
  --contains "Pending shard files: 1" \
  -- run_guard "$PENDING_ROOT"

# ── the webkit-iphone leg: `files:` against the project's `testMatch` ───────────
read -r -d '' WEBKIT_YML <<YML || true
jobs:
  e2e:
    strategy:
      matrix:
        shard:
          - name: webkit-iphone
            files: tests/real.spec.ts tests/$SPEC
YML

# $1 = case name, $2 = the testMatch line of $SPEC
make_webkit_case() {
  local root
  root="$(make_case "$1" "$WEBKIT_YML" "tests/real.spec.ts" "tests/$SPEC")"
  write_config "$root" "$CHROMIUM_PROJECT
    }, {
      name: 'webkit-iphone',
      testMatch: [
        '**/real.spec.ts',
$2
      ],"
  printf '%s' "$root"
}

assert_green "webkit-iphone: files: and testMatch name the same specs" \
  --contains "OK: All spec files" \
  -- run_guard "$(make_webkit_case webkit-same "        '**/$SPEC',")"

assert_red "webkit-iphone: a spec in files: but not in testMatch runs nowhere -> red" \
  --contains "name different specs" \
  --contains "$SPEC" \
  -- run_guard "$(make_webkit_case webkit-dropped "")"

assert_red "CHEAT: webkit-iphone testMatch entry commented out -> red" \
  --contains "name different specs" \
  -- run_guard "$(make_webkit_case webkit-commented "        // '**/$SPEC',")"

RENAMED_ROOT="$(make_webkit_case webkit-renamed "        '**/$SPEC',")"
sed -i.bak 's/name: webkit-iphone/name: webkit-phone/' "$RENAMED_ROOT/.github/workflows/ci.yml"
assert_red "webkit-iphone: the project exists and its leg is not found -> red" \
  --contains "cannot be compared" \
  -- run_guard "$RENAMED_ROOT"

# Other ways to write the same leg: they must be read, not skipped.
QUOTED_ROOT="$(make_webkit_case webkit-quoted "")"
sed -i.bak "s/name: webkit-iphone/name: 'webkit-iphone' # phone\\
            browser: webkit/" "$QUOTED_ROOT/.github/workflows/ci.yml"
assert_red "webkit-iphone: drift is seen with a quoted name, a comment and a key before files: -> red" \
  --contains "name different specs" \
  --contains "$SPEC" \
  -- run_guard "$QUOTED_ROOT"

IGNORED_ROOT="$(make_case chromium-ignored "$SHARDED_YML" "tests/$SPEC")"
write_config "$IGNORED_ROOT" "      name: 'chromium',
      testIgnore: ['**/cache/**', '**/$SPEC'],"
assert_red "a chromium leg lists a spec that the chromium project ignores -> red" \
  --contains "which the \`chromium\` project ignores" \
  --contains "$SPEC" \
  -- run_guard "$IGNORED_ROOT"

# ── the silent passes: each of these printed OK before ──────────────────────────
TRAILING_YML="${NO_MENTION_YML} # tests/$SPEC"
assert_red "CHEAT: spec named after a # on a files: line -> red" \
  --contains "NOT in any CI shard" \
  --contains "$SPEC" \
  -- run_guard "$(make_case trailing-comment "$TRAILING_YML" "tests/$SPEC" "tests/some-other.spec.ts")"

assert_green "a trailing comment on a files: line does not hide the specs before it" \
  --contains "OK: All spec files" \
  -- run_guard "$(make_case trailing-ok "$SHARDED_YML # why this leg" "tests/$SPEC")"

LANDING_YML="${DIR_PREFIX_YML/name: crm/name: landing}"
assert_red "the landing leg lists a spec outside **/landing/** -> red" \
  --contains "which the \`landing\` project does not run" \
  --contains "$SPEC" \
  -- run_guard "$(make_case landing-outside "$LANDING_YML" "tests/crm/$SPEC")"

LANDING_DIR="tests/landing"
assert_green "the landing leg lists its own directory" \
  --contains "OK: All spec files" \
  -- run_guard "$(make_case landing-inside "${LANDING_YML/tests\/crm/$LANDING_DIR}" "tests/landing/$SPEC")"

# $1 = case name, $2 = the inside of the first project, $3 = more top-level options
make_config_case() {
  local root
  root="$(make_case "$1" "$SHARDED_YML" "tests/$SPEC")"
  write_config "$root" "$2" "${3:-}"
  printf '%s' "$root"
}

assert_red "no chromium project in the config -> red" \
  --contains "no \`chromium\` project" \
  -- run_guard "$(make_config_case no-chromium "      name: 'chrome',")"

NO_CONFIG_ROOT="$(make_case no-config "$SHARDED_YML" "tests/$SPEC")"
rm "$NO_CONFIG_ROOT/apps/e2e/playwright.config.ts"
assert_red "no playwright.config.ts at all -> red" \
  --contains "no \`chromium\` project" \
  -- run_guard "$NO_CONFIG_ROOT"

assert_red "CHEAT: chromium has no testIgnore and the next project's one is not borrowed -> red" \
  --contains "no \`testIgnore: [...]\`" \
  -- run_guard "$(make_config_case borrowed-ignore "      name: 'chromium',
    }, {
      name: 'cache',
      testMatch: '**/cache/**/*.spec.ts', // testIgnore: ['**/cache/**'],")"

i=0
for entry in "IGNORED_SPECS" "...shared" "/$SPEC\$/" "\`**/$SPEC\`" "\"**/$SPEC\"" \
  "'**/{a,b}.spec.ts'" "'**/' + name"; do
  i=$((i + 1))
  assert_red "a testIgnore entry the guard cannot read ($entry) -> red" \
    --contains "cannot read" \
    -- run_guard "$(make_config_case "unreadable-$i" "      name: 'chromium',
      testIgnore: ['**/cache/**', $entry],")"
done

assert_green "a multi-line testIgnore with comments is read, and a commented entry ignores nothing" \
  --contains "OK: All spec files" \
  -- run_guard "$(make_config_case commented-ignore "      name: 'chromium',
      testIgnore: [
        // '**/$SPEC' is gated again
        '**/cache/**', /* '$SPEC' */
      ],")"

assert_red "a testIgnore glob without a leading **/ is matched the way Playwright matches it -> red" \
  --contains "which the \`chromium\` project ignores" \
  -- run_guard "$(make_config_case relative-ignore "      name: 'chromium',
      testIgnore: ['$SPEC'],")"

# The forms that name `tests/`: Playwright matches the absolute path, so each of them ignores.
i=0
for entry in "'tests/$SPEC'" "'**/tests/$SPEC'" "'**/tests/**'"; do
  i=$((i + 1))
  assert_red "a testIgnore entry that names tests/ ($entry) -> red" \
    --contains "which the \`chromium\` project ignores" \
    -- run_guard "$(make_config_case "names-tests-$i" "      name: 'chromium',
      testIgnore: [$entry],")"
done

NESTED_ROOT="$(make_case nested-glob "$DIR_PREFIX_YML" "tests/crm/$SPEC")"
write_config "$NESTED_ROOT" "      name: 'chromium',
      testIgnore: ['**/crm/**/$SPEC'],"
assert_red "a **/ in the middle of a glob also matches no directory -> red" \
  --contains "which the \`chromium\` project ignores" \
  -- run_guard "$NESTED_ROOT"

ONE_LEVEL_ROOT="$(make_case one-level "$DIR_PREFIX_YML" "tests/crm/$SPEC")"
write_config "$ONE_LEVEL_ROOT" "      name: 'chromium',
      testIgnore: ['**/tests/*.spec.ts'],"
assert_green "a * stays inside one directory, as in Playwright" \
  --contains "OK: All spec files" \
  -- run_guard "$ONE_LEVEL_ROOT"

i=0
for comment in "// testIgnore: ['**/cache/**']," "/*
      testIgnore: ['cache.spec.ts'],
      */"; do
  i=$((i + 1))
  assert_red "a commented-out testIgnore is not read for the real one below it ($i) -> red" \
    --contains "which the \`chromium\` project ignores" \
    -- run_guard "$(make_config_case "old-line-$i" "      name: 'chromium',
      $comment
      testIgnore: ['**/$SPEC'],")"
done

assert_red "a testIgnore that is only commented out counts as none -> red" \
  --contains "no \`testIgnore: [...]\`" \
  -- run_guard "$(make_config_case only-comment "      name: 'chromium',
      // testIgnore: ['**/cache/**'],")"

assert_red "something after the closing bracket of testIgnore -> red" \
  --contains "cannot read" \
  -- run_guard "$(make_config_case concat "      name: 'chromium',
      testIgnore: ['**/cache/**'].concat(['**/$SPEC']),")"

i=0
for entry in "'/tests/$SPEC'" "'tests//$SPEC'"; do
  i=$((i + 1))
  assert_red "a testIgnore glob with an empty segment ($entry) is read as Playwright reads it -> red" \
    --contains "which the \`chromium\` project ignores" \
    -- run_guard "$(make_config_case "empty-segment-$i" "      name: 'chromium',
      testIgnore: [$entry],")"
done

assert_red "a second testIgnore key, which wins at run time -> red" \
  --contains "more than once" \
  -- run_guard "$(make_config_case duplicate-key "      name: 'chromium',
      testIgnore: ['**/cache/**'],
      testIgnore: ['**/$SPEC'],")"

# ── options and forms the guard does not read: an error, never a silent pass ─────
i=0
for line in "testMatch: '**/other.spec.ts'," "testDir: './tests/crm'," "grepInvert: /slow/," \
  "grep: slow," "...shared," "['test' + 'Match']: '**/other.spec.ts'," "'testMatch': '**/other.spec.ts'," \
  "test\\u004datch: '**/other.spec.ts'," "testMatch," "get testMatch() { return [] },"; do
  i=$((i + 1))
  assert_red "chromium also has \`$line\` -> red" \
    --contains "cannot read apps/e2e/playwright.config.ts" \
    -- run_guard "$(make_config_case "option-after-$i" "$CHROMIUM_PROJECT
      $line")"
  assert_red "chromium has \`$line\` before its name -> red" \
    --contains "cannot read apps/e2e/playwright.config.ts" \
    -- run_guard "$(make_config_case "option-before-$i" "      $line
$CHROMIUM_PROJECT")"
done

i=0
for line in "testIgnore: ['**/$SPEC']," "testMatch: '**/other.spec.ts'," "grepInvert: /slow/," "...shared," \
  "projects: other,"; do
  i=$((i + 1))
  assert_red "the config itself has \`$line\` -> red" \
    --contains "cannot read apps/e2e/playwright.config.ts" \
    -- run_guard "$(make_config_case "top-level-$i" "$CHROMIUM_PROJECT" "  $line")"
done

# Options that cannot change which specs run (measured on Playwright 1.66.1) need no change of the guard.
i=0
for line in "webServer: { command: 'pnpm dev', url: 'http://localhost:3000', reuseExistingServer: true }," \
  "globalTeardown: './teardown.ts'," "maxFailures: process.env['CI'] ? 10 : 0," "metadata: { app: 'crm' }," \
  "outputDir: './test-results'," "outputDir: 'out/tests',"; do
  i=$((i + 1))
  assert_green "the config itself has \`$line\` -> green" \
    --contains "OK: All spec files" \
    -- run_guard "$(make_config_case "harmless-$i" "$CHROMIUM_PROJECT" "  $line")"
done
assert_red "a harmless option does not hide a spec that chromium ignores" \
  --contains "which the \`chromium\` project ignores" \
  -- run_guard "$(make_config_case harmless-ignored "      name: 'chromium',
      testIgnore: ['**/$SPEC']," "  maxFailures: 1,")"

# Playwright deletes outputDir before it looks for specs: the specs in it are gone, and the run is green.
i=0
for dir in "'./tests/crm'" "'tests'" "'./out/../tests'" "'.'" "'..'" "'/tmp/out'" "process.env['OUT']"; do
  i=$((i + 1))
  assert_red "outputDir: $dir -> red" --contains "\`outputDir\`" --contains "deletes" \
    -- run_guard "$(make_config_case "output-dir-$i" "$CHROMIUM_PROJECT" "  outputDir: $dir,")"
done
assert_red "globalSetup stays refused, with the reason" --contains "gets the config and can change" \
  -- run_guard "$(make_config_case global-setup "$CHROMIUM_PROJECT" "  globalSetup: './setup.ts',")"

i=0
for next in "...shared," "...(ci ? [extra] : [])," "makeProject('chromium'),"; do
  i=$((i + 1))
  assert_red "the project list holds \`$next\` -> red" \
    --contains "cannot read apps/e2e/playwright.config.ts" \
    -- run_guard "$(make_config_case "project-list-$i" "$CHROMIUM_PROJECT
    }, $next {
      name: 'webkit-desktop',")"
done

MERGED_ROOT="$(make_config_case merged "$CHROMIUM_PROJECT")"
sed -i.bak 's/^})$/}, shared)/' "$MERGED_ROOT/apps/e2e/playwright.config.ts"
assert_red "defineConfig merges a second object -> red" \
  --contains "with one argument" \
  -- run_guard "$MERGED_ROOT"

TEST_DIR_ROOT="$(make_config_case other-test-dir "$CHROMIUM_PROJECT")"
sed -i.bak "s#testDir: './tests'#testDir: './tests/crm'#" "$TEST_DIR_ROOT/apps/e2e/playwright.config.ts"
assert_red "the config's testDir is not ./tests -> red" \
  --contains "\`testDir\` is not" \
  -- run_guard "$TEST_DIR_ROOT"

assert_red "the cache project's testMatch no longer matches what the guard assumes -> red" \
  --contains "change OTHER_PROJECT_GLOB" \
  -- run_guard "$(make_config_case cache-match "$CHROMIUM_PROJECT
    }, {
      name: 'cache',
      testMatch: '**/cache/one.spec.ts',")"

assert_green "keys in another order, brackets in strings and a nested \`use\` with a spread are read" \
  --contains "OK: All spec files" \
  -- run_guard "$(make_config_case plain-forms "      use: { ...devices['Desktop Chrome'], baseURL: env['URL'] ?? 'http://x/}]' },
      testIgnore: ['**/cache/**'],
      name: \"chromium\",
    }, {
      name: 'cache',
      testMatch: '**/cache/**/*.spec.ts',
      use: { testIgnore: 1 }," "  reporter: process.env['CI'] ? [['list'], ['html', { open: 'never' }]] : 'html',")"

SHIPPED_ROOT="$(make_case shipped "$SHARDED_YML" "tests/$SPEC")"
cp "$SELF_DIR/../../../apps/e2e/playwright.config.ts" "$SHIPPED_ROOT/apps/e2e/playwright.config.ts"
# its webkit-iphone project has no leg in this fixture, so that one message proves the whole file was read
assert_red "the shipped config is readable" \
  --contains "the two lists cannot be compared" \
  --not-contains "cannot read" \
  -- run_guard "$SHIPPED_ROOT"

guard_test_summary "test-check-e2e-shard-coverage.sh"
