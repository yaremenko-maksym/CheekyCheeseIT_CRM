-- =============================================================================
-- senior_resumes: verified_text_latin + verified_text_latin_at (backlog 489)
-- =============================================================================
--
-- APPLY:
--   psql -v ON_ERROR_STOP=1 --single-transaction < <this file>
--
-- ORDER
--   Before the container swap: the new API names both columns in every `senior_resumes` select, so
--   an API without them fails on every resume read. The old API ignores them (nullable, no
--   default). No ordering constraint against other manual files.
--
-- WHAT
--   `verified_text_latin boolean`: whether the verified text a tailored run sends is Latin-script.
--   `verified_text_latin_at timestamptz`: the `verified_at` that answer belongs to; an answer with
--   another time is stale and unused.
--   No backfill: the rule (Unicode script of every letter) has no Postgres equivalent. A row
--   verified before this change stays NULL until the first tailored-resume read, which computes
--   and stores the answer. No default, so no table rewrite. Expand-only. No view selects
--   `senior_resumes.*`.
--
-- IDEMPOTENT
--   The statement sits behind a catalog check, so the replay on every later deploy is a no-op that
--   takes no lock on `senior_resumes`. `IF NOT EXISTS` alone is not enough: it takes the ACCESS
--   EXCLUSIVE lock first and looks second, which can deadlock with a live request.
--
-- LOCK
--   Ten attempts of 2 s, one second apart, no lock held between them. After the tenth the file
--   fails and the deploy stops.
--
-- ROLLBACK
--   ALTER TABLE senior_resumes DROP COLUMN IF EXISTS verified_text_latin,
--     DROP COLUMN IF EXISTS verified_text_latin_at;
--   (only after the API is rolled back below this change)
-- =============================================================================

DO $$
DECLARE
  v_attempt integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);

  LOOP
    v_attempt := v_attempt + 1;
    BEGIN
      IF (SELECT count(*) FROM pg_attribute
           WHERE attrelid = 'senior_resumes'::regclass
             AND attname IN ('verified_text_latin', 'verified_text_latin_at')
             AND NOT attisdropped) < 2 THEN
        ALTER TABLE senior_resumes
          ADD COLUMN IF NOT EXISTS verified_text_latin boolean,
          ADD COLUMN IF NOT EXISTS verified_text_latin_at timestamp with time zone;
      END IF;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      IF v_attempt >= 10 THEN
        RAISE;
      END IF;
      RAISE NOTICE 'verified_text_latin: lock attempt % timed out, trying again', v_attempt;
    END;
    PERFORM pg_sleep(1);
  END LOOP;
END $$;
