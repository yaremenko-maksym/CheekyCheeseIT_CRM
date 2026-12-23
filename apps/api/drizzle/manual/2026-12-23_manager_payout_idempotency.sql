-- =============================================================================
-- Idempotency backstop for MANAGER_PAYOUT creates (backlog 529)
-- =============================================================================
--
-- WIRING
--   Copied by .github/workflows/deploy.yml and applied by scripts/devops/deploy-stack-on-vps.sh
--   before the container swap, so the API that writes the key never runs without the index.
--   Without it only the read before the write guards a key: a sequential retry is still
--   replayed, but two concurrent requests with one key can both write. With it the loser gets
--   23505 and the service answers from the winner's row.
--
-- APPLY
--   psql -v ON_ERROR_STOP=1 --single-transaction < <this file>
--
-- ORDER
--   After 2026-12-07_transaction_type_manager_payout.sql, which adds the `MANAGER_PAYOUT` label
--   the predicate names (a label added in the same transaction cannot be used there).
--   The `transactions.idempotency_key` column has been in production for a long time (the
--   earlier idempotency indexes use it), so this file adds no column, only the index. Apply it
--   before the API that writes the key.
--
-- EXISTING ROWS
--   The index is partial on `idempotency_key IS NOT NULL` and on `type = 'MANAGER_PAYOUT'`.
--   Payouts written before this change hold NULL keys, so they stay outside the index and the
--   build cannot fail on them. The predicate is disjoint from every other index on the column.
--
-- LOCKS
--   A plain CREATE UNIQUE INDEX takes a SHARE lock on `transactions`: reads continue, writes
--   wait for the build (one scan of the table). CONCURRENTLY is not used because the deploy
--   applies each manual file with --single-transaction.
--   While the SHARE lock waits for an open writer, every new writer queues behind it (backlog
--   535). So the wait is 2s, not one long wait: a timed-out attempt leaves the lock queue, the
--   queued writers go on, and the block tries again a second later, ten times in all. After the
--   tenth the deploy fails loudly with "canceling statement due to lock timeout"; re-run it.
--
-- IDEMPOTENT
--   The block returns before the lock when the index exists, so the replay on every later
--   deploy takes no lock on `transactions` (`CREATE INDEX IF NOT EXISTS` alone would: Postgres
--   locks the table before it looks at the index name).
--   The check compares the name only. An index with this name and another definition counts as
--   present. One that exists but is not valid gives a WARNING; nothing is dropped or rebuilt.
--
-- VERIFY
--   SELECT indexname, indexdef FROM pg_indexes
--    WHERE tablename = 'transactions'
--      AND indexname = 'uq_transactions_manager_payout_idempotency_key';   -- 1 row
--
-- ROLLBACK
--   DROP INDEX IF EXISTS uq_transactions_manager_payout_idempotency_key;
--   Do NOT drop `idempotency_key`: the other keyed creates share it.
-- =============================================================================

SET LOCAL lock_timeout = '2s';

DO $$
DECLARE
  v_attempt integer := 0;
  v_invalid text;
BEGIN
  SELECT string_agg(indexrelid::regclass::text, ', ') INTO v_invalid
    FROM pg_index
   WHERE NOT indisvalid
     AND indexrelid = to_regclass(current_schema() || '.uq_transactions_manager_payout_idempotency_key');
  IF v_invalid IS NOT NULL THEN
    RAISE WARNING 'index exists but is not valid, rebuild it by hand: %', v_invalid;
  END IF;

  IF to_regclass(current_schema() || '.uq_transactions_manager_payout_idempotency_key') IS NOT NULL THEN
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
      RAISE NOTICE 'manager payout idempotency index: lock attempt % timed out, trying again', v_attempt;
    END;
    PERFORM pg_sleep(1);
  END LOOP;

  CREATE UNIQUE INDEX IF NOT EXISTS uq_transactions_manager_payout_idempotency_key
    ON transactions (idempotency_key)
    WHERE type = 'MANAGER_PAYOUT' AND idempotency_key IS NOT NULL;
END
$$;
