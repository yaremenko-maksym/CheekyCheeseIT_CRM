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
# For every exclusion predicate (cut-off, deleted row, other type, other
# currency, partly paid, still printing): a row the predicate keeps out is green, and the same
# row with that predicate neutralised is counted (proves the seed is real).
# Every percent column the sql judges (read from the sql file) and every branch
# of a sum or sign check has its own red seed counted exactly once.
# Plus: the session runs as pg_read_all_data and holds no write privilege, it
# cannot write (SQLSTATE 25006, row unchanged), an empty transactions table is
# not_run while an empty payout_requests table is ok before the first confirmed
# payout and a violation after it, the
# tables read have no row level security and a table with it is not_run, a
# wrong database, a missing expected_db and a truncated output are not_run, and
# the tolerance boundaries (one minor unit) are clean. The run must end with
# exactly EXPECTED_PASSES.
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
# Fixed cases plus one per percent column (PCT_N, counted from the sql below).
EXPECTED_FIXED=88
# The session options the VPS run passes to psql (check-finance-invariants.sh).
RO_OPTS='-c default_transaction_read_only=on -c role=pg_read_all_data -c row_security=off'

psql_in() { docker exec -i "$PG_CONTAINER" psql -X -q -At -U crm_user -v ON_ERROR_STOP=1 "$@"; }
cleanup() {
  psql_in -d postgres -c "DROP DATABASE IF EXISTS ${DB}" >/dev/null || true
  rm -rf "$WORK"
}
trap cleanup EXIT

U=00000000-0000-4000-8000-000000000001
I1=00000000-0000-4000-8000-000000000011
I2=00000000-0000-4000-8000-000000000012
S1=00000000-0000-4000-8000-000000000021
S2=00000000-0000-4000-8000-000000000022
S3=00000000-0000-4000-8000-000000000023
S4=00000000-0000-4000-8000-000000000024
S5=00000000-0000-4000-8000-000000000025
R1=00000000-0000-4000-8000-000000000031
T1=00000000-0000-4000-8000-000000000041
P1=00000000-0000-4000-8000-000000000051

# Clean seed: one income split into two open shares (26 + 5 of 100), one share
# partly settled (4 of 10), one payout request (74 of 100), and one team,
# project and project finance settings row with no percent set.
COLS="id, type, status, amount, currency, tx_date, period_month, created_by"
SEED="
INSERT INTO users (id, email, display_name) VALUES ('$U', 'fi-control@example.test', 'FI control');
INSERT INTO transactions ($COLS)
  VALUES ('$I1', 'ADMIN_INCOME', 'VALIDATED', 100.000000, 'USDT', now(), '2026-12', '$U');
INSERT INTO transactions ($COLS, source_income_transaction_id)
  VALUES ('$S1', 'SENIOR_PENDING_PAYOUT', 'PENDING_PAYMENT', 26.000000, 'USDT', now(), '2026-12', '$U', '$I1'),
         ('$S2', 'DROP_PENDING_PAYOUT', 'PENDING_PAYMENT', 5.000000, 'USDT', now(), '2026-12', '$U', '$I1');
INSERT INTO transactions ($COLS, settled_amount, settled_currency)
  VALUES ('$S3', 'SENIOR_PENDING_PAYOUT', 'PENDING_PAYMENT', 10.000000, 'USDT', now(), '2026-12', '$U', 4.000000, 'USDT');
INSERT INTO payout_requests (senior_id, income_amount, payable_amount, contract_address)
  VALUES ('$U', 100.000000, 74.000000, 'fi-control');
INSERT INTO teams (id, name) VALUES ('$T1', 'FI control');
INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate)
  VALUES ('$P1', 'FI control', 'FI control', 'fi-control', now(), '$U', 1);
INSERT INTO project_finance_settings (project_id) VALUES ('$P1') ON CONFLICT (project_id) DO NOTHING;
"

# A confirmed payout; the clean seed's payout request stays unless the case deletes it.
confirmed() { echo "INSERT INTO transactions ($COLS, deleted_at) VALUES ('$R1', 'PAYOUT_CONFIRMED', 'PAID', 10.000000, 'USDT', now(), '2026-12', '$U', ${1:-NULL});"; }

# A paid row last changed two hours ago: type, created_at, deleted_at, payout_request_id, status, updated_at.
paid() { echo "INSERT INTO transactions ($COLS, created_at, deleted_at, payout_request_id, updated_at) VALUES ('$R1', '$1', '${5:-PAID}', 10.000000, 'USDT', now(), '2026-12', '$U', ${2:-now()}, ${3:-NULL}, ${4:-NULL}, ${6:-now() - interval '2 hours'});"; }
REQUEST="(SELECT id FROM payout_requests WHERE senior_id = '$U')"
# A row of 10 paid in full: status, settled currency, deleted_at.
paid_off() { echo "INSERT INTO transactions ($COLS, settled_amount, settled_currency, deleted_at) VALUES ('$R1', 'SENIOR_PENDING_PAYOUT', '${1:-PENDING_PAYMENT}', 10.000000, 'USDT', now(), '2026-12', '$U', 10.000000, '${2:-USDT}', ${3:-NULL});"; }

# One violation per invariant, touching no other invariant.
violation_for() {
  case "$1" in
    reopened_share_nothing_left) echo "UPDATE transactions SET settled_amount = 10.000000 WHERE id = '$S3';" ;;
    paid_row_without_invoice) paid SALARY ;;
    share_percent_out_of_range) echo "UPDATE users SET drop_share_percent = 101 WHERE id = '$U';" ;;
    split_shares_exceed_income) echo "UPDATE transactions SET amount = 95.000002 WHERE id = '$S1';" ;;
    settled_exceeds_amount) echo "UPDATE transactions SET settled_amount = 10.000002 WHERE id = '$S3';" ;;
    payable_outside_income) echo "UPDATE payout_requests SET payable_amount = 100.000002 WHERE senior_id = '$U';" ;;
    payout_requests_lost) echo "$(confirmed) DELETE FROM payout_requests;" ;;
    *) return 1 ;;
  esac
}

fresh_db() {
  psql_in -d postgres -c "DROP DATABASE IF EXISTS ${DB}" -c "CREATE DATABASE ${DB} TEMPLATE ${TEMPLATE}" >/dev/null
  printf '%s\n%s\n' "$SEED" "${1:-}" | psql_in -d "$DB" >/dev/null
}

# run_check <sql file> <expected_db for psql> <expected_db for the interpreter> [PGOPTIONS]
# → sets VERDICT, DETAIL, RC, ERR (stderr of psql), OUT.
run_check() {
  local out rc
  set +e
  out="$(docker exec -i -e PGOPTIONS="${4:-$RO_OPTS}" "$PG_CONTAINER" \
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

pass() { PASSES=$((PASSES + 1)); echo "PASS  $1"; }
fail() { FAILS=$((FAILS + 1)); echo "FAIL  $1"; }

expect() {
  local desc="$1" want_verdict="$2" want_detail="$3"
  if [ "$VERDICT" = "$want_verdict" ] && [ "$DETAIL" = "$want_detail" ]; then
    pass "$desc"
  else
    fail "$desc: got verdict='$VERDICT' detail='$DETAIL' rc=$RC, want '$want_verdict' / '$want_detail'"
  fi
}

NAMES="$(bash "$CHECK" --list-invariants)"
N="$(printf '%s\n' "$NAMES" | grep -c .)"
[ "$N" -eq 7 ] || { echo "::error::expected 7 invariants in $SQL, found $N"; exit 1; }

fresh_db
run_check "$SQL" "$DB" "$DB"
expect "clean seed is ok" ok "ok: ${N} invariants clean"
CLEAN_OUT="$OUT"

for name in $NAMES; do
  v="$(violation_for "$name")" || { fail "no red control for invariant '$name'"; continue; }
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
    fail "mutant: $name (could not build the mutant)"
    continue
  fi
  run_check "$WORK/mutant.sql" "$DB" "$DB"
  if [ "$VERDICT" = ok ]; then
    pass "mutant caught: $name (the red control would fail: verdict ok on a seeded violation)"
  else
    fail "mutant: $name not caught: verdict='$VERDICT' detail='$DETAIL'"
  fi
done

# exclusion <desc> <invariant> <predicate text in the sql> <seed>: the seeded
# row is green; with the predicate replaced by `true` it is counted once.
exclusion() {
  local desc="$1" inv="$2" pred="$3" seed="$4" sql
  fresh_db "$seed"
  run_check "$SQL" "$DB" "$DB"
  expect "excluded, green: $desc" ok "ok: ${N} invariants clean"
  if [ "$(grep -cF -- "$pred" "$SQL" || true)" != 1 ]; then
    fail "excluded, neutralised: $desc (predicate not found exactly once)"
    return 0
  fi
  sql="$(cat "$SQL")"
  printf '%s\n' "${sql/"$pred"/true}" >"$WORK/neutral.sql"
  run_check "$WORK/neutral.sql" "$DB" "$DB"
  expect "excluded, neutralised predicate counts it: $desc" violations "violations: ${inv}=1"
}
SPLIT="split_shares_exceed_income"
SETTLED="settled_exceeds_amount"
# A second income of 100 whose linked rows sum to 120.
inc2() { echo "INSERT INTO transactions ($COLS, created_at, deleted_at) VALUES ('$I2', 'ADMIN_INCOME', 'VALIDATED', 100.000000, 'USDT', now(), '2026-12', '$U', ${1:-now()}, ${2:-NULL});"; }
share() { echo "INSERT INTO transactions ($COLS, source_income_transaction_id, deleted_at, settled_amount, settled_currency) VALUES ('$1', '$2', 'PENDING_PAYMENT', $3, '$4', now(), '2026-12', '$U', '$I2', ${5:-NULL}, ${6:-NULL}, ${7:-NULL});"; }
exclusion "income before the cut-off" "$SPLIT" "i.created_at >= TIMESTAMPTZ '2026-12-23 19:26:00+00'" \
  "$(inc2 "TIMESTAMPTZ '2026-12-23 19:25:00+00'")
$(share "$S4" SENIOR_PENDING_PAYOUT 120.000000 USDT)"
exclusion "deleted income" "$SPLIT" "i.deleted_at IS NULL" \
  "$(inc2 'now()' 'now()')
$(share "$S4" SENIOR_PENDING_PAYOUT 120.000000 USDT)"
exclusion "deleted share" "$SPLIT" "s.deleted_at IS NULL" \
  "$(inc2)
$(share "$S4" SENIOR_PENDING_PAYOUT 60.000000 USDT)
$(share "$S5" DROP_PENDING_PAYOUT 60.000000 USDT 'now()')"
exclusion "linked row of another type" "$SPLIT" "s.type IN ('SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT')" \
  "$(inc2)
$(share "$S4" SENIOR_PENDING_PAYOUT 60.000000 USDT)
$(share "$S5" EXPENSE 60.000000 USDT)"
exclusion "share in another currency" "$SPLIT" "s.currency = i.currency" \
  "$(inc2)
$(share "$S4" SENIOR_PENDING_PAYOUT 60.000000 USDT)
$(share "$S5" DROP_PENDING_PAYOUT 60.000000 USD)"
exclusion "share already partly paid" "$SPLIT" "COALESCE(s.settled_amount, 0) = 0" \
  "$(inc2)
$(share "$S4" SENIOR_PENDING_PAYOUT 60.000000 USDT)
$(share "$S5" DROP_PENDING_PAYOUT 60.000000 USDT NULL 1.000000 "'USDT'")"
# A share whose amount was set by a direct admin edit (journalled on the share).
audit() { echo "INSERT INTO transaction_audit_log (target_id, action, metadata) VALUES ('$1', '$2', '$3');"; }
EDITED="NOT EXISTS (SELECT 1 FROM transaction_audit_log a WHERE a.target_id = s.id AND a.action = 'AMOUNT_OR_RECEIVER_CHANGE' AND a.metadata ? 'amount')"
exclusion "share amount set by a direct admin edit" "$SPLIT" "$EDITED" \
  "$(inc2)
$(share "$S4" SENIOR_PENDING_PAYOUT 120.000000 USDT)
$(audit "$S4" AMOUNT_OR_RECEIVER_CHANGE '{"amount": {"before": "60.000000", "after": "120.000000"}}')"
# The exclusion is narrow: a journal entry without an amount, or another action, keeps the income judged.
fresh_db "$(inc2)
$(share "$S4" SENIOR_PENDING_PAYOUT 120.000000 USDT)
$(audit "$S4" AMOUNT_OR_RECEIVER_CHANGE '{"receiverLabel": {"before": "a", "after": "b"}}')"
run_check "$SQL" "$DB" "$DB"
expect "a journalled edit without an amount is still judged" violations "violations: ${SPLIT}=1"
fresh_db "$(inc2)
$(share "$S4" SENIOR_PENDING_PAYOUT 120.000000 USDT)
$(audit "$S4" CASCADE_AMOUNT_UPDATE '{"amount": {"before": "60.000000", "after": "120.000000"}}')"
run_check "$SQL" "$DB" "$DB"
expect "a cascade journal entry is still judged" violations "violations: ${SPLIT}=1"

# One red seed per branch of the sign and sum checks, each counted exactly once.
fresh_db "$(inc2)
$(share "$S4" SENIOR_PENDING_PAYOUT -1.000000 USDT)
$(share "$S5" DROP_PENDING_PAYOUT 50.000000 USDT)"
run_check "$SQL" "$DB" "$DB"
expect "red: a negative share under a sum within the income" violations "violations: ${SPLIT}=1"
fresh_db "UPDATE payout_requests SET payable_amount = -1.000000 WHERE senior_id = '$U';"
run_check "$SQL" "$DB" "$DB"
expect "red: a negative payable amount" violations "violations: payable_outside_income=1"
# income_amount < 0 always also breaks payable <= income or payable >= 0, so its
# term cannot be the only one true; the seed proves the row is counted once.
fresh_db "UPDATE payout_requests SET income_amount = -1.000000 WHERE senior_id = '$U';"
run_check "$SQL" "$DB" "$DB"
expect "red: a negative income amount" violations "violations: payable_outside_income=1"

# Every percent column the sql judges, read from the sql file: 101 in one row
# of its table is counted exactly once. Plus one value below the range.
PCT_COLS="$(awk '/^-- invariant: /{on = ($3 == "share_percent_out_of_range")}
  on && !/^[[:space:]]*--/ && / FROM /{for (i = 1; i < NF; i++) if ($i == "FROM") t = $(i + 1)}
  on && !/^[[:space:]]*--/ && /NOT BETWEEN 0 AND 100/{for (i = 1; i + 2 <= NF; i++) if ($(i + 1) == "NOT" && $(i + 2) == "BETWEEN") print t, $i}' "$SQL")"
PCT_N="$(printf '%s\n' "$PCT_COLS" | grep -c . || true)"
want_n="$(grep -c 'NOT BETWEEN 0 AND 100' "$SQL" || true)"
[ "$PCT_N" -gt 0 ] && [ "$PCT_N" = "$want_n" ] && pass "percent columns read from the sql: $PCT_N of $want_n" ||
  fail "percent columns read from the sql: $PCT_N, the file has $want_n range checks"
# fd 3: docker exec -i inside fresh_db would read the loop's stdin.
while read -r t c <&3; do
  fresh_db "UPDATE $t SET $c = 101 WHERE id = (SELECT id FROM $t ORDER BY id LIMIT 1);"
  run_check "$SQL" "$DB" "$DB"
  expect "red: $t.$c out of range" violations "violations: share_percent_out_of_range=1"
done 3<<<"$PCT_COLS"
fresh_db "UPDATE users SET drop_share_percent = -1 WHERE id = '$U';"
run_check "$SQL" "$DB" "$DB"
expect "red: a percent below 0" violations "violations: share_percent_out_of_range=1"
# A row of 10 with 12 settled.
over() { echo "INSERT INTO transactions ($COLS, settled_amount, settled_currency, created_at, deleted_at) VALUES ('$R1', 'SENIOR_PENDING_PAYOUT', 'PAID', 10.000000, 'USDT', now(), '2026-12', '$U', 12.000000, '${1:-USDT}', ${2:-now()}, ${3:-NULL});"; }
exclusion "settled row before the cut-off" "$SETTLED" "t.created_at >= TIMESTAMPTZ '2026-08-24 08:16:00+00'" \
  "$(over USDT "TIMESTAMPTZ '2026-08-24 08:15:00+00'")"
exclusion "deleted settled row" "$SETTLED" "t.deleted_at IS NULL" "$(over USDT 'now()' 'now()')"
exclusion "settled in another currency" "$SETTLED" "t.settled_currency = t.currency" "$(over USD)"
# A NULL settled_amount never compares true, so there is no predicate to neutralise.
fresh_db "INSERT INTO transactions ($COLS, settled_amount, settled_currency) VALUES ('$R1', 'SENIOR_PENDING_PAYOUT', 'PENDING_PAYMENT', 10.000000, 'USDT', now(), '2026-12', '$U', NULL, NULL);"
run_check "$SQL" "$DB" "$DB"
expect "settled_amount NULL is clean" ok "ok: ${N} invariants clean"

# An open row with nothing left to pay.
LEFT="reopened_share_nothing_left"
exclusion "fully paid row that is closed" "$LEFT" "o.status = 'PENDING_PAYMENT'" "$(paid_off PAID)"
exclusion "fully paid open row, deleted" "$LEFT" "o.deleted_at IS NULL" "$(paid_off PENDING_PAYMENT USDT 'now()')"
exclusion "open row paid in another currency" "$LEFT" "o.settled_currency = o.currency" "$(paid_off PENDING_PAYMENT USD)"
exclusion "open row of 0 with nothing paid" "$LEFT" "o.settled_amount > 0" \
  "$(paid_off) UPDATE transactions SET amount = 0, settled_amount = 0 WHERE id = '$R1';"

# A paid row without an invoice.
NOINV="paid_row_without_invoice"
exclusion "paid row of a type without an invoice" "$NOINV" "p.type IN ('SALARY', 'SENIOR_INCOME', 'PAYOUT')" "$(paid EXPENSE)"
exclusion "income paid through a payout request" "$NOINV" "(p.type = 'PAYOUT') = (p.payout_request_id IS NOT NULL)" \
  "$(paid SENIOR_INCOME '' '' "$REQUEST")"
exclusion "paid row with its invoice" "$NOINV" "p.invoice_document_id IS NULL" \
  "$(paid SALARY) WITH d AS (INSERT INTO documents (owner_id, category, name, s3_key, size_bytes, mime_type, uploaded_by)
  VALUES ('$U', 'INVOICE', 'fi-control.pdf', 'fi-control', 1, 'application/pdf', '$U') RETURNING id)
UPDATE transactions SET invoice_document_id = d.id FROM d WHERE transactions.id = '$R1';"
exclusion "paid row created before the cut-off" "$NOINV" "p.created_at >= TIMESTAMPTZ '2026-07-06 00:00:00+00'" \
  "$(paid SALARY "TIMESTAMPTZ '2026-07-05 23:59:00+00'")"
exclusion "paid row, deleted" "$NOINV" "p.deleted_at IS NULL" "$(paid SALARY '' 'now()')"
exclusion "salary not paid yet" "$NOINV" "p.status = 'PAID'" "$(paid SALARY '' '' '' PENDING)"
exclusion "paid row changed within the hour" "$NOINV" "p.updated_at < CURRENT_TIMESTAMP - interval '1 hour'" \
  "$(paid SALARY '' '' '' '' 'now()')"
for seed in "$(paid SENIOR_INCOME)" "$(paid PAYOUT '' '' "$REQUEST")"; do
  fresh_db "$seed"
  run_check "$SQL" "$DB" "$DB"
  expect "red: a paid senior share, then a paid payout, without an invoice" violations "violations: ${NOINV}=1"
done
fresh_db "$(paid PAYOUT)"
run_check "$SQL" "$DB" "$DB"
expect "a paid payout without a request needs no invoice" ok "ok: ${N} invariants clean"

# Tolerance boundaries: one minor unit over is still clean.
fresh_db "UPDATE transactions SET amount = 95.000001 WHERE id = '$S1';
UPDATE transactions SET settled_amount = 10.000001 WHERE id = '$S3';
UPDATE payout_requests SET payable_amount = 100.000001 WHERE senior_id = '$U';"
run_check "$SQL" "$DB" "$DB"
expect "one minor unit over each bound is clean" ok "ok: ${N} invariants clean"

# A confirmed payout beside its request is healthy; the same row is a violation only
# once the table is empty, also when the transaction itself is deleted.
exclusion "confirmed payout, payout_requests holds rows" payout_requests_lost \
  "NOT EXISTS (SELECT 1 FROM payout_requests)" "$(confirmed)"
fresh_db "$(confirmed 'now()') DELETE FROM payout_requests;"
run_check "$SQL" "$DB" "$DB"
expect "red: a deleted confirmed payout still proves the lost requests" violations "violations: payout_requests_lost=1"
# An empty payout_requests table before the first confirmed payout is a legitimate
# state: transactions alone prove finance data.
fresh_db "DELETE FROM payout_requests;"
run_check "$SQL" "$DB" "$DB"
expect "no payout request rows is ok, with the empty-table note" ok "ok: ${N} invariants clean; payout_requests is empty, its invariants judged nothing"
# No transaction rows: HAS_ROWS is false, never ok.
fresh_db "DELETE FROM transactions;"
run_check "$SQL" "$DB" "$DB"
expect "no transaction rows is not_run" not_run "not_run: no proof of finance data"

# The role: without it the session is the login user, never ok.
fresh_db
run_check "$SQL" "$DB" "$DB" '-c default_transaction_read_only=on'
expect "a session without the read role is not_run" not_run "not_run: session role is not pg_read_all_data"
priv="$(docker exec -i -e PGOPTIONS='-c role=pg_read_all_data' "$PG_CONTAINER" psql -X -q -At -U crm_user -d "$DB" \
  -c "SELECT current_user || '|' || has_table_privilege(current_user, 'transactions', 'SELECT') || '|' || has_table_privilege(current_user, 'transaction_audit_log', 'SELECT') || '|' || has_table_privilege(current_user, 'transactions', 'UPDATE') || '|' || has_table_privilege(current_user, 'users', 'INSERT')" || true)"
[ "$priv" = "pg_read_all_data|true|true|false|false" ] && pass "the read role can SELECT and cannot UPDATE or INSERT" ||
  fail "read role privileges: got '$priv'"
set +e
docker exec -i -e PGOPTIONS='-c role=pg_read_all_data' "$PG_CONTAINER" psql -X -q -At -U crm_user -v ON_ERROR_STOP=1 \
  -v VERBOSITY=sqlstate -d "$DB" -c "UPDATE users SET drop_share_percent = 7 WHERE id = '$U'" >/dev/null 2>"$WORK/err"
RC=$?
set -e
[ "$RC" != 0 ] && grep -q '42501' "$WORK/err" && pass "a write under the read role (not read-only) stops with SQLSTATE 42501" ||
  fail "write under the read role: rc=$RC, expected SQLSTATE 42501"
after="$(psql_in -d "$DB" -c "SELECT COALESCE(drop_share_percent::text, 'null') FROM users WHERE id = '$U'")"
[ "$after" != 7 ] && pass "write under the read role: the row is unchanged" || fail "write under the read role: the row changed"

# No row level security on the tables read (the read role does not bypass it).
rls="$(psql_in -d "$DB" -c "SELECT count(*) || '|' || count(*) FILTER (WHERE relrowsecurity OR relforcerowsecurity) FROM pg_class
  WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace
    AND relname IN ('users', 'teams', 'projects', 'project_finance_settings', 'transactions', 'payout_requests', 'transaction_audit_log')")"
[ "$rls" = "7|0" ] && pass "the seven tables read have no row level security" || fail "row level security check: got '$rls', want 7|0"
# A table with row level security: the session raises an error instead of
# reading filtered rows, so the run is not_run. The policy hides the one row
# that carries a violation; without row_security=off the run reads ok.
RLS_SEED="$(violation_for split_shares_exceed_income)
ALTER TABLE transactions ENABLE ROW LEVEL SECURITY;
CREATE POLICY fi_control_hide ON transactions FOR SELECT USING (id <> '$S1');"
fresh_db "$RLS_SEED"
run_check "$SQL" "$DB" "$DB"
expect "a table with row level security is not_run" not_run "not_run: producer exit ${RC}"
# VERBOSITY sqlstate prints only the code; the control below shows the policy is the cause.
[ "$RC" != 0 ] && grep -q '42501' <<<"$ERR" && pass "row level security: psql stopped with SQLSTATE 42501" ||
  fail "row level security: expected psql to stop with SQLSTATE 42501 (rc=$RC)"
run_check "$SQL" "$DB" "$DB" '-c default_transaction_read_only=on -c role=pg_read_all_data'
expect "control: without row_security=off the hidden violation reads ok" ok "ok: ${N} invariants clean"
fresh_db

# The session cannot write: an UPDATE inserted before END fails with 25006.
sed "s/^SELECT 'END';$/UPDATE users SET drop_share_percent = 7 WHERE id = '$U';\nSELECT 'END';/" "$SQL" >"$WORK/write.sql"
grep -q "^UPDATE users SET drop_share_percent = 7" "$WORK/write.sql" || { echo "::error::could not build the write probe"; exit 1; }
run_check "$WORK/write.sql" "$DB" "$DB"
expect "a write inside the session is not_run" not_run "not_run: producer exit ${RC}"
[ "$RC" != 0 ] && grep -q '25006' <<<"$ERR" && pass "write probe stopped with SQLSTATE 25006" ||
  fail "write probe: expected psql to stop with SQLSTATE 25006 (rc=$RC)"
after="$(psql_in -d "$DB" -c "SELECT COALESCE(drop_share_percent::text, 'null') FROM users WHERE id = '$U'")"
[ "$after" != 7 ] && pass "write probe: the row is unchanged" || fail "write probe: the row changed"

# Wrong database: the SQL refuses it in-session, and the interpreter too.
run_check "$SQL" crm_db crm_db
expect "wrong database is not_run" not_run "not_run: producer exit ${RC}"
[ "$RC" != 0 ] || fail "wrong database: psql exited 0"

# Missing -v expected_db: never judged.
set +e
out="$(docker exec -i -e PGOPTIONS="$RO_OPTS" "$PG_CONTAINER" psql -X -q -At -U crm_user -v ON_ERROR_STOP=1 -d "$DB" <"$SQL" 2>"$WORK/err")"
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

EXPECTED_PASSES=$((EXPECTED_FIXED + PCT_N))
echo
echo "== finance invariant controls: ${PASSES} passed, ${FAILS} failed, ${EXPECTED_PASSES} expected ($(psql_in -d postgres -c 'SHOW server_version')) =="
[ "$FAILS" -eq 0 ] && [ "$PASSES" -eq "$EXPECTED_PASSES" ]
