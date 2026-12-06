-- =============================================================================
-- Copy the income's manager snapshot onto existing IOU and cash rows — ONE-TIME DATA-FIX
-- (manager-role plan PR 7a, design §4.4a)
-- =============================================================================
--
-- APPLY:
--   psql -v ON_ERROR_STOP=1 -v VERBOSITY=terse --single-transaction < <this file>
--
-- WHY
--   From PR 7a every IOU and cash row written for an income copies that income's manager
--   snapshot (`manager_id`, `manager_share_percent`, `manager_share_percent_source`); a MANAGER
--   reads money by that row snapshot, never by the project's current manager. Rows written before
--   PR 7a carry no snapshot. This file gives them the one PR 7a would have written.
--
-- WHICH ROWS (period after the cutoff only: `period_month > '2026-11'`; every row of the old
-- model, `<= '2026-11'`, is left exactly as it is)
--   1. Through the income (`source_income_transaction_id`): the company IOUs the admin USDT
--      declaration booked (SENIOR_PENDING_PAYOUT / DROP_PENDING_PAYOUT, or the SENIOR_INCOME /
--      PAYOUT_DROP they were settled into in place). Copies that income's snapshot.
--   2. Through the payout request (the batch): its PAYOUT and PAYOUT_CONFIRMED rows (their own
--      `payout_request_id`) and the IOUs its drop payout booked (`payout_request_id`, or, once
--      settled, the obligation's `payout_request_id`: settling resets the row's own one). The
--      snapshot is the batch's, as `batchManagerSnapshot` (finance/cash-manager-snapshot.util.ts)
--      computes it: the manager every income of the request names, only when every income is
--      after the cutoff; the share only when every income has the same one; otherwise none.
--      The incomes of a request are its SENIOR_INCOME / DROP_INCOME rows that are not an IOU
--      (no `pending_obligations` row points at them).
--   An IOU row is one some `pending_obligations.source_transaction_id` points at. Never SALARY,
--   EXPENSE or any other type: their writers stamped the snapshot themselves (PR 5a / 5c).
--   Only rows with `manager_id IS NULL` are written.
--
-- ORDER
--   After the container swap and the post-activation health check, with the other one-time
--   data-fixes: the PR 7a API is live, so every row written from then on carries its snapshot.
--
-- SAFETY
--   One DO block in one transaction (--single-transaction). lock_timeout 5s: a row lock held by
--   the live API fails the step loudly instead of queueing it; re-run the deploy. It locks only
--   the `transactions` rows it updates and reads `pending_obligations` without a lock, so it
--   waits in no cycle against a settlement (obligation, then its IOU).
--   Fail-loud: RAISE EXCEPTION (everything rolls back) when, after the update, a row of either
--   set holds a snapshot other than the one its income or batch gives: `manager_id`,
--   `manager_share_percent` or `manager_share_percent_source` (each compared IS DISTINCT FROM the
--   same source the UPDATE used).
--
-- IDEMPOTENT
--   Only `manager_id IS NULL` rows are written, with the value their income or batch gives; a
--   replay finds nothing to write (or the same rows whose batch has no manager) and prints zeros.
--
-- DIAGNOSTIC (read-only, SO2-2; repairs nothing)
--   `period_side_mismatch` counts IOU rows no money touched (no PAID obligation, no
--   `settled_amount`, not PAID except by retention: the rule `lockIncomeCashRowsForResnapshot`
--   applies) whose `period_month` sits on the other side of the cutoff than their source income's.
--   Before PR 7a an ADMIN edit that moved an income across the cutoff left its IOUs' period behind,
--   and both sets above skip such a row. A non-zero prod count is a separate, owner-approved
--   repair; this file never writes those rows and never fails on them.
--
-- OUTPUT: aggregate counts only, no row values.
--   NOTICE:  cash manager backfill: via_income=<n> via_batch=<n> mismatched=0
--   NOTICE:  cash manager backfill diagnostic: period_side_mismatch=<n> (not repaired)
--
-- ROLLBACK
--   Not needed for the API (a row with a snapshot is read the same by an older API, which ignores
--   it). To undo the data: clear the three columns on the rows of the two sets above that a
--   writer did not stamp; nothing else is touched. De-wire this file after the prod run.
-- =============================================================================

DO $$
DECLARE
  n_via_income integer;
  n_via_batch integer;
  n_mismatched integer;
  n_period_side integer;
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);

  -- 1. Through the income.
  WITH updated AS (
    UPDATE transactions t
       SET manager_id = i.manager_id,
           manager_share_percent = i.manager_share_percent,
           manager_share_percent_source = i.manager_share_percent_source,
           updated_at = now()
      FROM transactions i
     WHERE t.source_income_transaction_id = i.id
       AND t.period_month > '2026-11'
       AND t.manager_id IS NULL
       AND i.manager_id IS NOT NULL
       AND t.type IN ('SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT', 'SENIOR_INCOME', 'PAYOUT_DROP')
       AND EXISTS (SELECT 1 FROM pending_obligations o WHERE o.source_transaction_id = t.id)
    RETURNING 1
  )
  SELECT count(*) INTO n_via_income FROM updated;

  -- 2. Through the payout request. CTEs, not temp tables: this file creates no relation
  -- (check-prod-ddl-wiring.py GRANTS-AFTER-CREATORS). The set does not read manager_id of the
  -- rows it writes, so the verify below recomputes the same set after the UPDATE.
  WITH bm AS (
    SELECT i.payout_request_id AS request_id,
           (array_agg(i.manager_id))[1] AS manager_id,
           (array_agg(i.manager_share_percent))[1] AS manager_share_percent,
           (array_agg(i.manager_share_percent_source))[1] AS manager_share_percent_source,
           bool_and(i.manager_id IS NOT NULL AND i.period_month > '2026-11') AS all_after_cutoff,
           count(DISTINCT i.manager_id) AS managers,
           count(DISTINCT coalesce(i.manager_share_percent::text, '-') || '|' ||
                          coalesce(i.manager_share_percent_source, '-')) AS shares
      FROM transactions i
     WHERE i.payout_request_id IS NOT NULL
       AND i.type IN ('SENIOR_INCOME', 'DROP_INCOME')
       AND NOT EXISTS (SELECT 1 FROM pending_obligations o WHERE o.source_transaction_id = i.id)
     GROUP BY i.payout_request_id
  ),
  br AS (
    SELECT t.id, b.manager_id,
           CASE WHEN b.shares = 1 THEN b.manager_share_percent END AS manager_share_percent,
           CASE WHEN b.shares = 1 THEN b.manager_share_percent_source END AS manager_share_percent_source
      FROM transactions t
      JOIN bm b
        ON b.request_id = coalesce(
             t.payout_request_id,
             (SELECT o.payout_request_id FROM pending_obligations o
               WHERE o.source_transaction_id = t.id LIMIT 1))
     WHERE b.all_after_cutoff
       AND b.managers = 1
       AND t.period_month > '2026-11'
       AND t.source_income_transaction_id IS NULL
       AND (
         t.type IN ('PAYOUT', 'PAYOUT_CONFIRMED')
         OR (t.type IN ('SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT', 'SENIOR_INCOME', 'PAYOUT_DROP')
             AND EXISTS (SELECT 1 FROM pending_obligations o WHERE o.source_transaction_id = t.id))
       )
  ),
  updated AS (
    UPDATE transactions t
       SET manager_id = r.manager_id,
           manager_share_percent = r.manager_share_percent,
           manager_share_percent_source = r.manager_share_percent_source,
           updated_at = now()
      FROM br r
     WHERE t.id = r.id
       AND t.manager_id IS NULL
    RETURNING 1
  )
  SELECT count(*) INTO n_via_batch FROM updated;

  -- Verify: every row of both sets now holds the snapshot its income or batch gives, all three
  -- columns (SO1-5), each against the same source the UPDATE above used.
  WITH bm AS (
    SELECT i.payout_request_id AS request_id,
           (array_agg(i.manager_id))[1] AS manager_id,
           (array_agg(i.manager_share_percent))[1] AS manager_share_percent,
           (array_agg(i.manager_share_percent_source))[1] AS manager_share_percent_source,
           bool_and(i.manager_id IS NOT NULL AND i.period_month > '2026-11') AS all_after_cutoff,
           count(DISTINCT i.manager_id) AS managers,
           count(DISTINCT coalesce(i.manager_share_percent::text, '-') || '|' ||
                          coalesce(i.manager_share_percent_source, '-')) AS shares
      FROM transactions i
     WHERE i.payout_request_id IS NOT NULL
       AND i.type IN ('SENIOR_INCOME', 'DROP_INCOME')
       AND NOT EXISTS (SELECT 1 FROM pending_obligations o WHERE o.source_transaction_id = i.id)
     GROUP BY i.payout_request_id
  ),
  br AS (
    SELECT t.id, b.manager_id,
           CASE WHEN b.shares = 1 THEN b.manager_share_percent END AS manager_share_percent,
           CASE WHEN b.shares = 1 THEN b.manager_share_percent_source END AS manager_share_percent_source
      FROM transactions t
      JOIN bm b
        ON b.request_id = coalesce(
             t.payout_request_id,
             (SELECT o.payout_request_id FROM pending_obligations o
               WHERE o.source_transaction_id = t.id LIMIT 1))
     WHERE b.all_after_cutoff
       AND b.managers = 1
       AND t.period_month > '2026-11'
       AND t.source_income_transaction_id IS NULL
       AND (
         t.type IN ('PAYOUT', 'PAYOUT_CONFIRMED')
         OR (t.type IN ('SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT', 'SENIOR_INCOME', 'PAYOUT_DROP')
             AND EXISTS (SELECT 1 FROM pending_obligations o WHERE o.source_transaction_id = t.id))
       )
  )
  SELECT count(*) INTO n_mismatched
    FROM (
      SELECT t.id
        FROM transactions t
        JOIN transactions i ON i.id = t.source_income_transaction_id
       WHERE t.period_month > '2026-11'
         AND i.manager_id IS NOT NULL
         AND t.type IN ('SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT', 'SENIOR_INCOME', 'PAYOUT_DROP')
         AND EXISTS (SELECT 1 FROM pending_obligations o WHERE o.source_transaction_id = t.id)
         AND (t.manager_id IS DISTINCT FROM i.manager_id
              OR t.manager_share_percent IS DISTINCT FROM i.manager_share_percent
              OR t.manager_share_percent_source IS DISTINCT FROM i.manager_share_percent_source)
      UNION ALL
      SELECT t.id
        FROM transactions t
        JOIN br r ON r.id = t.id
       WHERE t.manager_id IS DISTINCT FROM r.manager_id
          OR t.manager_share_percent IS DISTINCT FROM r.manager_share_percent
          OR t.manager_share_percent_source IS DISTINCT FROM r.manager_share_percent_source
    ) m;

  RAISE NOTICE 'cash manager backfill: via_income=% via_batch=% mismatched=%',
    n_via_income, n_via_batch, n_mismatched;
  IF n_mismatched > 0 THEN
    RAISE EXCEPTION 'cash manager backfill: % row(s) hold a snapshot other than their income or batch gives; rolled back, nothing changed', n_mismatched;
  END IF;

  -- Diagnostic (SO2-2): read-only, a count only, never a failure.
  SELECT count(*) INTO n_period_side
    FROM transactions t
    JOIN transactions i ON i.id = t.source_income_transaction_id
   WHERE t.deleted_at IS NULL
     AND EXISTS (SELECT 1 FROM pending_obligations o WHERE o.source_transaction_id = t.id)
     AND NOT EXISTS (SELECT 1 FROM pending_obligations o
                      WHERE o.source_transaction_id = t.id AND o.status = 'PAID')
     AND t.settled_amount IS NULL
     AND (t.status <> 'PAID' OR t.funding_source IS NOT DISTINCT FROM 'RETAINED')
     AND (t.period_month > '2026-11') IS DISTINCT FROM (i.period_month > '2026-11');
  RAISE NOTICE 'cash manager backfill diagnostic: period_side_mismatch=% (not repaired)', n_period_side;
END $$;
