-- =============================================================================
-- Idempotency backstop for EXPENSE, ADMIN_TRANSFER and COMPANY_DEPOSIT creates
-- (redesign plan Task 1.1)
-- =============================================================================
--
-- WIRING
--   Copied by .github/workflows/deploy.yml and applied by scripts/devops/deploy-stack-on-vps.sh
--   before the container swap, so the API that writes the keys never runs without the indexes.
--   Without them only the read before the write guards a key: a sequential retry is still
--   replayed, but two concurrent requests with one key can both write. With them the loser gets
--   23505 and the service answers from the winner's row.
--
-- APPLY
--   psql -v ON_ERROR_STOP=1 --single-transaction < <this file>
--
-- ORDER
--   No dependency on any other manual file: `transactions.idempotency_key` and the three type
--   labels are long in production. Apply before or with the API that writes the keys.
--   ADMIN_INCOME needs nothing here: `uq_transactions_admin_income_idempotency_key` is already
--   in production (2026-07-14_usdt_income_idempotency_index.sql).
--
-- EXISTING ROWS
--   Each index is partial on `idempotency_key IS NOT NULL` and on its own `type`. Rows written
--   before this task hold NULL keys for these three types, so they stay outside the indexes and
--   the build cannot fail on them. The three predicates are disjoint from each other and from
--   every other index on the column.
--
-- LOCKS
--   A plain CREATE UNIQUE INDEX takes a SHARE lock on `transactions`: reads continue, writes
--   wait for the build (one scan of the table, three times). CONCURRENTLY is not used because
--   the deploy applies each manual file with --single-transaction.
--   While the SHARE lock waits for an open writer, every new writer queues behind it (backlog
--   535). So the wait is 2s, not one long wait: a timed-out attempt leaves the lock queue, the
--   queued writers go on, and the block tries again a second later, ten times in all. After the
--   tenth the deploy fails loudly with "canceling statement due to lock timeout"; re-run it.
--
-- IDEMPOTENT
--   The block returns before the lock when all three indexes exist, so the replay on every later
--   deploy takes no lock on `transactions` (`CREATE INDEX IF NOT EXISTS` alone would: Postgres
--   locks the table before it looks at the index name).
--   The check compares names only. An index with one of these names and another definition counts
--   as present. One that exists but is not valid gives a WARNING; nothing is dropped or rebuilt.
--
-- VERIFY
--   SELECT indexname, indexdef FROM pg_indexes
--    WHERE tablename = 'transactions'
--      AND indexname IN (
--        'uq_transactions_expense_idempotency_key',
--        'uq_transactions_admin_transfer_idempotency_key',
--        'uq_transactions_company_deposit_idempotency_key'
--      );   -- 3 rows
--
-- ROLLBACK
--   DROP INDEX IF EXISTS uq_transactions_expense_idempotency_key;
--   DROP INDEX IF EXISTS uq_transactions_admin_transfer_idempotency_key;
--   DROP INDEX IF EXISTS uq_transactions_company_deposit_idempotency_key;
--   Do NOT drop `idempotency_key`: dividend, admin income, senior and drop income share it.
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
     AND indexrelid IN (
       to_regclass(current_schema() || '.uq_transactions_expense_idempotency_key'),
       to_regclass(current_schema() || '.uq_transactions_admin_transfer_idempotency_key'),
       to_regclass(current_schema() || '.uq_transactions_company_deposit_idempotency_key')
     );
  IF v_invalid IS NOT NULL THEN
    RAISE WARNING 'index exists but is not valid, rebuild it by hand: %', v_invalid;
  END IF;

  IF to_regclass(current_schema() || '.uq_transactions_expense_idempotency_key') IS NOT NULL
     AND to_regclass(current_schema() || '.uq_transactions_admin_transfer_idempotency_key') IS NOT NULL
     AND to_regclass(current_schema() || '.uq_transactions_company_deposit_idempotency_key') IS NOT NULL THEN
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
      RAISE NOTICE 'finance create idempotency indexes: lock attempt % timed out, trying again', v_attempt;
    END;
    PERFORM pg_sleep(1);
  END LOOP;

  CREATE UNIQUE INDEX IF NOT EXISTS uq_transactions_expense_idempotency_key
    ON transactions (idempotency_key)
    WHERE type = 'EXPENSE' AND idempotency_key IS NOT NULL;

  CREATE UNIQUE INDEX IF NOT EXISTS uq_transactions_admin_transfer_idempotency_key
    ON transactions (idempotency_key)
    WHERE type = 'ADMIN_TRANSFER' AND idempotency_key IS NOT NULL;

  CREATE UNIQUE INDEX IF NOT EXISTS uq_transactions_company_deposit_idempotency_key
    ON transactions (idempotency_key)
    WHERE type = 'COMPANY_DEPOSIT' AND idempotency_key IS NOT NULL;
END
$$;
