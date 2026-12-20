-- =============================================================================
-- interviews: resubmitted_at (backlog 468, second half)
-- =============================================================================
--
-- APPLY:
--   psql -v ON_ERROR_STOP=1 --single-transaction < <this file>
--
-- ORDER
--   Before the container swap: the new API names `resubmitted_at` in every `interviews` select, so
--   an API without the column fails on every board read. The old API ignores it (nullable, no
--   default). No ordering constraint against other manual files.
--
-- WHAT
--   One nullable `resubmitted_at timestamptz` column (owner decision 2026-12-15): when HR last
--   submitted an opportunity whose card its senior had archived, so the card stayed archived. No
--   backfill: earlier re-submits left no trace on the card. No default, so no table rewrite.
--   Expand-only. No view selects `interviews.*`, so no view is re-created.
--
-- IDEMPOTENT
--   The statement sits behind a catalog check, so the replay on every later deploy is a no-op that
--   takes no lock on `interviews`. `IF NOT EXISTS` alone is not enough: it takes the ACCESS
--   EXCLUSIVE lock first and looks second, which can deadlock with a live request.
--
-- ROLLBACK
--   ALTER TABLE interviews DROP COLUMN IF EXISTS resubmitted_at;
--   (only after the API is rolled back below this change)
-- =============================================================================

-- A busy `interviews` must fail this deploy step loud, never queue every API query behind the
-- DDL lock (the deploy applies the file with --single-transaction).
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute
                  WHERE attrelid = 'interviews'::regclass
                    AND attname = 'resubmitted_at'
                    AND NOT attisdropped) THEN
    ALTER TABLE "interviews" ADD COLUMN IF NOT EXISTS "resubmitted_at" timestamp with time zone;
  END IF;
END $$;
