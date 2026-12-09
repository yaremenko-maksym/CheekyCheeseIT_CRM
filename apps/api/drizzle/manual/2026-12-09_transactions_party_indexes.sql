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
--   `CREATE INDEX IF NOT EXISTS`. The replay on every later deploy is a no-op.
--
-- ROLLBACK
--   DROP INDEX IF EXISTS idx_transactions_sender_id;
--   DROP INDEX IF EXISTS idx_transactions_receiver_id;
-- =============================================================================

-- A busy `transactions` / `users` must fail this deploy step loud, never queue every API
-- query behind the DDL lock (the deploy applies the file with --single-transaction).
SET LOCAL lock_timeout = '10s';

CREATE INDEX IF NOT EXISTS idx_transactions_sender_id ON transactions (sender_id);
CREATE INDEX IF NOT EXISTS idx_transactions_receiver_id ON transactions (receiver_id);
