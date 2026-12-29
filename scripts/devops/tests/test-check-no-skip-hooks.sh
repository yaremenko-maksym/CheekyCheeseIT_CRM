#!/usr/bin/env bash
# test-check-no-skip-hooks.sh — runs the two shell steps of check-no-skip-hooks.yml
# on a small repository: every changed file of a checked type reaches prettier under
# its real name, and a diff that git cannot make fails the step.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

WF="$(cd "$GUARD_DIR/../.." && pwd)/.github/workflows/check-no-skip-hooks.yml"
WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

echo "== test-check-no-skip-hooks.sh =="
echo

# $1 = step name. Prints the step's `run` block, with the workspace in place of /tmp.
step_run() {
  awk -v name="      - name: $1" '
    $0 == name { step = 1; next }
    run && NF && !/^          / { exit }
    step && run { sub(/^          /, ""); print }
    step && /^        run: \|/ { run = 1 }' "$WF" | sed "s#/tmp/#$WS/#g"
}
step_run 'List PR-changed files' >"$WS/list.sh"
step_run 'Verify formatting (prettier --check)' >"$WS/check.sh"
for part in list check; do
  [ -s "$WS/$part.sh" ] || { echo "FATAL: the $part step was not found in $WF"; exit 1; }
done

# The fake prettier finds a file that holds the word "ugly", and fails on a name it cannot open.
# shellcheck disable=SC2016  # the shim expands them, not this file
guard_test_shim "$WS" pnpm '#!/usr/bin/env bash
shift 3
for f in "$@"; do
  grep -q . "$f" || exit 2
  ! grep -q ugly "$f" || { printf "unformatted: %q\n" "$f"; exit 1; }
done'

R="$WS/repo"
git init -q "$R"
git -C "$R" config user.email t@example.invalid
git -C "$R" config user.name t
echo ugly >"$R/old.ts"
git -C "$R" add old.ts
git -C "$R" commit -qm base
BASE="$(git -C "$R" rev-parse HEAD)"

# $1 = file name, $2 = content. Runs both steps, as the runner does, on a PR that adds the file.
pr_with() {
  git -C "$R" checkout -q --detach "$BASE"
  printf '%s\n' "$2" >"$R/$1"
  git -C "$R" add -- "$1"
  git -C "$R" commit -qm change
  steps "$BASE"
}
# $1 = base commit.
steps() {
  (
    cd "$R" || exit 9
    export PATH="$WS/bin:$PATH" BASE_SHA="$1" HEAD_SHA=HEAD
    bash -e "$WS/list.sh" && bash -e "$WS/check.sh"
  )
}

assert_green "a formatted file passes, and a file the PR did not touch is not read" \
  --contains 'Found' -- pr_with new.ts pretty
assert_red "an unformatted file is found" --contains 'unformatted: new.ts' -- pr_with new.ts ugly
assert_green "a file of another type is not checked" --contains 'No relevant files' -- pr_with new.png ugly
for name in 'a b.ts' 'a"b.ts' "a'b.ts" 'a\b.ts' $'a\tb.ts' $'a\nb.ts' 'é.ts'; do
  assert_red "an unformatted file is found under the name $(printf %q "$name")" \
    --contains 'unformatted: ' -- pr_with "$name" ugly
  assert_green "a formatted one passes under the name $(printf %q "$name")" -- pr_with "$name" pretty
done
assert_red "a base commit git does not know fails the step" --contains 'fatal: ' \
  -- steps 1111111111111111111111111111111111111111

guard_test_summary "test-check-no-skip-hooks.sh"
