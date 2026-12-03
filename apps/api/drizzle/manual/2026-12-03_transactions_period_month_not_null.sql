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
--       is_nullable = 'YES'-> LOCK TABLE ... ACCESS EXCLUSIVE, fail-loud count of NULL rows,
--                             then SET NOT NULL. One ACCESS EXCLUSIVE lock covers both the
--                             NULL count and the ALTER (no lock upgrade). The refusal path (NULL
--                             rows found) also takes it (the wait bounded by the 10s lock_timeout
--                             below) and holds it briefly, until the RAISE rolls back.
--   - The fail-loud message carries the count only, never row data: the deploy log is public.
--   - No data rewrite. The NULL count and the SET NOT NULL validation each scan the table, both
--     under the one ACCESS EXCLUSIVE lock, on the first apply only; the table is small, so the
--     lock is still held for milliseconds.
--   - `lock_timeout` (10s, transaction-local) bounds the wait for that lock, on the first apply
--     only. While this file waits, new queries on transactions queue behind its pending lock,
--     for up to 10s. If one of the still-serving old API's transactions holds a lock on
--     transactions longer than that, this file FAILS 55P03 (lock_not_available), the queue
--     drains, and the deploy stops before the container swap; the old API keeps serving. Retry.
--
-- VIEW
--   `non_deleted_transactions` needs nothing: a view column never carries NOT NULL in
--   Postgres, and the view already has `period_month` (PR 4's file). The view is not touched.
--
-- ROLLBACK
--   Image: the deploy's rollback-target file guard refuses any target commit that lacks this
--   file, PR 4 included, so an automatic rollback can only go to a commit that ships it.
--   Images from PR 4 on write the column on every insert; an image below PR 4 does not, and
--   each of its inserts would fail 23502 while the constraint stands.
--   Schema: a manual step, never run by the deploy (runbook docs/runbooks/deployment.md §5.1,
--   manual-SQL table, row 60tbf):
--     ALTER TABLE transactions ALTER COLUMN period_month DROP NOT NULL;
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

  -- Take the ALTER's lock BEFORE the count: no ACCESS SHARE -> ACCESS EXCLUSIVE upgrade later.
  LOCK TABLE transactions IN ACCESS EXCLUSIVE MODE;
  SELECT count(*) INTO null_rows FROM transactions WHERE period_month IS NULL;
  IF null_rows > 0 THEN
    RAISE EXCEPTION 'transactions.period_month NOT NULL refused: % row(s) still have period_month IS NULL', null_rows;
  END IF;

  ALTER TABLE transactions ALTER COLUMN period_month SET NOT NULL;
  RAISE NOTICE 'transactions.period_month is now NOT NULL (0 NULL rows checked)';
END
$$;
