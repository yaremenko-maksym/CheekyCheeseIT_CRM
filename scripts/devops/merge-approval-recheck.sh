#!/usr/bin/env bash
# merge-approval-recheck.sh — reads the PR again right before a merge attempt and says whether it still
# asks for this merge: open, into `main`, on the commit that was checked (HEAD_SHA), with the label
# `merge-approved` and without `do-not-merge` / `awaiting-pm-review`.
# auto-merge-on-label.yml passes it to gh-merge-pr-with-retry.sh as the last PRE_ATTEMPT script, so it
# runs before EACH attempt, closest to the merge call. owner-verdict-merge.yml merges without that label
# and uses owner-verdict-recheck.sh instead.
# A merged PR: before the first attempt somebody else merged it, so nothing is left to do here. Later,
# a merge call of this run that got no answer may have merged it, so the check passes: `gh pr merge`
# then reports the merge, and the post-merge runs start.
# Exit: 0 go; 20 called off (CALLED_OFF in gh-merge-pr-with-retry.sh: a stop, not a failure); 1 the PR
#       could not be read (after one more try).
# Env: GH_TOKEN, REPO, PR_NUMBER, HEAD_SHA, ATTEMPT (default 1), GH_BIN (default gh),
#      CALL_TIMEOUT_SECONDS (60), READ_RETRY_SECONDS (5).
# Tests: scripts/devops/tests/test-gh-merge-pr-with-retry.sh ("merge-approval-recheck.sh").
set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/run-with-timeout.sh
. "$SCRIPT_DIR/lib/run-with-timeout.sh"
: "${REPO:?}" "${PR_NUMBER:?}" "${HEAD_SHA:?}"
GH_BIN="${GH_BIN:-gh}"
ATTEMPT="${ATTEMPT:-1}"
CALL_TIMEOUT_SECONDS="${CALL_TIMEOUT_SECONDS:-60}"
READ_RETRY_SECONDS="${READ_RETRY_SECONDS:-5}"

called_off() {
  echo "the merge was called off: $1"
  exit 20
}

# read_pr: sets $state, $merged, $head, $base and $labels (one per line); returns 1 on anything but a PR.
read_pr() {
  run_with_timeout "$CALL_TIMEOUT_SECONDS" "$GH_BIN" api "repos/$REPO/pulls/$PR_NUMBER" \
    --jq '.state, .merged, .head.sha, .base.ref, .labels[].name'
  [ "$_TIMEOUT_RC" -eq 0 ] || return 1
  {
    IFS= read -r state
    IFS= read -r merged
    IFS= read -r head
    IFS= read -r base
    labels=$(cat)
  } <<<"${_TIMEOUT_OUT//$'\r'/}"
  [[ "$state" =~ ^(open|closed)$ && "$merged" =~ ^(true|false)$ && "$head" =~ ^[0-9a-f]{40}$ && -n "$base" && "$base" != null ]]
}

if ! read_pr; then
  sleep "$READ_RETRY_SECONDS"
  if ! read_pr; then
    echo "::error::PR #$PR_NUMBER could not be read right before the merge (rc=$_TIMEOUT_RC) — not merging:"
    printf '%s\n' "$_TIMEOUT_OUT" | head -n 5
    exit 1
  fi
fi

if [ "$merged" = true ]; then
  [ "$ATTEMPT" -gt 1 ] || called_off "PR #$PR_NUMBER is already merged."
  echo "PR #$PR_NUMBER is merged after an earlier attempt of this run."
  exit 0
fi
[ "$state" = open ] || called_off "PR #$PR_NUMBER was closed."
[ "$base" = main ] || called_off "the base branch of PR #$PR_NUMBER is now $base, not main."
[ "$head" = "$HEAD_SHA" ] ||
  called_off "PR #$PR_NUMBER got a new commit (${head:0:7}) after the label was set on ${HEAD_SHA:0:7}."
grep -qxF 'merge-approved' <<<"$labels" || called_off "the label merge-approved was removed from PR #$PR_NUMBER."
for label in do-not-merge awaiting-pm-review; do
  if grep -qxF "$label" <<<"$labels"; then called_off "the label $label was added to PR #$PR_NUMBER."; fi
done
echo "PR #$PR_NUMBER is open on ${HEAD_SHA:0:7} and still has merge-approved."
