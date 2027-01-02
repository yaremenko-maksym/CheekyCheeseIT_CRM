#!/usr/bin/env bash
# resolve-required-checks.sh — the required check names that the merge automation enforces
# (task-audit-hardening §M2). Used by auto-merge-on-label.yml and owner-verdict-merge.yml.
#
# The list is .github/required-checks.json, read from the caller's checkout of `main`. While the
# branch protection API answers, its required list must equal the file as sets; a difference stops
# the merge and prints both lists. When the API answers that branch protection is not available on
# the plan (the call fails, the body has status "403" and exactly PLAN_MSG, and gh's stderr has
# "(HTTP 403)"), the file alone is used and the log says so. Every other failure stops the merge:
# a failed call, an unreadable answer, an empty protection list, and a list file that is missing,
# empty, malformed, not a non-empty array of names, or has a blank or duplicate name.
#
# Env: REPO (owner/repo), GH_TOKEN (read by gh; a token that may read branch protection),
#      REQUIRED_CHECKS_FILE (default: .github/required-checks.json next to this checkout),
#      GH_BIN (default gh; tests point it at a stub), GITHUB_OUTPUT (optional: `list` output,
#      one name per line), CALL_TIMEOUT_SECONDS (60; a call that does not answer in time stops).
# Exit: 0 the list is printed (and written to GITHUB_OUTPUT); 1 stop.
# Tests: scripts/devops/tests/test-resolve-required-checks.sh
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/run-with-timeout.sh
. "$SCRIPT_DIR/lib/run-with-timeout.sh"
: "${REPO:?REPO env var required (owner/repo)}"
FILE="${REQUIRED_CHECKS_FILE:-$SCRIPT_DIR/../../.github/required-checks.json}"
GH_BIN="${GH_BIN:-gh}"
CALL_TIMEOUT_SECONDS="${CALL_TIMEOUT_SECONDS:-60}"
PLAN_MSG="Upgrade to GitHub Pro or make this repository public to enable this feature."
SHOWN=".github/required-checks.json"

stop() { echo "::error::$*"; exit 1; }

[ -r "$FILE" ] || stop "cannot read $FILE — refusing to guess the required checks."
# -s: the whole file must be exactly one array (an empty file slurps to [], caught as not an array).
if ! file_json=$(jq -cs 'if length == 1 and (.[0] | type) == "array" then .[0] else error("x") end' <"$FILE" 2>&1); then
  stop "$SHOWN is not a JSON array of check names."
fi
[ "$(jq 'length' <<<"$file_json")" -gt 0 ] || stop "$SHOWN is empty — refusing to treat 'nothing required' as satisfied."
bad=$(jq -r '.[] | select((type != "string") or (gsub("\\s"; "") == "") or test("[\\r\\n]")) | tojson' <<<"$file_json")
[ -z "$bad" ] || stop "$SHOWN has a name that is blank or not a string: $(tr '\n' ' ' <<<"$bad")"
dup=$(jq -r 'group_by(.) | map(select(length > 1) | .[0]) | .[]' <<<"$file_json")
[ -z "$dup" ] || stop "$SHOWN has a duplicate: $(paste -sd ',' - <<<"$dup")"

errf=$(mktemp)
trap 'rm -f "$errf"' EXIT
# stderr stays in its own file (the plan answer is told apart by it); exec makes the timed process gh.
read_protection() { exec "$GH_BIN" api "repos/$REPO/branches/main/protection" 2>"$errf"; }
run_with_timeout "$CALL_TIMEOUT_SECONDS" read_protection
body=$_TIMEOUT_OUT
rc=$_TIMEOUT_RC
err=$(cat "$errf")
[ "$rc" -ne 124 ] || stop "reading branch protection did not answer within ${CALL_TIMEOUT_SECONDS}s — not merging."

if [ "$rc" -eq 0 ]; then
  prot_json=$(jq -c '.required_status_checks.contexts
    | if type == "array" and length > 0 and all(.[]; type == "string") then . else error("x") end' <<<"$body" 2>/dev/null) ||
    stop "branch protection answered, but could not read required_status_checks.contexts as a non-empty list of names."
  if [ "$(jq -n --argjson a "$file_json" --argjson b "$prot_json" '($a | unique) == ($b | unique)')" != true ]; then
    echo "::error::the required checks in branch protection and in $SHOWN differ — not merging."
    echo "branch protection: $(jq -r 'sort | join(", ")' <<<"$prot_json")"
    echo "$SHOWN: $(jq -r 'sort | join(", ")' <<<"$file_json")"
    jq -nr --argjson a "$file_json" --argjson b "$prot_json" \
      '(($b - $a)[] | "only in branch protection: \(.)"), (($a - $b)[] | "only in '"$SHOWN"': \(.)")'
    exit 1
  fi
  echo "branch protection and $SHOWN list the same checks."
elif [ "$(jq -r 'if type == "object" then "\(.status)|\(.message)" else "" end' <<<"$body" 2>/dev/null)" = "403|$PLAN_MSG" ] &&
  grep -qF '(HTTP 403)' <<<"$err"; then
  echo "::notice::branch protection is not available on this plan (HTTP 403: $PLAN_MSG); using $SHOWN alone."
else
  echo "::error::could not read branch protection (gh exit $rc) — not merging."
  printf '%s\n' "$err"
  printf '%s\n' "$body"
  exit 1
fi

echo "OK: $(jq length <<<"$file_json") required checks:"
jq -r '.[] | "  - \(.)"' <<<"$file_json"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  {
    echo "list<<REQUIRED_CHECKS_EOF"
    jq -r '.[]' <<<"$file_json"
    echo "REQUIRED_CHECKS_EOF"
  } >>"$GITHUB_OUTPUT"
fi
