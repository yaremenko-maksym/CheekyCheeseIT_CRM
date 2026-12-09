-- =============================================================================
-- users.admin_until (manager-role plan PR 9, design §6.2)
-- =============================================================================
--
-- APPLY:
--   psql -v ON_ERROR_STOP=1 --single-transaction < <this file>
--
-- ORDER
--   After 2026-12-07_cash_manager_snapshot_backfill.sql (PR 7a). Before the container swap: the
--   API of PR 9 names `admin_until` in every `users` select, so an API without the column fails
--   on every user read. The old API ignores it (nullable, no default).
--
-- WHAT
--   One nullable `date` column: the last day a former admin partner was an ADMIN. No backfill:
--   every existing row keeps NULL. PR 10's migration script sets it for the former partner.
--   No view selects `users.*`, so no view is re-created.
--
-- IDEMPOTENT
--   `ADD COLUMN IF NOT EXISTS`. The replay on every later deploy is a no-op.
--
-- ROLLBACK
--   ALTER TABLE users DROP COLUMN IF EXISTS admin_until;
--   (only after the API is rolled back below PR 9, and before PR 10 has set any value)
-- =============================================================================

-- A busy `transactions` / `users` must fail this deploy step loud, never queue every API
-- query behind the DDL lock (the deploy applies the file with --single-transaction).
SET LOCAL lock_timeout = '10s';

ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_until date;
