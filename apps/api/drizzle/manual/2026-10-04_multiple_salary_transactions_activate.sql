-- =============================================================================
-- Multipart salary — activate phase (run AFTER the new API image is started)
-- =============================================================================
--
-- The old API's salary cron requires uq_transactions_salary_receiver_month as
-- an ON CONFLICT arbiter. The new API no longer does: cron idempotency is owned
-- by salary_month_initializations and manual salary parts may share a month.
-- Therefore this breaking index change is deliberately separated from the
-- backward-compatible prepare phase and is applied only after the image swap.
--
-- Safe to re-run: the replacement lookup index is created only when missing and
-- the old unique index is dropped only when present.
--
-- LOCKS (backlog 535)
--   The deploy replays this file every time, and Postgres locks the table before it looks at an
--   existing column or index name. So each statement runs only when it has work to do: a replay
--   takes no lock that writers wait for. The check compares names only, not definitions. When a lock
--   is needed, one wait is 2s and is tried ten times, so queued writers go on in between. Then the
--   file fails.
-- =============================================================================

-- Keep an efficient receiver/month lookup before releasing uniqueness, so there
-- is never a deployment state with no supporting index for salary-month reads.
DO $$
DECLARE
  v_attempt integer := 0;
  v_invalid text;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);

  LOOP
    v_attempt := v_attempt + 1;
    BEGIN
      IF to_regclass(current_schema() || '.idx_transactions_salary_receiver_month') IS NULL THEN
        CREATE INDEX IF NOT EXISTS idx_transactions_salary_receiver_month
          ON transactions (receiver_id, salary_month)
          WHERE type = 'SALARY' AND salary_month IS NOT NULL;
      END IF;
      IF to_regclass(current_schema() || '.uq_transactions_salary_receiver_month') IS NOT NULL THEN
        DROP INDEX IF EXISTS uq_transactions_salary_receiver_month;
      END IF;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      IF v_attempt >= 10 THEN
        RAISE;
      END IF;
      RAISE NOTICE 'multipart salary activate: lock attempt % timed out, trying again', v_attempt;
    END;
    PERFORM pg_sleep(1);
  END LOOP;

  SELECT string_agg(indexrelid::regclass::text, ', ') INTO v_invalid
    FROM pg_index
   WHERE NOT indisvalid
     AND indexrelid IN (to_regclass(current_schema() || '.idx_transactions_salary_receiver_month'));
  IF v_invalid IS NOT NULL THEN
    RAISE WARNING 'index exists but is not valid, rebuild it by hand: %', v_invalid;
  END IF;
END
$$;

-- VERIFY (read-only):
--   SELECT indexname, indexdef FROM pg_indexes
--    WHERE tablename = 'transactions'
--      AND indexname IN (
--        'idx_transactions_salary_receiver_month',
--        'uq_transactions_salary_receiver_month'
--      );
-- Expected: idx_transactions_salary_receiver_month exists; uq_* does not.
-- =============================================================================
