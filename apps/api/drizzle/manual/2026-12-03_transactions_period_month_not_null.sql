-- =============================================================================
-- transactions.period_month becomes NOT NULL — PERMANENT CONSTRAINT
-- (manager-role plan PR 4b, design §4.1)
-- =============================================================================
--
-- APPLY:
--   psql -v ON_ERROR_STOP=1 --single-transaction < <this file>
--
-- ORDER
--   Right after 2026-12-02_transactions_period_month.sql, before the container swap. That file
--   replays on every deploy and stamps any row an old image wrote since the last one, so by
--   the time this file runs no row should be NULL. Ships only after PR 4's deploy is confirmed
--   on prod (owner, 2026-12-03): every running image already writes the column on every insert.
--
-- SAFETY
--   - One DO block under --single-transaction: it commits whole or not at all. Without
--     --single-transaction the SET LOCAL below warns and has no effect.
--   - Three-way guard on information_schema.columns (the same schema as the ALTER):
--       column missing     -> RAISE (PR 4's file did not run: stop the deploy);
--       is_nullable = 'NO' -> NOTICE and return: a replay takes no table lock and writes nothing;
--       is_nullable = 'YES'-> fail-loud count of NULL rows, then SET NOT NULL.
--   - The fail-loud message carries the count only, never row data: the deploy log is public.
--   - No data rewrite. SET NOT NULL scans the table once under ACCESS EXCLUSIVE, on the first
--     apply only; the table is small, so the lock is held for milliseconds.
--   - `lock_timeout` (10s, transaction-local) bounds the wait for that lock. If one of the
--     still-serving old API's transactions holds a lock on transactions longer than that, this
--     file FAILS (lock_not_available) instead of queueing every read and write behind the
--     ALTER. The deploy stops before the container swap and the old API keeps serving; retry.
--
-- VIEW
--   `non_deleted_transactions` needs nothing: a view column never carries NOT NULL in
--   Postgres, and the view already has `period_month` (PR 4's file). The view is not touched.
--
-- ROLLBACK (schema): ALTER TABLE transactions ALTER COLUMN period_month DROP NOT NULL;
--   Rolling the API image back to PR 4 or later is safe without it: those images write the
--   column on every insert. An image BELOW PR 4 inserts transactions without it, so each such
--   insert fails 23502 until the constraint is dropped (the deploy's rollback guard already
--   refuses a target that lacks this file).
-- =============================================================================

SET LOCAL lock_timeout = '10s';

DO $$
DECLARE
  nullable text;
  null_rows bigint;
BEGIN
  SELECT c.is_nullable INTO nullable
    FROM information_schema.columns c
   WHERE c.table_schema = current_schema()
     AND c.table_name = 'transactions'
     AND c.column_name = 'period_month';

  IF nullable IS NULL THEN
    RAISE EXCEPTION 'transactions.period_month does not exist';
  END IF;

  IF nullable = 'NO' THEN
    RAISE NOTICE 'transactions.period_month is already NOT NULL; nothing to do';
    RETURN;
  END IF;

  SELECT count(*) INTO null_rows FROM transactions WHERE period_month IS NULL;
  IF null_rows > 0 THEN
    RAISE EXCEPTION 'transactions.period_month NOT NULL refused: % row(s) still have period_month IS NULL', null_rows;
  END IF;

  ALTER TABLE transactions ALTER COLUMN period_month SET NOT NULL;
  RAISE NOTICE 'transactions.period_month is now NOT NULL (0 NULL rows checked)';
END
$$;
