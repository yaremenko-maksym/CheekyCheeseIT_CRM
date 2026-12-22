-- =============================================================================
-- Indexes on transactions.sender_id and transactions.receiver_id
-- (manager-role plan PR 9, carry-over from PR #1605 review CR-L-2)
-- =============================================================================
--
-- APPLY:
--   psql -v ON_ERROR_STOP=1 --single-transaction < <this file>
--
-- ORDER
--   Any time; no API depends on it for correctness, only for speed. HOLDING, `in hand` and the
--   legacy figure read one user's rows by `sender_id = $1 OR receiver_id = $1`.
--
-- WHAT
--   Two plain b-tree indexes. Names equal the Drizzle schema (`drizzle-kit push` builds the same
--   ones on a dev / CI database). Not CONCURRENTLY: the deploy applies every file inside one
--   transaction, where CONCURRENTLY is refused; `transactions` is small enough for the brief
--   write lock of a plain CREATE INDEX.
--
-- IDEMPOTENT
--   The replay on every later deploy is a no-op: the block returns before it takes a lock.
--   The check compares names only. An index with one of these names and another definition counts
--   as present. One that exists but is not valid gives a WARNING; nothing is dropped or rebuilt.
--
-- ROLLBACK
--   DROP INDEX IF EXISTS idx_transactions_sender_id;
--   DROP INDEX IF EXISTS idx_transactions_receiver_id;
-- =============================================================================

-- A waiting lock queues every new writer behind it, so the wait is 2s and is tried ten times
-- (backlog 535; see LOCKS in 2026-12-07_finance_create_idempotency.sql). Then it fails loud.
SET LOCAL lock_timeout = '2s';

DO $$
DECLARE
  v_attempt integer := 0;
  v_invalid text;
BEGIN
  SELECT string_agg(indexrelid::regclass::text, ', ') INTO v_invalid
    FROM pg_index
   WHERE NOT indisvalid
     AND indexrelid IN (
       to_regclass(current_schema() || '.idx_transactions_sender_id'),
       to_regclass(current_schema() || '.idx_transactions_receiver_id')
     );
  IF v_invalid IS NOT NULL THEN
    RAISE WARNING 'index exists but is not valid, rebuild it by hand: %', v_invalid;
  END IF;

  IF to_regclass(current_schema() || '.idx_transactions_sender_id') IS NOT NULL
     AND to_regclass(current_schema() || '.idx_transactions_receiver_id') IS NOT NULL THEN
    RETURN;
  END IF;

  LOOP
    v_attempt := v_attempt + 1;
    BEGIN
      LOCK TABLE transactions IN SHARE MODE;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      IF v_attempt >= 10 THEN
        RAISE;
      END IF;
      RAISE NOTICE 'transactions party indexes: lock attempt % timed out, trying again', v_attempt;
    END;
    PERFORM pg_sleep(1);
  END LOOP;

  CREATE INDEX IF NOT EXISTS idx_transactions_sender_id ON transactions (sender_id);
  CREATE INDEX IF NOT EXISTS idx_transactions_receiver_id ON transactions (receiver_id);
END
$$;
