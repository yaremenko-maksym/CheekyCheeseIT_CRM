#!/usr/bin/env bash
# test-check-backup-freshness.sh — proves scripts/devops/check-backup-freshness.sh
# actually reports a bad backup state instead of quietly saying "fresh".
#
# READ THIS BEFORE JUDGING THE ASSERTIONS: this guard's red is NOT an exit code.
# Its contract (see the script's own STDOUT CONTRACT header) is three stdout
# lines, and exit 0 means "I reached a determinate verdict", not "backups are
# fine". deploy.yml opens/closes the alert issue off STATUS. So:
#   - a stale/absent backup  -> STATUS=stale, exit 0   (assert_red_signal)
#   - "I could not tell"     -> exit 1                 (assert_red)
# The exit-1 branch is the one that matters most and is the easiest to get
# wrong: a guard that reports "no backups" when the S3 call merely failed would
# cry wolf on every network blip, and a guard that reports "fresh" in that case
# would hide a real outage. Both directions are asserted below.
#
# The `aws` CLI is replaced by a PATH shim, so these cases run offline and can
# exercise the failure branch — which no test against a real bucket could.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="$GUARD_DIR/check-backup-freshness.sh"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

NOW_ISO="$(python3 -c 'import datetime; print(datetime.datetime.now(datetime.timezone.utc).isoformat())')"
OLD_ISO="$(python3 -c 'import datetime; print((datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=72)).isoformat())')"

# A config file with every var the guard requires. Values are fake; the `aws`
# shim below never uses them.
ENV_FILE="$WS/crm-backup.env"
cat >"$ENV_FILE" <<'ENVEOF'
S3_BUCKET=crm-backups-fixture
AWS_ACCESS_KEY_ID=fixture-key-id
AWS_SECRET_ACCESS_KEY=fixture-secret
S3_REGION=auto
S3_ENDPOINT=https://fixture.r2.cloudflarestorage.com
ENVEOF

INCOMPLETE_ENV_FILE="$WS/crm-backup-incomplete.env"
cat >"$INCOMPLETE_ENV_FILE" <<'ENVEOF'
S3_BUCKET=crm-backups-fixture
S3_REGION=auto
ENVEOF

# $1 = shim name suffix, $2 = shim body -> echoes the dir to prepend to PATH
make_aws_shim() {
  local name="$1" body="$2"
  local root="$WS/shim-$name"
  guard_test_shim "$root" aws "$body"
  printf '%s' "$root/bin"
}

FRESH_SHIM="$(make_aws_shim fresh "#!/bin/sh
echo '$NOW_ISO'")"
STALE_SHIM="$(make_aws_shim stale "#!/bin/sh
echo '$OLD_ISO'")"
# `aws s3api --output text` prints the literal string None when the query
# matched nothing — i.e. the bucket exists and is EMPTY. That is "no backups",
# not an error.
EMPTY_SHIM="$(make_aws_shim empty "#!/bin/sh
echo None")"
FAILING_SHIM="$(make_aws_shim failing "#!/bin/sh
echo 'An error occurred (AccessDenied) when calling ListObjectsV2' >&2
exit 255")"
GARBAGE_SHIM="$(make_aws_shim garbage "#!/bin/sh
echo 'yesterday-ish'")"

# Records the argv it was called with, then behaves like FRESH_SHIM.
#
# Review round 2, MED: the ambient-environment fix unsets S3_ENDPOINT as well as
# the credentials, and the reasoning for that ("an inherited endpoint would
# silently redirect the freshness query at another service") was written down but
# never checked. It is invisible in the guard's stdout — STATUS=fresh looks
# identical either way — so the only way to hold it is to look at what the S3
# query was actually invoked with.
ARGS_FILE="$WS/aws-args.txt"
RECORDING_SHIM_BODY='#!/bin/sh
echo "$@" >>"$SHIM_ARGS_FILE"
echo TIMESTAMP_PLACEHOLDER'
RECORDING_SHIM="$(make_aws_shim recording "${RECORDING_SHIM_BODY/TIMESTAMP_PLACEHOLDER/$NOW_ISO}")"

# Runs the guard with the recording shim, then prints what `aws` received, so
# the assertion helpers can look at both the verdict and the invocation.
# $1 = config file
run_guard_recording_args() {
  local env_file="$1"
  : >"$ARGS_FILE"
  PATH="$RECORDING_SHIM:$PATH" CRM_BACKUP_ENV_FILE="$env_file" SHIM_ARGS_FILE="$ARGS_FILE" \
    S3_ENDPOINT=http://ambient-endpoint.invalid \
    AWS_ACCESS_KEY_ID=ambient-key-from-caller \
    AWS_SECRET_ACCESS_KEY=ambient-secret-from-caller \
    bash "$GUARD"
  echo "aws-invoked-with: $(cat "$ARGS_FILE")"
}

# Same, but the config file legitimately defines its own S3_ENDPOINT.
run_guard_recording_args_with_configured_endpoint() {
  local env_file="$1"
  : >"$ARGS_FILE"
  PATH="$RECORDING_SHIM:$PATH" CRM_BACKUP_ENV_FILE="$env_file" SHIM_ARGS_FILE="$ARGS_FILE" \
    S3_ENDPOINT=http://ambient-endpoint.invalid \
    bash "$GUARD"
  echo "aws-invoked-with: $(cat "$ARGS_FILE")"
}

# A complete config that deliberately does NOT set S3_ENDPOINT (an AWS-native
# bucket rather than R2 — the endpoint is genuinely optional).
NO_ENDPOINT_ENV_FILE="$WS/crm-backup-no-endpoint.env"
cat >"$NO_ENDPOINT_ENV_FILE" <<'ENVEOF'
S3_BUCKET=crm-backups-fixture
AWS_ACCESS_KEY_ID=file-key-id
AWS_SECRET_ACCESS_KEY=file-secret
S3_REGION=auto
ENVEOF

# Runs the guard with a shimmed PATH and an explicit config-file override.
# $1 = PATH prefix dir, $2 = config file
run_guard() {
  local shim_dir="$1" env_file="$2"
  PATH="$shim_dir:$PATH" CRM_BACKUP_ENV_FILE="$env_file" bash "$GUARD"
}

# Same, but with AWS credentials and an endpoint deliberately present in the
# CALLER's environment. See the case below for why this exists.
run_guard_with_ambient_creds() {
  local shim_dir="$1" env_file="$2"
  PATH="$shim_dir:$PATH" CRM_BACKUP_ENV_FILE="$env_file" \
    AWS_ACCESS_KEY_ID=ambient-key-from-caller \
    AWS_SECRET_ACCESS_KEY=ambient-secret-from-caller \
    S3_ENDPOINT=http://localhost:9000 \
    bash "$GUARD"
}

# No shim needed: FAKE_MODE bypasses both the config read and the aws call.
run_fake() {
  FAKE_MODE=1 FAKE_LATEST_TIMESTAMP="$1" bash "$GUARD"
}

echo "== test-check-backup-freshness.sh =="
echo

# ── positive ───────────────────────────────────────────────────────────────────
assert_green "a backup uploaded just now reports STATUS=fresh" \
  --contains "STATUS=fresh" \
  --contains "OBJECTS=found" \
  -- run_guard "$FRESH_SHIM" "$ENV_FILE"

assert_green "FAKE_MODE with a current timestamp reports STATUS=fresh" \
  --contains "STATUS=fresh" \
  -- run_fake "$NOW_ISO"

# ── negative ───────────────────────────────────────────────────────────────────
assert_red_signal "72h-old backup reports STATUS=stale, never fresh" \
  --contains "STATUS=stale" \
  --contains "AGE_HOURS=72" \
  --not-contains "STATUS=fresh" \
  -- run_guard "$STALE_SHIM" "$ENV_FILE"

assert_red_signal "THE CHEAT: bucket exists but holds NO objects -> stale, not fresh" \
  --contains "STATUS=stale" \
  --contains "OBJECTS=none" \
  --not-contains "STATUS=fresh" \
  -- run_guard "$EMPTY_SHIM" "$ENV_FILE"

assert_red_signal "no config file on the VPS at all -> not_configured (today's real prod gap)" \
  --contains "STATUS=not_configured" \
  --not-contains "STATUS=fresh" \
  -- run_guard "$FRESH_SHIM" "$WS/nonexistent-crm-backup.env"

assert_red_signal "config file present but missing required vars -> not_configured" \
  --contains "STATUS=not_configured" \
  --contains "missing required var(s)" \
  --not-contains "STATUS=fresh" \
  -- run_guard "$FRESH_SHIM" "$INCOMPLETE_ENV_FILE"

# REGRESSION, found by this very test on the CI runner (2026-08-07): the
# `quality` job exports AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY / S3_ENDPOINT
# for the API's S3 config, and the guard read the process environment after
# sourcing the config file — so an incomplete /etc/crm-backup.env was reported
# as fully configured and the S3 query ran with credentials for a different
# bucket entirely. The guard now unsets those vars before sourcing; this case
# holds it to that. A verdict about prod backups must not depend on who invoked
# the script.
assert_red_signal "ambient AWS creds in the caller's env do NOT make an incomplete config look configured" \
  --contains "STATUS=not_configured" \
  --contains "AWS_ACCESS_KEY_ID" \
  --not-contains "STATUS=fresh" \
  -- run_guard_with_ambient_creds "$FRESH_SHIM" "$INCOMPLETE_ENV_FILE"

# A malformed line in the config file: its text never reaches the job log, and
# the verdict is not_configured even though the four variables are set.
{ cat "$ENV_FILE"; echo "SENTINEL_MALFORMED_LINE oops"; } >"$WS/malformed.env"
assert_red_signal "a malformed config line -> not_configured, its text never printed" \
  --contains "STATUS=not_configured" \
  --not-contains "SENTINEL_MALFORMED_LINE" \
  --not-contains "STATUS=fresh" \
  -- run_guard "$FRESH_SHIM" "$WS/malformed.env"

# The other half of that same fix — see run_guard_recording_args's comment for
# why this needs the invocation and not the verdict.
assert_green "an inherited S3_ENDPOINT never reaches the S3 query when the config omits it" \
  --contains "STATUS=fresh" \
  --not-contains "ambient-endpoint.invalid" \
  --not-contains "--endpoint-url" \
  -- run_guard_recording_args "$NO_ENDPOINT_ENV_FILE"

assert_green "the config file's OWN S3_ENDPOINT is still used (fix did not break R2)" \
  --contains "STATUS=fresh" \
  --contains "--endpoint-url https://fixture.r2.cloudflarestorage.com" \
  --not-contains "ambient-endpoint.invalid" \
  -- run_guard_recording_args_with_configured_endpoint "$ENV_FILE"

assert_red "aws call fails -> exit 1 and NO verdict at all (never 'backups missing')" \
  --contains "do not trust this as 'no backups'" \
  --not-contains "STATUS=" \
  -- run_guard "$FAILING_SHIM" "$ENV_FILE"

assert_red "unparseable object timestamp -> exit 1, no verdict invented" \
  --contains "could not parse" \
  --not-contains "STATUS=fresh" \
  -- run_guard "$GARBAGE_SHIM" "$ENV_FILE"

# An env file whose lines print to stdout and stderr: none of that text reaches
# the guard's stdout, its stderr or the interpreted output, and its stray STATUS
# line cannot become the verdict (the interpreter takes the first STATUS line).
cp "$ENV_FILE" "$WS/noisy.env"
cat >>"$WS/noisy.env" <<'ENVEOF'
echo "STATUS=fresh"
echo "SENTINEL_ENV_STDOUT"
echo "SENTINEL_ENV_STDERR" >&2
ENVEOF
run_guard "$STALE_SHIM" "$WS/noisy.env" >"$WS/noisy.out" 2>"$WS/noisy.err"
rm -f "$WS/noisy.gh"
SSH_OUTCOME=success SSH_STDOUT="$(cat "$WS/noisy.out")" GITHUB_OUTPUT="$WS/noisy.gh" \
  bash "$GUARD_DIR/interpret-backup-freshness.sh" >"$WS/noisy.interp" 2>&1
assert_green "noisy env file: the guard prints its own verdict on one STATUS line" \
  --contains "STATUS=stale" --not-contains "SENTINEL_ENV" \
  -- bash -c "[ \"\$(grep -c '^STATUS=' '$WS/noisy.out')\" = 1 ] && cat '$WS/noisy.out'"
assert_green "noisy env file: nothing from it reaches stderr" --not-contains "SENTINEL_ENV" \
  -- cat "$WS/noisy.err"
assert_green "noisy env file: the interpreted verdict is alert, never ok" \
  --contains "verdict=alert" --not-contains "verdict=ok" --not-contains "SENTINEL_ENV" \
  -- cat "$WS/noisy.gh" "$WS/noisy.interp"

# Env files that end the reader early, fail, or print on exit: each ends with
# not_configured, and no text from the file reaches stdout or stderr.
env_case() {
  local file="$WS/env-case.env"
  { cat "$ENV_FILE"; printf '%s\n' "$2"; } >"$file"
  assert_red_signal "env file that $1 -> not_configured, its text never printed" \
    --contains "STATUS=not_configured" --not-contains "SENTINEL" \
    -- run_guard "$FRESH_SHIM" "$file"
}
env_case "does exit 0" 'exit 0'
env_case "does exit 7" 'exit 7'
env_case "sets -u and reads an unset name" 'set -u; : "$SENTINEL_UNSET"'
env_case "does set -e; false" 'set -e; false'
env_case "ends with a failing line" 'SENTINEL_NO_SUCH_COMMAND'
env_case "sets an EXIT trap that echoes" "trap 'echo SENTINEL_TRAP_OUT; echo SENTINEL_TRAP_ERR >&2' EXIT"
env_case "sets empty values" $'S3_BUCKET=\nAWS_ACCESS_KEY_ID=\nS3_REGION='
env_case "has a multi-line value" $'S3_REGION="auto\nSENTINEL_SECOND_LINE"'
printf '%s\n' "S3_BUCKET=b" "AWS_ACCESS_KEY_ID=k" "AWS_SECRET_ACCESS_KEY=s" 'S3_REGION="auto' 'SENTINEL_SECOND_LINE"' >"$WS/multiline.env"
assert_red_signal "a multi-line value is named as the reason" \
  --contains "spans more than one line" --not-contains "SENTINEL" \
  -- run_guard "$FRESH_SHIM" "$WS/multiline.env"

guard_test_summary "test-check-backup-freshness.sh"
