-- finance-invariants.sql — the nightly read-only finance invariant check
-- (task-audit-hardening §H2). Run by scripts/devops/check-finance-invariants.sh
-- through psql; the same file runs against a seeded copy of the real schema in
-- CI (scripts/devops/ci-finance-invariants-controls.sh).
--
-- Contract with the interpreter (check-finance-invariants.sh --interpret):
--   DB=<current_database()>
--   READ_ONLY=on
--   INV|<name>|<violation count>     one line per `-- invariant: <name>` marker
--   END
-- The interpreter reads the invariant names from the markers in THIS file, so
-- a query without a marker, or a marker without a query, is `not_run`.
--
-- Rules for every query here: SELECT only, no DDL, no temp table, no function
-- with a side effect. Money is compared as numeric (columns are numeric(18,6) /
-- numeric(20,6)); 0.000001 is one minor unit (MIN_TRANSACTION_AMOUNT), the same
-- tolerance the code uses. Cut-off dates are the merge times of the PRs whose
-- code first guarantees the invariant; rows written before them are not judged.
--
-- The caller must pass -v expected_db=<name>; without it the reference below
-- is a syntax error and the run stops (not_run), which is the intent.

\set ON_ERROR_STOP 1
\set VERBOSITY sqlstate
\pset pager off
\pset format unaligned
\pset tuples_only on

BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '60s';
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
-- may legally pass the income. Cut-off 2026-12-23 19:12:22 UTC (#1829): a split
-- over 100 % was refused on declaration only from then.
SELECT 'INV|split_shares_exceed_income|' || count(*) FROM (
  SELECT i.id
    FROM transactions i
    JOIN transactions s
      ON s.source_income_transaction_id = i.id
     AND s.deleted_at IS NULL
   WHERE i.deleted_at IS NULL
     AND i.created_at >= TIMESTAMPTZ '2026-12-23 19:12:22+00'
   GROUP BY i.id, i.amount
  HAVING bool_and(s.type IN ('SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT'))
     AND bool_and(s.currency = i.currency)
     AND bool_and(COALESCE(s.settled_amount, 0) = 0)
     AND (sum(s.amount) - i.amount > 0.000001 OR min(s.amount) < 0)
) split_violations;

-- invariant: settled_exceeds_amount
-- What was paid against a row never exceeds its amount: the settle arithmetic
-- pays at most amount - settled, and the edit cascade floors a lowered amount
-- at settled_amount (an overpaid closed row is left untouched and journalled).
-- Only judged when both figures are in one currency. Cut-off 2026-08-22
-- 11:34:06 UTC (#598, the same day settled_amount was added).
SELECT 'INV|settled_exceeds_amount|' || count(*)
  FROM transactions
 WHERE deleted_at IS NULL
   AND settled_amount IS NOT NULL
   AND settled_currency = currency
   AND settled_amount - amount > 0.000001
   AND created_at >= TIMESTAMPTZ '2026-08-22 11:34:06+00';

-- invariant: reopened_share_nothing_left
-- An open share (pending type, PENDING_PAYMENT, an open obligation) with
-- nothing left to pay (amount - settled_amount <= one minor unit) is closed by
-- the edit cascade in the same transaction (#1829). Only judged when the row,
-- its settle and its obligation share one currency. Cut-off 2026-12-23
-- 19:12:22 UTC (#1829): an older row in this state is closed only by its next
-- edit or settle.
SELECT 'INV|reopened_share_nothing_left|' || count(*)
  FROM transactions t
 WHERE t.deleted_at IS NULL
   AND t.type IN ('SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT')
   AND t.status = 'PENDING_PAYMENT'
   AND t.settled_amount > 0
   AND t.settled_currency = t.currency
   AND t.amount - t.settled_amount <= 0.000001
   AND t.created_at >= TIMESTAMPTZ '2026-12-23 19:12:22+00'
   AND EXISTS (
     SELECT 1 FROM pending_obligations o
      WHERE o.source_transaction_id = t.id
        AND o.status = 'PENDING'
        AND o.currency = t.currency
   );

-- invariant: payable_outside_income
-- A payout request's payable amount lies in [0, income]: it is the sum of
-- per-row company remainders, each rounded from a share in 0..100, and the
-- request is written once. No cut-off.
SELECT 'INV|payable_outside_income|' || count(*)
  FROM payout_requests
 WHERE payable_amount < 0
    OR income_amount < 0
    OR payable_amount - income_amount > 0.000001;

SELECT 'END';
ROLLBACK;
