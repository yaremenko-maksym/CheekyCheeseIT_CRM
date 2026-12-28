#!/usr/bin/env bash
# The digest API returns each error once, so the errors-digest step in telemetry-digest.yml must
# record every one of them: a failed `gh` call is retried and never stops the rest, and an error
# that is still not recorded turns the run red. Runs the real step body with a fake `gh`.
# The other jobs must not take errors from it: they ask the API for none.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

WORKFLOW="$REPO_ROOT/.github/workflows/telemetry-digest.yml"
STEP="Create / update GitHub issues for new & regressed errors"
WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

# The step's `run: |` block, with its /tmp files moved into the workspace.
awk -v name="      - name: $STEP" '
  $0 == name { step = 1; next }
  step && /^        run: \|$/ { body = 1; next }
  body && /^ {0,9}[^ ]/ { exit }
  body { sub(/^ {10}/, ""); print }
' "$WORKFLOW" | sed "s#/tmp/#$WS/#g" >"$WS/step.sh"

guard_test_shim "$WS" sleep '#!/usr/bin/env bash
exit 0'
# A `gh` call without `timeout` could hang until the job limit: the fake one fails it.
guard_test_shim "$WS" timeout '#!/usr/bin/env bash
shift
GH_BOUNDED=1 exec "$@"'
# GH_FAIL: "<text> <times>" fails that many create/comment calls that carry the text.
guard_test_shim "$WS" gh '#!/usr/bin/env bash
[ -n "${GH_BOUNDED:-}" ] || exit 1
case "$1 $2" in
"label create") exit 0 ;;
"issue list")
  [ -z "${GH_LIST_FAIL:-}" ] || exit 1
  printf "%s\n" "${GH_OPEN:-[]}"
  exit 0
  ;;
esac
read -r text times <<<"${GH_FAIL:-none 0}"
if [[ "$*" == *"$text"* ]] && [ "$(grep -c . "$GH_STATE/failed")" -lt "$times" ]; then
  echo x >>"$GH_STATE/failed"
  exit 1
fi
printf "%s %s %s\n" "$1" "$2" "$(printf "%s" "$*" | grep -oE "\[[a-z0-9]{12}\]|comment [0-9]+" | head -1)" >>"$GH_STATE/calls"'

error() {
  printf '{"fingerprint":"%s0000","message":"boom\\nline","source":"API","count":2,"firstSeen":"a","lastSeen":"b"}' "$1"
}
A=aaaaaaaaaaaa B=bbbbbbbbbbbb C=cccccccccccc
three="{\"errors\":[$(error $A),$(error $B),$(error $C)]}"

# $1 = digest JSON; the rest = VAR=value for the fake gh. Prints the calls that succeeded.
run_step() {
  printf '%s' "$1" >"$WS/digest.json"
  shift
  : >"$WS/calls"
  : >"$WS/failed"
  env PATH="$WS/bin:$PATH" GH_STATE="$WS" PRIVATE_REPO=x/y "$@" bash "$WS/step.sh"
  local rc=$?
  echo "recorded: $(tr '\n' ';' <"$WS/calls")"
  return $rc
}

assert_green "every error gets an issue" \
  --contains "recorded: issue create [$A];issue create [$B];issue create [$C];" \
  -- run_step "$three"

assert_green "a failed create does not stop the others and is retried" \
  --contains "recorded: issue create [$A];issue create [$C];issue create [$B];" \
  -- run_step "$three" "GH_FAIL=[$B] 1"

assert_red "an error that is never recorded -> red, with its fingerprint" \
  --contains "(fingerprints): $B" \
  -- run_step "$three" "GH_FAIL=[$B] 9"

assert_green "an open issue with the fingerprint gets a comment" \
  --contains "recorded: issue create [$A];issue comment comment 7;issue create [$C];" \
  -- run_step "$three" "GH_OPEN=[{\"number\":7,\"title\":\"[$B] boom\"}]"

assert_green "a failed comment is retried" \
  --contains "recorded: issue create [$A];issue create [$C];issue comment comment 7;" \
  -- run_step "$three" "GH_OPEN=[{\"number\":7,\"title\":\"[$B] boom\"}]" "GH_FAIL=comment 1"

assert_green "the issue list cannot be read -> the errors are still recorded" \
  --contains "recorded: issue create [$A];issue create [$B];issue create [$C];" \
  -- run_step "$three" GH_LIST_FAIL=1

assert_green "an error with an unexpected shape does not stop the others" \
  --contains "[$A];issue create [$C];" \
  -- run_step "{\"errors\":[{\"fingerprint\":\"${B}0000\"},$(error $A),$(error $C)]}"

assert_green "no errors -> no calls" \
  --contains "recorded: " \
  -- run_step '{"errors":[]}'

fetches_that_take_errors() {
  echo "taking errors: $(grep -E '^ +"\$\{DIGEST_URL\}\?since=' "$WORKFLOW" | grep -vc 'errors=0') of $(grep -cE '^ +"\$\{DIGEST_URL\}\?since=' "$WORKFLOW")"
}
assert_green "only errors-digest takes the errors" \
  --contains "taking errors: 1 of 3" \
  -- fetches_that_take_errors

guard_test_summary "test-telemetry-digest-errors.sh"
