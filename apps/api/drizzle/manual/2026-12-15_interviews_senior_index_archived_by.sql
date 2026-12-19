-- =============================================================================
-- interviews: senior index + archived_by (backlog 476 + 468)
-- =============================================================================
--
-- APPLY:
--   psql -v ON_ERROR_STOP=1 --single-transaction < <this file>
--
-- ORDER
--   Before the container swap: the new API names `archived_by` in every `interviews` select, so an
--   API without the column fails on every board read. The old API ignores it (nullable, no
--   default). No ordering constraint against other manual files.
--
-- WHAT
--   1. `idx_interviews_senior_id` on `interviews(senior_id)` (backlog 476): every board read and
--      the board lock (`lockSeniorBoard`) filter on the senior. Plain CREATE INDEX, not
--      CONCURRENTLY: the deploy runs this file in one transaction, where CONCURRENTLY is refused,
--      and the table is small (single-digit hundreds of rows at most), so the write lock is held
--      for milliseconds.
--   2. One nullable `archived_by uuid` column, FK to `users(id)` ON DELETE SET NULL (backlog 468,
--      owner decision 2026-12-15): who moved the card into ARCHIVED. No backfill: every existing
--      row keeps NULL, which the API treats exactly as before (an HR re-submit restores the card).
--   Expand-only. No view selects `interviews.*`, so no view is re-created.
--
-- IDEMPOTENT
--   Every statement sits behind a catalog check, so the replay on every later deploy is a no-op
--   that takes no lock on `interviews`. `IF NOT EXISTS` alone is not enough: it takes the SHARE or
--   ACCESS EXCLUSIVE lock first and looks second, which can deadlock with a live request. The index
--   and FK names equal the Drizzle schema's, so a `db:push` database does not get two.
--
-- ROLLBACK
--   DROP INDEX IF EXISTS idx_interviews_senior_id;
--   ALTER TABLE interviews DROP COLUMN IF EXISTS archived_by;   (drops its FK with it)
--   (the column only after the API is rolled back below this change)
-- =============================================================================

-- A busy `interviews` must fail this deploy step loud, never queue every API query behind the
-- DDL lock (the deploy applies the file with --single-transaction).
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('idx_interviews_senior_id') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_interviews_senior_id ON interviews (senior_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute
                  WHERE attrelid = 'interviews'::regclass
                    AND attname = 'archived_by'
                    AND NOT attisdropped) THEN
    ALTER TABLE "interviews" ADD COLUMN IF NOT EXISTS "archived_by" uuid;
  END IF;
END $$;

-- The constraint under Drizzle's own name, so a `db:push` database and this one match.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'interviews'::regclass
                    AND conname = 'interviews_archived_by_users_id_fk') THEN
    ALTER TABLE "interviews" ADD CONSTRAINT "interviews_archived_by_users_id_fk"
      FOREIGN KEY ("archived_by") REFERENCES "users"("id")
      ON DELETE set null ON UPDATE no action;
  END IF;
END $$;
