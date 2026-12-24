#!/usr/bin/env bash
# test-resolve-required-checks.sh — proves scripts/devops/resolve-required-checks.sh goes RED when the
# branch protection list and .github/required-checks.json differ, on every failed or unreadable
# protection answer other than the plan answer, and on a missing, empty or malformed list file; GREEN
# when the two lists are equal as sets, and on the plan answer with the file alone
# (task-audit-hardening §M2).
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

RESOLVE="$GUARD_DIR/resolve-required-checks.sh"
T="$(guard_test_workspace)"
trap 'rm -rf "$T"' EXIT

# The stub answers any `gh` call with $STUB_OUT on stdout and $STUB_ERR on stderr, exits $STUB_RC, and
# logs its argv to $STUB_LOG; STUB_SLEEP makes it hang first.
STUB="$T/stub-gh"
printf '%s\n' '#!/usr/bin/env bash' 'printf "%s\n" "$*" >>"${STUB_LOG:-/dev/null}"' \
  '[ -z "${STUB_SLEEP:-}" ] || sleep "$STUB_SLEEP"' \
  'if [ -n "${STUB_OUT:-}" ]; then cat "$STUB_OUT"; fi' \
  'if [ -n "${STUB_ERR:-}" ]; then printf "%s\n" "$STUB_ERR" >&2; fi' 'exit "${STUB_RC:-0}"' >"$STUB"
chmod +x "$STUB"

PLAN_MSG="Upgrade to GitHub Pro or make this repository public to enable this feature."
FIVE='"Typecheck · Lint · Unit Tests","E2E Tests","Integration Tests (Postgres)","Mutation Gate","Flow Gate"'
printf '[%s]\n' "$FIVE" >"$T/list.json"

# $1 = file name, $2 = body. Writes a stub answer file and prints its path.
answer() { printf '%s\n' "$2" >"$T/$1"; printf '%s' "$T/$1"; }
protection() { answer "$1" "{\"url\":\"x\",\"required_status_checks\":{\"strict\":false,\"contexts\":$2}}"; }
error_body() { answer "$1" "{\"message\":\"$2\",\"documentation_url\":\"https://docs.github.com/rest\",\"status\":\"$3\"}"; }

# resolve <list file> <stub rc> <stub stdout file> [stub stderr]
resolve() {
  : >"$T/gh-output"
  env REPO=acme/crm GH_BIN="$STUB" REQUIRED_CHECKS_FILE="$1" STUB_RC="$2" STUB_OUT="$3" STUB_ERR="${4:-}" \
    STUB_LOG="$T/gh.log" GITHUB_OUTPUT="$T/gh-output" bash "$RESOLVE"
}
resolve_hung() { STUB_SLEEP=30 CALL_TIMEOUT_SECONDS=1 resolve "$@"; }
output_list() { cat "$T/gh-output"; }

echo "== test-resolve-required-checks.sh =="
echo

# ── green ──────────────────────────────────────────────────────────────────────
SAME="$(protection same '["Flow Gate","Mutation Gate","E2E Tests","Integration Tests (Postgres)","Typecheck · Lint · Unit Tests"]')"
rm -f "$T/gh.log"
assert_green "protection equals the file as a set (other order) -> the list" \
  --contains "OK: 5 required checks" --contains "Typecheck · Lint · Unit Tests" -- resolve "$T/list.json" 0 "$SAME"
assert_green "the list reaches GITHUB_OUTPUT as list<<, one name per line" \
  --contains "list<<" --contains "Integration Tests (Postgres)" -- output_list
assert_green "it reads repos/<repo>/branches/main/protection" \
  --contains "api repos/acme/crm/branches/main/protection" -- cat "$T/gh.log"
PLAN="$(error_body plan "$PLAN_MSG" 403)"
assert_green "the plan answer (HTTP 403, exact message) -> the file alone, and the log says so" \
  --contains "branch protection is not available on this plan" --contains "OK: 5 required checks" \
  -- resolve "$T/list.json" 1 "$PLAN" "gh: $PLAN_MSG (HTTP 403)"
assert_green "the plan answer still writes the list" --contains "Flow Gate" -- output_list
real_file() {
  : >"$T/gh-output"
  env REPO=acme/crm GH_BIN="$STUB" STUB_RC=1 STUB_OUT="$PLAN" STUB_ERR="gh: $PLAN_MSG (HTTP 403)" \
    GITHUB_OUTPUT="$T/gh-output" bash "$RESOLVE"
}
assert_green "the repository's own .github/required-checks.json is read by default and is valid" \
  --contains "OK: 5 required checks" -- real_file

# ── red: the two lists differ ──────────────────────────────────────────────────
EXTRA="$(protection extra "[$FIVE,\"Owner Verdict\"]")"
assert_red "protection requires a name the file lacks -> stops, names both lists" \
  --contains "only in branch protection: Owner Verdict" --contains "branch protection:" \
  --contains ".github/required-checks.json:" -- resolve "$T/list.json" 0 "$EXTRA"
assert_green "a stop writes no list" --not-contains "list<<" -- output_list
FEWER="$(protection fewer '["Typecheck · Lint · Unit Tests","E2E Tests","Integration Tests (Postgres)","Flow Gate"]')"
assert_red "the file lists a name protection does not require -> stops" \
  --contains "only in .github/required-checks.json: Mutation Gate" -- resolve "$T/list.json" 0 "$FEWER"

# ── red: any other failed or unreadable protection answer ──────────────────────
OTHER403="$(error_body other403 "Resource not accessible by personal access token" 403)"
assert_red "a 403 with another message -> stops" --contains "Resource not accessible" \
  -- resolve "$T/list.json" 1 "$OTHER403" "gh: Resource not accessible by personal access token (HTTP 403)"
PLAN404="$(error_body plan404 "$PLAN_MSG" 404)"
assert_red "the plan message with another status -> stops" \
  -- resolve "$T/list.json" 1 "$PLAN404" "gh: $PLAN_MSG (HTTP 404)"
assert_red "the plan body without the HTTP 403 line on stderr -> stops" \
  -- resolve "$T/list.json" 1 "$PLAN" "gh: connection reset"
PLAN_NEAR="$(error_body near "${PLAN_MSG%.}" 403)"
assert_red "a near-copy of the plan message -> stops" \
  -- resolve "$T/list.json" 1 "$PLAN_NEAR" "gh: ${PLAN_MSG%.} (HTTP 403)"
BAD_CRED="$(error_body badcred "Bad credentials" 401)"
assert_red "an expired token (401) -> stops" --contains "Bad credentials" \
  -- resolve "$T/list.json" 1 "$BAD_CRED" "gh: Bad credentials (HTTP 401)"
NOT_PROT="$(error_body notprot "Branch not protected" 404)"
assert_red "an unprotected branch (404) -> stops" --contains "Branch not protected" \
  -- resolve "$T/list.json" 1 "$NOT_PROT" "gh: Branch not protected (HTTP 404)"
assert_red "a failed call with no body (network) -> stops" \
  -- resolve "$T/list.json" 1 "" "error connecting to api.github.com"
NOT_JSON="$(answer notjson '<html>bad gateway</html>')"
assert_red "a successful call with an unreadable body -> stops" \
  --contains "could not read required_status_checks.contexts" -- resolve "$T/list.json" 0 "$NOT_JSON"
EMPTY_CTX="$(protection emptyctx '[]')"
assert_red "protection with an empty list -> stops" --contains "could not read required_status_checks.contexts" \
  -- resolve "$T/list.json" 0 "$EMPTY_CTX"
NO_RSC="$(answer norsc '{"url":"x"}')"
assert_red "protection without required_status_checks -> stops" \
  --contains "could not read required_status_checks.contexts" -- resolve "$T/list.json" 0 "$NO_RSC"
start=$(date +%s)
assert_red "a protection call that hangs -> stops at CALL_TIMEOUT_SECONDS" \
  --contains "did not answer within 1s" --not-contains "OK:" \
  -- resolve_hung "$T/list.json" 0 "$SAME"
elapsed=$(($(date +%s) - start))
assert_green "  ...within seconds, not the hang (${elapsed}s)" -- test "$elapsed" -lt 15

# ── red: the list file ─────────────────────────────────────────────────────────
list_case() { printf '%s' "$2" >"$T/$1.json"; printf '%s' "$T/$1.json"; }
assert_red "a missing file -> stops" --contains "cannot read" -- resolve "$T/no-such.json" 0 "$SAME"
assert_red "an empty file -> stops" --contains "not a JSON array" -- resolve "$(list_case empty '')" 0 "$SAME"
assert_red "a malformed file -> stops" --contains "not a JSON array" \
  -- resolve "$(list_case malformed '["E2E Tests",')" 0 "$SAME"
assert_red "an object, not an array -> stops" --contains "not a JSON array" \
  -- resolve "$(list_case object '{"E2E Tests":1}')" 0 "$SAME"
assert_red "two arrays in one file -> stops" --contains "not a JSON array" \
  -- resolve "$(list_case twoarrays "[$FIVE][$FIVE]")" 0 "$SAME"
assert_red "an empty array -> stops" --contains "empty" -- resolve "$(list_case emptyarr '[]')" 0 "$SAME"
assert_red "a blank name -> stops" --contains "blank or not a string" \
  -- resolve "$(list_case blank "[$FIVE,\"  \"]")" 0 "$SAME"
assert_red "a number instead of a name -> stops" --contains "blank or not a string" \
  -- resolve "$(list_case number "[$FIVE,7]")" 0 "$SAME"
assert_red "a name with a line break -> stops" --contains "blank or not a string" \
  -- resolve "$(list_case newline "[$FIVE,\"E2E\\nTests\"]")" 0 "$SAME"
assert_red "a duplicate name -> stops" --contains "duplicate: E2E Tests" \
  -- resolve "$(list_case dup "[$FIVE,\"E2E Tests\"]")" 0 "$SAME"

guard_test_summary "test-resolve-required-checks.sh"
