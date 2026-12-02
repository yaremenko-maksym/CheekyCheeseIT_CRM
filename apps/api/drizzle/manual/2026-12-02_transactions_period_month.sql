-- =============================================================================
-- transactions.period_month: the profit / cash period of a row, `YYYY-MM` in Europe/Kyiv
-- (manager-role plan PR 4, design §4.1)
-- =============================================================================
--
-- APPLY:
--   psql -v ON_ERROR_STOP=1 --single-transaction < <this file>
--
-- ORDER
--   After 2026-12-02_telemetry_main_thread_stall.sql. Before the container swap: the API of
--   PR 4 writes the column on every transaction insert. The old API ignores it (nullable, no
--   default). A row the old image writes between this file and the swap stays NULL until the
--   next deploy replays this file. Until then the API reads a NULL income period as the Kyiv
--   month of its tx_date (step 2b's value), and a manual confirmation of a NULL-period PAYOUT
--   takes the latest period of its request's incomes (step 2c's value), so both batch rows
--   land in one period.
--
-- WHAT
--   1. Adds the nullable column (plan PR 4b sets NOT NULL later) if it is missing, and
--      re-creates the `non_deleted_transactions` view if it lacks the column: the view is
--      `SELECT *`, and Postgres freezes a view's column list at CREATE time.
--   2. Backfills every row still NULL with the same rules the API applies at insert
--      (`apps/api/src/finance/period-month.util.ts`), in this order, each step touching only
--      rows still NULL:
--        a. SALARY: its salary_month.
--        b. Plain rows and the incomes of a payout batch (not linked to a pending obligation):
--           the Kyiv month of tx_date.
--        c. Batch rows (PAYOUT, PAYOUT_CONFIRMED, any other row with a payout_request_id):
--           the latest period among that request's incomes.
--        d. Company IOU rows (pending_obligations.source_transaction_id), flipped in place or
--           not: their drop batch's latest income period, else their source income's period,
--           else the Kyiv month of the obligation's creation. Never their tx_date, which a
--           settle-in-place overwrites with the settlement day.
--        e. Pre-ADR closing rows (closing_transaction_id <> source_transaction_id): the period
--           of the IOU they close.
--        f. Anything left (a batch without incomes): the Kyiv month of tx_date.
--      The steps run inside one DO block, and only while a NULL row exists: plpgsql plans a
--      statement only when it runs, so a later deploy with nothing to stamp neither scans the
--      table nor needs the source columns these steps read.
--   3. Fails loud if any row is still NULL. The message carries the count only.
--
-- LOCKS
--   ADD COLUMN / CREATE OR REPLACE VIEW take an ACCESS EXCLUSIVE lock, so step 1 runs each only
--   when its relation has no `period_month` column yet (information_schema.columns): only the
--   first apply takes that lock; a replay takes none and never re-creates the view.
--   `lock_timeout` (10s, transaction-local) bounds the wait for it on the first apply. If an
--   old-API transaction holds a lock on transactions longer than that, this file FAILS
--   (lock_not_available) instead of queueing every read and write behind it; the deploy stops
--   before the container swap and the old API keeps serving. Retry the deploy.
--   A replay takes no table lock, so an image below PR 4 (only after a rollback) can insert a
--   NULL row between the backfill and the fail-loud check: the check fails, the deploy stops
--   before the container swap, no data is lost, and a retry stamps the row.
--
-- IDEMPOTENT
--   Step 1 is a no-op once the column exists (the DDL inside it is also `IF NOT EXISTS` /
--   `OR REPLACE` of the same definition); every UPDATE is `WHERE period_month IS NULL`, so a
--   row stamped once is never moved. The replay on every later deploy only stamps rows an old
--   image wrote meanwhile, and skips the steps when there are none.
--
-- ROLLBACK
--   Leave the column: it is nullable and the API below PR 4 never reads it. Dropping it needs
--   the dependent view dropped first and the grants re-applied:
--     DROP VIEW non_deleted_transactions;
--     ALTER TABLE transactions DROP COLUMN IF EXISTS period_month;
--     then re-apply 2026-08-03_non_deleted_transactions_view.sql and 2026-10-18_db_grants.sql.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

-- 1. The column, then the view, each only while it lacks `period_month` (see LOCKS): a replay
--    on a migrated database takes no ACCESS EXCLUSIVE lock and leaves the view alone.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'transactions'
      AND column_name = 'period_month'
  ) THEN
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS period_month varchar(7);
  END IF;

  -- Checked on its own: a database that got the column from `db:push` keeps the old view.
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'non_deleted_transactions'
      AND column_name = 'period_month'
  ) THEN
    CREATE OR REPLACE VIEW non_deleted_transactions AS
    SELECT * FROM transactions WHERE deleted_at IS NULL;
  END IF;
END
$$;

-- 2. The backfill, only while a NULL row exists (see WHAT 2).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM transactions WHERE period_month IS NULL) THEN
    RETURN;
  END IF;

  -- a. SALARY: its salary_month.
  UPDATE transactions
  SET period_month = salary_month
  WHERE period_month IS NULL
    AND type::text = 'SALARY'
    AND salary_month ~ '^[0-9]{4}-[0-9]{2}$';

  -- b. Plain rows and batch incomes, not linked to a pending obligation: Kyiv month of tx_date.
  UPDATE transactions t
  SET period_month = to_char(t.tx_date AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM')
  WHERE t.period_month IS NULL
    AND (t.payout_request_id IS NULL OR t.type::text IN ('SENIOR_INCOME', 'DROP_INCOME'))
    AND NOT EXISTS (
      SELECT 1 FROM pending_obligations po
      WHERE po.source_transaction_id = t.id OR po.closing_transaction_id = t.id
    );

  -- c. Batch rows: the latest period among the request's incomes (stamped by step b).
  UPDATE transactions t
  SET period_month = b.period_month
  FROM (
    SELECT inc.payout_request_id, max(inc.period_month) AS period_month
    FROM transactions inc
    WHERE inc.payout_request_id IS NOT NULL
      AND inc.type::text IN ('SENIOR_INCOME', 'DROP_INCOME')
      AND inc.period_month IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM pending_obligations po
        WHERE po.source_transaction_id = inc.id OR po.closing_transaction_id = inc.id
      )
    GROUP BY inc.payout_request_id
  ) b
  WHERE t.period_month IS NULL
    AND t.payout_request_id = b.payout_request_id
    AND NOT EXISTS (
      SELECT 1 FROM pending_obligations po
      WHERE po.source_transaction_id = t.id OR po.closing_transaction_id = t.id
    );

  -- d. Company IOU rows: batch period, else source income period, else obligation creation month.
  UPDATE transactions t
  SET period_month = s.period_month
  FROM (
    SELECT
      po.source_transaction_id AS id,
      max(
        coalesce(
          batch.period_month,
          inc.period_month,
          to_char(po.created_at AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM')
        )
      ) AS period_month
    FROM pending_obligations po
    JOIN transactions iou ON iou.id = po.source_transaction_id
    LEFT JOIN transactions inc ON inc.id = iou.source_income_transaction_id
    LEFT JOIN (
      SELECT bi.payout_request_id, max(bi.period_month) AS period_month
      FROM transactions bi
      WHERE bi.payout_request_id IS NOT NULL
        AND bi.type::text IN ('SENIOR_INCOME', 'DROP_INCOME')
        AND bi.period_month IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM pending_obligations po2
          WHERE po2.source_transaction_id = bi.id OR po2.closing_transaction_id = bi.id
        )
      GROUP BY bi.payout_request_id
    ) batch ON batch.payout_request_id = coalesce(po.payout_request_id, iou.payout_request_id)
    GROUP BY po.source_transaction_id
  ) s
  WHERE t.period_month IS NULL
    AND t.id = s.id;

  -- e. Pre-ADR closing rows: the period of the IOU they close.
  UPDATE transactions t
  SET period_month = s.period_month
  FROM (
    SELECT po.closing_transaction_id AS id, max(src.period_month) AS period_month
    FROM pending_obligations po
    JOIN transactions src ON src.id = po.source_transaction_id
    WHERE po.closing_transaction_id IS NOT NULL
      AND po.closing_transaction_id <> po.source_transaction_id
      AND src.period_month IS NOT NULL
    GROUP BY po.closing_transaction_id
  ) s
  WHERE t.period_month IS NULL
    AND t.id = s.id;

  -- f. Anything left: Kyiv month of tx_date.
  UPDATE transactions
  SET period_month = to_char(tx_date AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM')
  WHERE period_month IS NULL;
END
$$;

-- Fail loud: no row may stay NULL. The count only, never row data.
DO $$
DECLARE
  remaining bigint;
BEGIN
  SELECT count(*) INTO remaining FROM transactions WHERE period_month IS NULL;
  IF remaining > 0 THEN
    RAISE EXCEPTION 'transactions.period_month backfill left % row(s) NULL', remaining;
  END IF;
END
$$;
