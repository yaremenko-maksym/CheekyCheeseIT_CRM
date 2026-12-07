-- =============================================================================
-- Idempotency backstop for EXPENSE, ADMIN_TRANSFER and COMPANY_DEPOSIT creates
-- (redesign plan Task 1.1)
-- =============================================================================
--
-- WIRING
--   Production runs only what .github/workflows/deploy.yml copies and applies. This file needs
--   its copy step and its apply step there (DevOps zone; scripts/devops/check-prod-ddl-wiring.py
--   fails the PR until both exist).
--   The API works without these indexes: every create reads for an existing row with the same
--   key first, so a sequential retry is still replayed. Only two truly concurrent requests with
--   one key need the index (the loser gets 23505 and the service returns the winner's row).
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
--   the deploy applies each manual file with --single-transaction. `lock_timeout` (10s,
--   transaction-local) makes a blocked deploy fail loudly instead of queueing writers; re-run.
--
-- IDEMPOTENT
--   `IF NOT EXISTS`: the replay on every later deploy builds nothing. It still takes the SHARE
--   lock for a moment, because Postgres locks the table before it checks the index name: behind
--   a writer that holds its transaction open longer than `lock_timeout` the replay fails with
--   "canceling statement due to lock timeout" (seen on a scratch database). Re-run the deploy.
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

SET LOCAL lock_timeout = '10s';

CREATE UNIQUE INDEX IF NOT EXISTS uq_transactions_expense_idempotency_key
  ON public.transactions (idempotency_key)
  WHERE type = 'EXPENSE' AND idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_transactions_admin_transfer_idempotency_key
  ON public.transactions (idempotency_key)
  WHERE type = 'ADMIN_TRANSFER' AND idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_transactions_company_deposit_idempotency_key
  ON public.transactions (idempotency_key)
  WHERE type = 'COMPANY_DEPOSIT' AND idempotency_key IS NOT NULL;
