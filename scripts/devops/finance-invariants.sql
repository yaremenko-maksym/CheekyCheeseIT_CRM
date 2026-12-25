-- finance-invariants.sql — the nightly read-only finance invariant check
-- (task-audit-hardening §H2). Run by scripts/devops/check-finance-invariants.sh
-- through psql; the same file runs against a seeded copy of the real schema in
-- CI (scripts/devops/ci-finance-invariants-controls.sh).
--
-- Contract with the interpreter (check-finance-invariants.sh --interpret):
--   DB=<current_database()>
--   READ_ONLY=on
--   ROLE=pg_read_all_data              the session runs as the built-in read role
--   HAS_ROWS=true                      transactions holds rows (an empty
--                                      payout_requests table is a legitimate state
--                                      until the first payout is confirmed)
--   PAYOUT_ROWS=true|false             payout_requests holds rows; `false` keeps `ok`
--                                      and names the table whose invariants judged nothing;
--                                      payout_requests_lost judges the empty table itself
--   INV|<name>|<violation count>     one line per `-- invariant: <name>` marker
--   END
-- The interpreter reads the invariant names from the markers in THIS file, so
-- a query without a marker, or a marker without a query, is `not_run`.
--
-- Rules for every query here: SELECT only, no DDL, no temp table, no function
-- with a side effect (the lint allows a fixed list of names). Money is compared
-- as numeric (columns are numeric(18,6) / numeric(20,6)); 0.000001 is one minor
-- unit (MIN_TRANSACTION_AMOUNT), the same tolerance the code uses. A cut-off is
-- the time the code that guarantees the invariant was live on production (the
-- end of the deploy that carried it); rows written before it are not judged.
--
-- The caller must pass -v expected_db=<name>; without it the reference below
-- is a syntax error and the run stops (not_run), which is the intent. The name
-- check proves only that psql opened the database it was asked for; HAS_ROWS
-- proves that database holds finance data at all. An invariant over a table
-- without rows judges nothing.

\set ON_ERROR_STOP 1
\set VERBOSITY sqlstate
\pset pager off
\pset format unaligned
\pset tuples_only on

BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '15s';
SET LOCAL lock_timeout = '5s';

SELECT current_database() = :'expected_db' AS db_ok \gset
\if :db_ok
\else
  \echo DB=wrong
  -- Stop with an error (ON_ERROR_STOP → psql exit 3): a wrong database is never judged.
  SELECT 'wrong database'::int;
\endif

SELECT 'DB=' || current_database();
SELECT 'READ_ONLY=' || current_setting('transaction_read_only');
SELECT 'ROLE=' || current_user;
SELECT 'HAS_ROWS=' || (EXISTS (SELECT 1 FROM transactions))::text;
SELECT 'PAYOUT_ROWS=' || (EXISTS (SELECT 1 FROM payout_requests))::text;

-- invariant: share_percent_out_of_range
-- Every share percent (config and per-row snapshot) lies in 0..100. Every API
-- input is z.number().int().min(0).max(100) in @crm/shared, and snapshots copy
-- those values. NULL means "not set" and is not judged. No cut-off.
SELECT 'INV|share_percent_out_of_range|' || (
    (SELECT count(*) FROM users
      WHERE senior_share_percent NOT BETWEEN 0 AND 100
         OR pending_senior_share_percent NOT BETWEEN 0 AND 100
         OR drop_share_percent NOT BETWEEN 0 AND 100
         OR manager_share_percent NOT BETWEEN 0 AND 100)
  + (SELECT count(*) FROM teams
      WHERE senior_share_percent_override NOT BETWEEN 0 AND 100
         OR manager_share_percent_override NOT BETWEEN 0 AND 100)
  + (SELECT count(*) FROM projects
      WHERE senior_share_percent_override NOT BETWEEN 0 AND 100
         OR manager_share_percent_override NOT BETWEEN 0 AND 100
         OR pending_senior_share_percent_override NOT BETWEEN 0 AND 100
         OR drop_share_percent_override NOT BETWEEN 0 AND 100)
  + (SELECT count(*) FROM project_finance_settings
      WHERE senior_share_percent_override NOT BETWEEN 0 AND 100
         OR drop_share_percent_override NOT BETWEEN 0 AND 100)
  + (SELECT count(*) FROM transactions
      WHERE senior_share_percent NOT BETWEEN 0 AND 100
         OR manager_share_percent NOT BETWEEN 0 AND 100
         OR drop_share_percent NOT BETWEEN 0 AND 100
         OR settled_share_percent NOT BETWEEN 0 AND 100)
);

-- invariant: split_shares_exceed_income
-- The open shares booked from one income (rows linked by
-- source_income_transaction_id) are each >= 0 and together exceed the income by
-- at most one minor unit (the double half-unit tie). Judged only while every
-- linked row is an open share in the income's currency with nothing settled:
-- once a share is paid, the edit cascade floors it at what was paid, so the sum
-- may legally pass the income. Cut-off 2026-12-23 19:26:00 UTC: the deploy that
-- carried #1829 (a split over 100 % refused on declaration) ended at 19:25:53.
-- Not judged: an income with a share whose amount was set by a direct admin edit
-- (journalled AMOUNT_OR_RECEIVER_CHANGE with an amount entry on the share row).
-- That edit is an operator's explicit figure and is not bounded by the income,
-- so the split guarantee does not cover it.
SELECT 'INV|split_shares_exceed_income|' || count(*) FROM (
  SELECT i.id
    FROM transactions i
    JOIN transactions s
      ON s.source_income_transaction_id = i.id
     AND s.deleted_at IS NULL
   WHERE i.deleted_at IS NULL
     AND i.created_at >= TIMESTAMPTZ '2026-12-23 19:26:00+00'
   GROUP BY i.id, i.amount
  HAVING bool_and(s.type IN ('SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT'))
     AND bool_and(s.currency = i.currency)
     AND bool_and(COALESCE(s.settled_amount, 0) = 0)
     AND bool_and(NOT EXISTS (SELECT 1 FROM transaction_audit_log a WHERE a.target_id = s.id AND a.action = 'AMOUNT_OR_RECEIVER_CHANGE' AND a.metadata ? 'amount'))
     AND (sum(s.amount) - i.amount > 0.000001 OR min(s.amount) < 0)
) split_violations;

-- invariant: settled_exceeds_amount
-- What was paid against a row never exceeds its amount: the settle arithmetic
-- pays at most amount - settled, and the edit cascade floors a lowered amount
-- at settled_amount (an overpaid closed row is left untouched and journalled).
-- Only judged when both figures are in one currency; a NULL settled_amount or
-- settled_currency never compares true. Cut-off 2026-08-24 08:16:00 UTC: the
-- guarantee came with #607, #608 and #610, and the first deploy carrying #610
-- ended at 08:15:28.
SELECT 'INV|settled_exceeds_amount|' || count(*)
  FROM transactions t
 WHERE t.deleted_at IS NULL
   AND t.settled_currency = t.currency
   AND t.settled_amount - t.amount > 0.000001
   AND t.created_at >= TIMESTAMPTZ '2026-08-24 08:16:00+00';

-- invariant: payable_outside_income
-- A payout request's payable amount lies in [0, income]: it is the sum of
-- per-row company remainders, each rounded from a share in 0..100, and the
-- request is written once. No cut-off.
SELECT 'INV|payable_outside_income|' || count(*)
  FROM payout_requests
 WHERE payable_amount < 0
    OR income_amount < 0
    OR payable_amount - income_amount > 0.000001;

-- invariant: payout_requests_lost
-- A confirmed payout proves a payout request: only the payout settlement writes a
-- PAYOUT_CONFIRMED row, and no code deletes a request. The link from transactions is
-- ON DELETE SET NULL, so a lost table leaves these rows behind. While payout_requests
-- is empty, each of them is one violation; a table with rows is never one, and neither
-- is an empty table before the first confirmed payout. A deleted transaction proves
-- the request as well, so deleted_at is not looked at. No cut-off.
SELECT 'INV|payout_requests_lost|' || count(*)
  FROM transactions t
 WHERE t.type = 'PAYOUT_CONFIRMED'
   AND NOT EXISTS (SELECT 1 FROM payout_requests);

SELECT 'END';
ROLLBACK;
