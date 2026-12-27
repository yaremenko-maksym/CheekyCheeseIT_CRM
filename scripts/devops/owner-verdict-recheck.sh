#!/usr/bin/env bash
# owner-verdict-recheck.sh — the go / no-go re-read right before a merge attempt: a fresh
# owner-verdict-fetch.sh, then owner-verdict-evaluate.sh on it (its decide step also requires the
# freshly fetched PR head to equal HEAD_SHA).
# Exit 0 only on `go=true`; anything else exits 1 (never a merge).
# owner-verdict-merge.yml passes it to gh-merge-pr-with-retry.sh as PRE_ATTEMPT, so it runs before
# EACH merge attempt, not once before the retry loop: a BLOCK posted during a retry pause stops it.
# Both parts have a time limit, so a hung read ends as a refusal with a reason and not as a step cut by
# its own limit.
# Env: GH_TOKEN, REPO, PR_NUMBER, HEAD_SHA, D, OWNER, GH_BIN (default gh; tests point it at a stub),
#      FETCH_TIMEOUT_SECONDS (180, the limit of the first read's step), EVALUATE_TIMEOUT_SECONDS (30).
# Run from a checkout of main. Tests: scripts/devops/tests/test-check-owner-approval.sh ("Recheck").
set -uo pipefail
: "${REPO:?}" "${PR_NUMBER:?}" "${HEAD_SHA:?}" "${D:?}" "${OWNER:?}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/run-with-timeout.sh
. "$SCRIPT_DIR/lib/run-with-timeout.sh"
export GH_BIN="${GH_BIN:-gh}"
FETCH_TIMEOUT_SECONDS="${FETCH_TIMEOUT_SECONDS:-180}"
EVALUATE_TIMEOUT_SECONDS="${EVALUATE_TIMEOUT_SECONDS:-30}"

run_with_timeout "$FETCH_TIMEOUT_SECONDS" bash "$SCRIPT_DIR/owner-verdict-fetch.sh"
[ -z "$_TIMEOUT_OUT" ] || printf '%s\n' "$_TIMEOUT_OUT"
if [ "$_TIMEOUT_RC" -ne 0 ]; then
  echo "::error::the PR could not be read again right before the merge (rc=$_TIMEOUT_RC, 124 = no answer in time) — not merging."
  exit 1
fi
# stdout goes to a file of its own: only a line that owner-verdict-evaluate.sh printed there is an answer.
# shellcheck disable=SC2016 # $1 and $2 belong to the inner bash
run_with_timeout "$EVALUATE_TIMEOUT_SECONDS" bash -c 'GITHUB_OUTPUT="" bash "$1" >"$2"' _ \
  "$SCRIPT_DIR/owner-verdict-evaluate.sh" "$D/final.txt"
[ -z "$_TIMEOUT_OUT" ] || printf '%s\n' "$_TIMEOUT_OUT"
cat "$D/final.txt"
if [ "$_TIMEOUT_RC" -ne 0 ] || ! grep -qx 'go=true' "$D/final.txt"; then
  echo "::error::the verdict re-read right before the merge is not a go — not merging."
  exit 1
fi
