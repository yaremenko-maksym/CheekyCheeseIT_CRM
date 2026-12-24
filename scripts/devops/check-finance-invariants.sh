#!/usr/bin/env bash
# check-finance-invariants.sh — nightly read-only finance invariant check
# (task-audit-hardening §H2). Workflow: .github/workflows/finance-invariants-nightly.yml.
#
# Modes:
#   (default)           run scripts/devops/finance-invariants.sql on the VPS
#                       database over plain ssh, then interpret the output.
#   --interpret         read psql output on stdin and judge it (CI controls and
#                       the guard test drive this mode directly).
#   --list-invariants   print the invariant names declared in the .sql file.
#   --lint-sql          check the .sql file's static shape (also run before every
#                       VPS call), an allow-list: it opens with one READ ONLY
#                       transaction and both timeouts, every statement is SELECT
#                       or an allowed line, only listed functions, the proof lines
#                       in their computed form, ROLLBACK last, markers == queries.
#
# Output contract (public): exactly ONE stdout line, `finance invariants verdict: <v>`,
# v = ok | violations | not_run. `verdict=<v>` also goes to $GITHUB_OUTPUT.
# Everything else (which invariant, how many rows, why not_run) goes ONLY to
# $DETAIL_FILE, read by the alert step for the private telemetry issue. Never
# print an amount, a name, an id, a row, or SQL error text: the repo and its
# Actions logs are public. The exit code is 0 whenever a verdict was written;
# the workflow fails the run on any verdict but `ok`.
#
# Why plain ssh and not appleboy/ssh-action (the restore drill's transport):
# the remote output stays in a file under $RUNNER_TEMP instead of a step
# output, so the job log holds only the verdict line. The host key is still pinned:
# ssh-keyscan output is kept only if its fingerprint equals HOST_KEY_FINGERPRINT,
# the literal the drill pins for appleboy (`fingerprint:` in restore-drill.yml).
#
# Interpreter rules (not_run unless every one holds):
#   - the remote command exited 0 (ssh, timeout and psql errors are not_run);
#   - exactly one distinct DB= value, equal to $EXPECTED_DB;
#   - exactly one distinct READ_ONLY= value, `on`;
#   - exactly one distinct ROLE= value, `pg_read_all_data`;
#   - exactly one distinct HAS_ROWS= value, `true`;
#   - exactly one distinct PAYOUT_ROWS= value, `true` or `false` (`false` keeps `ok`
#     and says in its text that payout_requests is empty and its invariants judged nothing);
#   - a line END;
#   - every INV line is exactly INV|<name>|<digits>, and the names equal the
#     `-- invariant:` markers of the .sql file, one distinct value each.
#   Lines that repeat exactly count once (a transport that echoes the block
#   twice is not a failure); two different values for one key are not_run.
#   Any other line (transport banners) is ignored.
#
# Env (default mode): VPS_HOST, VPS_USER, VPS_SSH_KEY (secrets), optional
#   SSH_PORT (22), FI_SSH_TIMEOUT (240 s), SSH_EXTRA_OPTS (tests only).
# Env (both modes): EXPECTED_DB (crm_db), DETAIL_FILE ($RUNNER_TEMP/finance-invariants-detail),
#   SSH_RC (--interpret only: exit code of the producer; required).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SQL_FILE="${FI_SQL_FILE:-$HERE/finance-invariants.sql}"
EXPECTED_DB="${EXPECTED_DB:-crm_db}"
DETAIL_FILE="${DETAIL_FILE:-${RUNNER_TEMP:-/tmp}/finance-invariants-detail}"
HOST_KEY_FINGERPRINT='SHA256:aUhFBjtfQIpwUlMUA9Z5oKWXn8cIEdedrqt2eHNnGzo'

list_invariants() {
  sed -n 's/^-- invariant: \([a-z_][a-z0-9_]*\)[[:space:]]*$/\1/p' "$SQL_FILE" | sort
}

# lint_sql: the static shape every run depends on, as an allow-list. Prints the
# first problem and returns 1; silent and 0 when the file is fit to send.
lint_sql() {
  local code bare meta markers selects allowed_meta allowed_fn proofs names p l b start=1
  local timeout_re="'[1-9][0-9]?s';"
  local open_re="^BEGIN TRANSACTION READ ONLY;[|]SET LOCAL statement_timeout = ${timeout_re}[|]SET LOCAL lock_timeout = ${timeout_re}[|]\$"
  local stmt_re="^(SELECT( |\$)|BEGIN TRANSACTION READ ONLY;\$|ROLLBACK;\$|SET LOCAL (statement|lock)_timeout = ${timeout_re}\$)"
  [ -s "$SQL_FILE" ] || { echo "sql file missing or empty"; return 1; }
  # Comments are whole lines only; everything else is code.
  code="$(tr -d '\r' <"$SQL_FILE" | grep -v '^[[:space:]]*--' | grep -v '^[[:space:]]*$' || true)"
  # Fail closed on what this line-based lint cannot see through: inline or block
  # comments, dollar quoting, prefixed strings, backticks, quoted identifiers (a
  # quote inside one would shift the literal stripping below), multi-line literals.
  if grep -qE -- "--|/\*|\*/|\\\$|\`|\"|(^|[^A-Za-z0-9_])([EeBbXx]|[Uu]&)'" <<<"$code"; then
    echo "a construct the lint cannot parse (inline comment, dollar quote, quoted identifier, prefixed string)"
    return 1
  fi
  # Pipelines below test captured output, never `| grep -q` status: under pipefail
  # an early grep exit can fail the producer and turn a hit into a pass.
  if [ -n "$(sed -e "s/[^']//g" <<<"$code" | grep -E "^('')*'$" || true)" ]; then
    echo "a string literal spans lines"
    return 1
  fi
  bare="$(sed -e "s/'[^']*'//g" <<<"$code")"
  # Every line with a backslash must be one of these exact lines (indent ignored).
  allowed_meta="\\set ON_ERROR_STOP 1
\\set VERBOSITY sqlstate
\\pset pager off
\\pset format unaligned
\\pset tuples_only on
SELECT current_database() = :'expected_db' AS db_ok \\gset
\\if :db_ok
\\else
\\echo DB=wrong
\\endif"
  meta="$(grep '\\' <<<"$code" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' | grep -vxF "$allowed_meta" || true)"
  [ -z "$meta" ] || { echo "psql meta-command not allowed"; return 1; }
  grep -qx '\\set ON_ERROR_STOP 1' <<<"$code" || { echo "no ON_ERROR_STOP"; return 1; }
  grep -qxF "SELECT current_database() = :'expected_db' AS db_ok \\gset" <<<"$code" || { echo "no database check"; return 1; }
  # Each statement starts as SELECT or as one of the allowed lines; one per line.
  while IFS= read -r l && IFS= read -r b <&3; do
    l="${l#"${l%%[![:space:]]*}"}"
    b="${b%"${b##*[![:space:]]}"}"
    [[ "$b" != *';'?* ]] || { echo "a second statement on one line"; return 1; }
    case "$l" in \\*) start=1; continue ;; esac
    if [ "$start" = 1 ] && ! [[ "$l" =~ $stmt_re ]]; then
      echo "a statement that is not SELECT or an allowed line"
      return 1
    fi
    case "$b" in *';' | *'\gset') start=1 ;; *) start=0 ;; esac
  done <<<"$code" 3<<<"$bare"
  # The first three statements open the read-only transaction and bound it.
  [[ "$(grep -v '^[[:space:]]*\\' <<<"$code" | head -n 3 | tr '\n' '|')" =~ $open_re ]] ||
    { echo "does not open with BEGIN TRANSACTION READ ONLY and the two timeouts"; return 1; }
  for p in 'BEGIN TRANSACTION READ ONLY;' 'ROLLBACK;'; do
    [ "$(grep -cxF "$p" <<<"$code" || true)" = 1 ] || { echo "not exactly one $p"; return 1; }
  done
  [ "$(tail -n 1 <<<"$code")" = 'ROLLBACK;' ] || { echo "last statement is not ROLLBACK"; return 1; }
  # Transaction control, settings, SELECT INTO and row locks: only in the allowed lines.
  if [ -n "$(grep -v '^[[:space:]]*\\' <<<"$bare" | grep -vxE 'BEGIN TRANSACTION READ ONLY;|ROLLBACK;|SET LOCAL (statement|lock)_timeout = ;' |
    grep -Eiw 'set|reset|start|begin|rollback|into|for' || true)" ]; then
    echo "transaction control, a setting, INTO or a row lock outside the allowed lines"
    return 1
  fi
  # Every name directly before "(" is one this file needs (no other function).
  allowed_fn="and
bool_and
coalesce
count
current_database
current_setting
exists
from
in
min
sum"
  names="$(tr '\n' ' ' <<<"$bare" | grep -oE '[A-Za-z_][A-Za-z0-9_]*[[:space:]]*\(' | tr -d '( ' | tr 'A-Z' 'a-z' | sort -u || true)"
  [ -z "$(grep -vxF "$allowed_fn" <<<"$names" || true)" ] || { echo "a function outside the allowed list"; return 1; }
  # The proof lines are computed in-session, each present once in this exact form.
  proofs="SELECT 'DB=' || current_database();
SELECT 'READ_ONLY=' || current_setting('transaction_read_only');
SELECT 'ROLE=' || current_user;
SELECT 'HAS_ROWS=' || (EXISTS (SELECT 1 FROM transactions))::text;
SELECT 'PAYOUT_ROWS=' || (EXISTS (SELECT 1 FROM payout_requests))::text;"
  while IFS= read -r p; do
    [ "$(grep -cxF -- "$p" <<<"$code" || true)" = 1 ] || { echo "a proof line missing or not computed: ${p%% ||*}"; return 1; }
  done <<<"$proofs"
  if [ -n "$(grep -E '(DB|READ_ONLY|ROLE|HAS_ROWS|PAYOUT_ROWS)=' <<<"$code" | sed 's/^[[:space:]]*//' | grep -vxF "$proofs" | grep -vx '\\echo DB=wrong' || true)" ]; then
    echo "a proof line written another way"
    return 1
  fi
  # psql variables: only :'expected_db' (checked above) and :db_ok.
  if [ -n "$(grep -oE ":['\"][^'\"]*['\"]?" <<<"$code" | grep -vx ":'expected_db'" || true)" ]; then
    echo "a psql variable other than expected_db / db_ok"
    return 1
  fi
  if [ -n "$(grep -oE "(^|[^:]):[A-Za-z_]+" <<<"$bare" | sed 's/^[^:]*//' | grep -vx ':db_ok' || true)" ]; then
    echo "a psql variable other than expected_db / db_ok"
    return 1
  fi
  markers="$(list_invariants)"
  selects="$(grep -o "'INV|[^|']*|'" <<<"$code" | sed "s/^'INV|//; s/|'\$//" | sort)"
  [ -n "$markers" ] || { echo "no invariant markers"; return 1; }
  [ "$(sort -u <<<"$markers")" = "$markers" ] || { echo "duplicate invariant marker"; return 1; }
  [ "$selects" = "$markers" ] || { echo "markers and INV queries differ"; return 1; }
  return 0
}

# verdict <v> <detail>: the one public line, plus the private detail file.
verdict() {
  local v="$1" detail="$2"
  printf '%s\n' "$detail" >"$DETAIL_FILE"
  printf 'verdict=%s\n' "$v" >>"${GITHUB_OUTPUT:-/dev/null}"
  echo "finance invariants verdict: $v"
  exit 0
}

interpret() {
  local raw="$1" rc="$2" kept uniq keys dup expected seen bad viol line name count
  case "$rc" in '' | *[!0-9]*) verdict not_run "not_run: producer exit code unknown" ;; esac
  [ "$rc" = 0 ] || verdict not_run "not_run: producer exit ${rc}"
  kept="$(printf '%s\n' "$raw" | tr -d '\r' | grep -E '^(DB=|READ_ONLY=|ROLE=|HAS_ROWS=|PAYOUT_ROWS=|INV\||END$)' || true)"
  [ -n "$kept" ] || verdict not_run "not_run: no output"
  uniq="$(printf '%s\n' "$kept" | sort -u)"
  [ -z "$(grep '^INV|' <<<"$uniq" | grep -Evx 'INV\|[a-z_][a-z0-9_]*\|[0-9]{1,12}' || true)" ] ||
    verdict not_run "not_run: an INV line not of the form INV|<name>|<digits>"
  keys="$(printf '%s\n' "$uniq" | sed -E 's/^(DB|READ_ONLY|ROLE|HAS_ROWS|PAYOUT_ROWS)=.*/\1/; s/^(INV\|[^|]*)\|.*/\1/')"
  dup="$(printf '%s\n' "$keys" | sort | uniq -d)"
  [ -z "$dup" ] || verdict not_run "not_run: differing repeats for ${dup%%$'\n'*}"
  grep -qx "DB=${EXPECTED_DB}" <<<"$uniq" || verdict not_run "not_run: wrong or missing database"
  grep -qx 'READ_ONLY=on' <<<"$uniq" || verdict not_run "not_run: session not read-only"
  grep -qx 'ROLE=pg_read_all_data' <<<"$uniq" || verdict not_run "not_run: session role is not pg_read_all_data"
  grep -qx 'HAS_ROWS=true' <<<"$uniq" || verdict not_run "not_run: no proof of finance data"
  grep -qxE 'PAYOUT_ROWS=(true|false)' <<<"$uniq" || verdict not_run "not_run: no PAYOUT_ROWS=true|false line"
  grep -qx 'END' <<<"$uniq" || verdict not_run "not_run: output incomplete (no END)"
  expected="$(list_invariants)"
  [ -n "$expected" ] || verdict not_run "not_run: no invariant markers in the sql file"
  seen="$(printf '%s\n' "$uniq" | sed -n 's/^INV|\([^|]*\)|.*/\1/p' | sort)"
  [ "$seen" = "$expected" ] || verdict not_run "not_run: invariant set differs from the sql file ($(printf '%s\n' "$seen" | grep -c . || true) of $(printf '%s\n' "$expected" | grep -c .))"
  viol=""
  # Every INV line already matched INV|<name>|<digits> above.
  while IFS= read -r line; do
    case "$line" in INV\|*) ;; *) continue ;; esac
    name="${line#INV|}"
    name="${name%%|*}"
    count="${line##*|}"
    [ "$count" -eq 0 ] || viol="${viol:+$viol,}${name}=${count}"
  done <<EOF
$uniq
EOF
  [ -z "$viol" ] || verdict violations "violations: ${viol}"
  local note=""
  if grep -qx 'PAYOUT_ROWS=false' <<<"$uniq"; then note="; payout_requests is empty, its invariants judged nothing"; fi
  verdict ok "ok: $(printf '%s\n' "$expected" | grep -c .) invariants clean${note}"
}

case "${1:-}" in
  --list-invariants)
    list_invariants
    exit 0
    ;;
  --lint-sql)
    lint_sql
    exit $?
    ;;
  --interpret)
    : "${SSH_RC?SSH_RC (exit code of the producer) is required}"
    interpret "$(cat)" "$SSH_RC"
    ;;
  '') ;;
  *)
    echo "usage: $0 [--interpret | --list-invariants | --lint-sql]" >&2
    exit 2
    ;;
esac

# ── default mode: the VPS run ─────────────────────────────────────────────────
umask 077
WORK="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/finance-invariants-XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

for var in VPS_HOST VPS_USER VPS_SSH_KEY; do
  [ -n "${!var:-}" ] || verdict not_run "not_run: ${var} is not set"
done
[[ "$VPS_HOST" =~ ^[A-Za-z0-9.:-]{1,253}$ ]] || verdict not_run "not_run: VPS_HOST has an unexpected shape"
[[ "$VPS_USER" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] || verdict not_run "not_run: VPS_USER has an unexpected shape"
PORT="${SSH_PORT:-22}"
[[ "$PORT" =~ ^[0-9]{1,5}$ ]] || verdict not_run "not_run: SSH_PORT has an unexpected shape"
[[ "$EXPECTED_DB" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || verdict not_run "not_run: EXPECTED_DB has an unexpected shape"
lint="$(lint_sql)" || verdict not_run "not_run: sql lint: ${lint}"

printf '%s\n' "$VPS_SSH_KEY" >"$WORK/key"
chmod 600 "$WORK/key"

# Host key: keep only the scanned key whose fingerprint is the pinned one.
ssh-keyscan -T 10 -p "$PORT" "$VPS_HOST" >"$WORK/scanned" 2>"$WORK/keyscan.err" || true
: >"$WORK/known_hosts"
while IFS= read -r line; do
  case "$line" in '' | \#*) continue ;; esac
  printf '%s\n' "$line" >"$WORK/one"
  fp="$(ssh-keygen -lf "$WORK/one" 2>/dev/null | awk '{print $2}')" || fp=""
  if [ "$fp" = "$HOST_KEY_FINGERPRINT" ]; then printf '%s\n' "$line" >>"$WORK/known_hosts"; fi
done <"$WORK/scanned"
[ -s "$WORK/known_hosts" ] || verdict not_run "not_run: no host key matching the pinned fingerprint"

# Same compose invocation as pg-backup.sh; psql reads the .sql file from stdin.
# PGOPTIONS makes every transaction of the session read-only as a second layer
# under the file's own BEGIN TRANSACTION READ ONLY, and runs the session as the
# built-in role pg_read_all_data (SELECT only, no superuser rights).
# row_security=off makes a table with row level security raise an error
# instead of returning filtered rows, so such a run ends not_run.
REMOTE="timeout -k 10 150 docker compose -f /opt/crm/docker-compose.prod.yml -f /opt/crm/docker-compose.ghcr.yml --env-file /opt/crm/.env.production exec -T -e PGOPTIONS='-c default_transaction_read_only=on -c role=pg_read_all_data -c row_security=off' postgres psql -X -q -At -v ON_ERROR_STOP=1 -v expected_db=${EXPECTED_DB} -U crm_user -d ${EXPECTED_DB} --no-password"

set +e
# shellcheck disable=SC2086 # SSH_EXTRA_OPTS is a test hook, split on purpose
timeout -k 10 "${FI_SSH_TIMEOUT:-240}" ssh -p "$PORT" -i "$WORK/key" \
  -o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=20 \
  -o ServerAliveInterval=15 -o ServerAliveCountMax=4 \
  -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$WORK/known_hosts" -o GlobalKnownHostsFile=/dev/null \
  -o LogLevel=ERROR ${SSH_EXTRA_OPTS:-} \
  "${VPS_USER}@${VPS_HOST}" "$REMOTE" <"$SQL_FILE" >"$WORK/out" 2>"$WORK/err"
rc=$?
set -e

# A SQLSTATE (a code, never the message) goes to the private detail only.
state="$(grep -oE 'ERROR: +[0-9A-Z]{5}' "$WORK/err" | head -1 | awk '{print $2}' || true)"
if [ "$rc" != 0 ] && [ -n "$state" ]; then
  verdict not_run "not_run: producer exit ${rc}, sqlstate ${state}"
fi
interpret "$(cat "$WORK/out")" "$rc"
