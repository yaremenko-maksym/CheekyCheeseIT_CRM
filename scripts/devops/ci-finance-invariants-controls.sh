#!/usr/bin/env bash
# ci-finance-invariants-controls.sh — paired controls for the nightly finance
# invariant check (audit H2) on a real Postgres with the real schema.
#
# CI only (ci.yml, job ddl_parity, after the schema parity step): needs
# PG_CONTAINER, the id of the job's throwaway Postgres service, and the database
# crm_parity_head that ci-schema-ddl-parity.sh leaves behind (db:push of HEAD).
# Each case works in a scratch copy (CREATE DATABASE ... TEMPLATE) that it drops;
# it never writes to the template or to any other database.
#
# For every invariant in finance-invariants.sql:
#   green: the clean seed gives `ok`;
#   red:   the clean seed plus one violation gives `violations` naming ONLY it;
#   mutant: the same red seed with that invariant's count forced to 0 must NOT
#           give its violation (proves the red control can fail).
# Plus: the session cannot write (SQLSTATE 25006, row unchanged, not_run), a
# wrong database is not_run, a truncated output is not_run, and the tolerance
# boundaries (one minor unit) are clean.
set -euo pipefail
: "${PG_CONTAINER:?PG_CONTAINER (the CI Postgres service container id) is required}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SQL="$HERE/finance-invariants.sql"
CHECK="$HERE/check-finance-invariants.sh"
TEMPLATE="${FI_TEMPLATE_DB:-crm_parity_head}"
DB=fi_controls
WORK="$(mktemp -d "${RUNNER_TEMP:-/tmp}/fi-controls-XXXXXX")"
FAILS=0
PASSES=0

psql_in() { docker exec -i "$PG_CONTAINER" psql -X -q -At -U crm_user -v ON_ERROR_STOP=1 "$@"; }
cleanup() {
  psql_in -d postgres -c "DROP DATABASE IF EXISTS ${DB}" >/dev/null || true
  rm -rf "$WORK"
}
trap cleanup EXIT

U=00000000-0000-4000-8000-000000000001
I1=00000000-0000-4000-8000-000000000011
S1=00000000-0000-4000-8000-000000000021
S2=00000000-0000-4000-8000-000000000022
S3=00000000-0000-4000-8000-000000000023

# Clean seed: one income split into two open shares (26 + 5 of 100), one share
# partly settled (4 of 10) with an open obligation, one payout request (74 of 100).
SEED="
INSERT INTO users (id, email, display_name) VALUES ('$U', 'fi-control@example.test', 'FI control');
INSERT INTO transactions (id, type, status, amount, currency, tx_date, period_month, created_by)
  VALUES ('$I1', 'ADMIN_INCOME', 'VALIDATED', 100.000000, 'USDT', now(), '2026-12', '$U');
INSERT INTO transactions (id, type, status, amount, currency, tx_date, period_month, created_by, source_income_transaction_id)
  VALUES ('$S1', 'SENIOR_PENDING_PAYOUT', 'PENDING_PAYMENT', 26.000000, 'USDT', now(), '2026-12', '$U', '$I1'),
         ('$S2', 'DROP_PENDING_PAYOUT', 'PENDING_PAYMENT', 5.000000, 'USDT', now(), '2026-12', '$U', '$I1');
INSERT INTO transactions (id, type, status, amount, currency, tx_date, period_month, created_by, settled_amount, settled_currency)
  VALUES ('$S3', 'SENIOR_PENDING_PAYOUT', 'PENDING_PAYMENT', 10.000000, 'USDT', now(), '2026-12', '$U', 4.000000, 'USDT');
INSERT INTO pending_obligations (creditor_user_id, debtor_type, source_transaction_id, amount, currency, status)
  VALUES ('$U', 'ADMIN', '$S1', 26.000000, 'USDT', 'PENDING'),
         ('$U', 'ADMIN', '$S3', 10.000000, 'USDT', 'PENDING');
INSERT INTO payout_requests (senior_id, income_amount, payable_amount, contract_address)
  VALUES ('$U', 100.000000, 74.000000, 'fi-control');
"

# One violation per invariant, touching no other invariant.
violation_for() {
  case "$1" in
    share_percent_out_of_range) echo "UPDATE users SET drop_share_percent = 101 WHERE id = '$U';" ;;
    split_shares_exceed_income) echo "UPDATE transactions SET amount = 95.000002 WHERE id = '$S1';" ;;
    settled_exceeds_amount) echo "UPDATE transactions SET settled_amount = 10.000002, status = 'PAID' WHERE id = '$S3';
UPDATE pending_obligations SET status = 'PAID' WHERE source_transaction_id = '$S3';" ;;
    reopened_share_nothing_left) echo "UPDATE transactions SET settled_amount = 9.999999 WHERE id = '$S3';" ;;
    payable_outside_income) echo "UPDATE payout_requests SET payable_amount = 100.000002 WHERE senior_id = '$U';" ;;
    *) return 1 ;;
  esac
}

fresh_db() {
  psql_in -d postgres -c "DROP DATABASE IF EXISTS ${DB}" -c "CREATE DATABASE ${DB} TEMPLATE ${TEMPLATE}" >/dev/null
  printf '%s\n%s\n' "$SEED" "${1:-}" | psql_in -d "$DB" >/dev/null
}

# run_check <sql file> <expected_db for psql> <expected_db for the interpreter>
# → sets VERDICT, DETAIL, RC, ERR (stderr of psql).
run_check() {
  local out rc
  set +e
  # Same session option the VPS run passes to psql.
  out="$(docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' "$PG_CONTAINER" \
    psql -X -q -At -U crm_user -v ON_ERROR_STOP=1 -d "$DB" -v expected_db="$2" <"$1" 2>"$WORK/err")"
  rc=$?
  set -e
  RC=$rc
  ERR="$(cat "$WORK/err")"
  VERDICT="$(printf '%s\n' "$out" | SSH_RC=$rc EXPECTED_DB="$3" DETAIL_FILE="$WORK/detail" FI_SQL_FILE="$1" bash "$CHECK" --interpret)"
  VERDICT="${VERDICT#finance invariants verdict: }"
  DETAIL="$(cat "$WORK/detail")"
  OUT="$out"
}

expect() {
  local desc="$1" want_verdict="$2" want_detail="$3"
  if [ "$VERDICT" = "$want_verdict" ] && [ "$DETAIL" = "$want_detail" ]; then
    PASSES=$((PASSES + 1))
    echo "PASS  $desc"
  else
    FAILS=$((FAILS + 1))
    echo "FAIL  $desc: got verdict='$VERDICT' detail='$DETAIL' rc=$RC, want '$want_verdict' / '$want_detail'"
  fi
}

NAMES="$(bash "$CHECK" --list-invariants)"
N="$(printf '%s\n' "$NAMES" | grep -c .)"
[ "$N" -ge 5 ] || { echo "::error::expected at least 5 invariants in $SQL, found $N"; exit 1; }

fresh_db
run_check "$SQL" "$DB" "$DB"
expect "clean seed is ok" ok "ok: ${N} invariants clean"
CLEAN_OUT="$OUT"

for name in $NAMES; do
  v="$(violation_for "$name")" || { echo "::error::no red control for invariant '$name'"; FAILS=$((FAILS + 1)); continue; }
  fresh_db "$v"
  run_check "$SQL" "$DB" "$DB"
  # Exactly this one invariant, with a positive count, and nothing else.
  if [[ "$DETAIL" =~ ^violations:\ ${name}=[1-9][0-9]*$ ]]; then
    expect "red control: $name" violations "$DETAIL"
  else
    expect "red control: $name" violations "violations: ${name}=<n> (only)"
  fi
  # Mutant: this invariant's count forced to 0 (same effect as WHERE false).
  sed "s/'INV|${name}|' || /'INV|${name}|' || 0 * /" "$SQL" >"$WORK/mutant.sql"
  if [ "$(grep -c "'INV|${name}|' || 0 \* " "$WORK/mutant.sql" || true)" != 1 ]; then
    echo "FAIL  mutant: $name (could not build the mutant)"
    FAILS=$((FAILS + 1))
    continue
  fi
  run_check "$WORK/mutant.sql" "$DB" "$DB"
  if [ "$VERDICT" = ok ]; then
    PASSES=$((PASSES + 1))
    echo "PASS  mutant caught: $name (the red control would fail: verdict ok on a seeded violation)"
  else
    FAILS=$((FAILS + 1))
    echo "FAIL  mutant: $name not caught: verdict='$VERDICT' detail='$DETAIL'"
  fi
done

# Tolerance boundaries: one minor unit over is still clean.
fresh_db "UPDATE transactions SET amount = 95.000001 WHERE id = '$S1';
UPDATE transactions SET settled_amount = 10.000001, status = 'PAID' WHERE id = '$S3';
UPDATE pending_obligations SET status = 'PAID' WHERE source_transaction_id = '$S3';
UPDATE payout_requests SET payable_amount = 100.000001 WHERE senior_id = '$U';"
run_check "$SQL" "$DB" "$DB"
expect "one minor unit over each bound is clean" ok "ok: ${N} invariants clean"
fresh_db "UPDATE transactions SET settled_amount = 9.999998 WHERE id = '$S3';"
run_check "$SQL" "$DB" "$DB"
expect "two minor units left to pay is clean" ok "ok: ${N} invariants clean"

# The session cannot write: an UPDATE inserted before END fails with 25006.
fresh_db
sed "s/^SELECT 'END';$/UPDATE users SET drop_share_percent = 7 WHERE id = '$U';\nSELECT 'END';/" "$SQL" >"$WORK/write.sql"
grep -q "^UPDATE users SET drop_share_percent = 7" "$WORK/write.sql" || { echo "::error::could not build the write probe"; exit 1; }
run_check "$WORK/write.sql" "$DB" "$DB"
expect "a write inside the session is not_run" not_run "not_run: producer exit ${RC}"
if [ "$RC" = 0 ] || ! grep -q '25006' <<<"$ERR"; then
  FAILS=$((FAILS + 1))
  echo "FAIL  write probe: expected psql to stop with SQLSTATE 25006 (rc=$RC)"
else
  PASSES=$((PASSES + 1))
  echo "PASS  write probe stopped with SQLSTATE 25006"
fi
after="$(psql_in -d "$DB" -c "SELECT COALESCE(drop_share_percent::text, 'null') FROM users WHERE id = '$U'")"
if [ "$after" = 7 ]; then
  FAILS=$((FAILS + 1))
  echo "FAIL  write probe: the row changed"
else
  PASSES=$((PASSES + 1))
  echo "PASS  write probe: the row is unchanged"
fi

# Wrong database: the SQL refuses it in-session, and the interpreter too.
run_check "$SQL" crm_db crm_db
expect "wrong database is not_run" not_run "not_run: producer exit ${RC}"
[ "$RC" != 0 ] || { FAILS=$((FAILS + 1)); echo "FAIL  wrong database: psql exited 0"; }

# Missing -v expected_db: never judged.
set +e
out="$(psql_in -d "$DB" <"$SQL" 2>"$WORK/err")"
RC=$?
set -e
VERDICT="$(printf '%s\n' "$out" | SSH_RC=$RC EXPECTED_DB="$DB" DETAIL_FILE="$WORK/detail" bash "$CHECK" --interpret)"
VERDICT="${VERDICT#finance invariants verdict: }"
DETAIL="$(cat "$WORK/detail")"
expect "no expected_db is not_run" not_run "not_run: producer exit ${RC}"

# Truncated output (the last invariant line lost): fewer results than invariants.
RC=0
VERDICT="$(printf '%s\n' "$CLEAN_OUT" | grep -v "^INV|$(printf '%s\n' "$NAMES" | tail -1)|" |
  SSH_RC=0 EXPECTED_DB="$DB" DETAIL_FILE="$WORK/detail" bash "$CHECK" --interpret)"
VERDICT="${VERDICT#finance invariants verdict: }"
DETAIL="$(cat "$WORK/detail")"
expect "truncated output is not_run" not_run "not_run: invariant set differs from the sql file ($((N - 1)) of ${N})"

echo
echo "== finance invariant controls: ${PASSES} passed, ${FAILS} failed ($(psql_in -d postgres -c 'SHOW server_version')) =="
[ "$FAILS" -eq 0 ] && [ "$PASSES" -gt 0 ]
