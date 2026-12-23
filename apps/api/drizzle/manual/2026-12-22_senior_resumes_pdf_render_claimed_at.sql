-- =============================================================================
-- senior_resumes: pdf_render_claimed_at (backlog 459 a, c)
-- =============================================================================
--
-- APPLY:
--   psql -v ON_ERROR_STOP=1 --single-transaction < <this file>
--
-- ORDER
--   Before the container swap: the new API names `pdf_render_claimed_at` in every `senior_resumes`
--   select, so an API without the column fails on every resume read. The old API ignores it
--   (nullable, no default). No ordering constraint against other manual files.
--
-- WHAT
--   One nullable `pdf_render_claimed_at timestamptz` column: when a worker claimed the PDF render,
--   which may be earlier than its start (it waits for a free slot). No backfill: a render claimed
--   by the old API has no claim time and is re-queued by the next read, as before this change. No
--   default, so no table rewrite. Expand-only. No view selects `senior_resumes.*`.
--
-- IDEMPOTENT
--   The statement sits behind a catalog check, so the replay on every later deploy is a no-op that
--   takes no lock on `senior_resumes`. `IF NOT EXISTS` alone is not enough: it takes the ACCESS
--   EXCLUSIVE lock first and looks second, which can deadlock with a live request.
--
-- ROLLBACK
--   ALTER TABLE senior_resumes DROP COLUMN IF EXISTS pdf_render_claimed_at;
--   (only after the API is rolled back below this change)
-- =============================================================================

-- A busy `senior_resumes` must fail this deploy step loud, never queue every API query behind the
-- DDL lock (the deploy applies the file with --single-transaction).
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute
                  WHERE attrelid = 'senior_resumes'::regclass
                    AND attname = 'pdf_render_claimed_at'
                    AND NOT attisdropped) THEN
    ALTER TABLE "senior_resumes" ADD COLUMN IF NOT EXISTS "pdf_render_claimed_at" timestamp with time zone;
  END IF;
END $$;
