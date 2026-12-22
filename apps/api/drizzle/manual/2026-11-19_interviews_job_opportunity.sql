-- =============================================================================
-- `interviews` learns which vacancy-queue opportunity it came from (task-sources-07c)
--   — prod forward DDL
-- =============================================================================
--
-- WHAT THIS FILE DOES
-- -------------------
--   1. adds `interviews.job_opportunity_id uuid` (NULLABLE, no default);
--   2. adds `interviews_job_opportunity_id_job_opportunities_id_fk` -> `job_opportunities(id)`
--      ON DELETE SET NULL. The name is the one DRIZZLE generates, not this directory's usual
--      `fk_<table>_<thing>`: every other manual file here ALTERs a STAGED relation, which
--      `db:push` never builds, while `interviews` IS built by `db:push` from
--      `schema/interviews.ts`. Using Drizzle's own name makes the two paths converge — this
--      file is a no-op on a database `db:push` already touched, and `db:push` is a no-op on
--      a database this file built. A different name would leave both, enforcing the same
--      rule twice and inviting a later `db:push` to drop the one it does not recognise.
--   3. adds the partial unique index `uq_interviews_job_opportunity_senior`
--      ON (job_opportunity_id, senior_id) WHERE job_opportunity_id IS NOT NULL.
--   After it, an HR submission out of the vacancy queue can become EXACTLY ONE interview card on
--   the submitted senior's board, and that one card can be found again later.
--
-- WHY A COLUMN IS NEEDED AT ALL (owner decision 2026-11-19, Q1 = YES)
-- -------------------------------------------------------------------
--   `interviews` had no job-sourcing column of any kind, so nothing could name the submission a
--   card came from. Two defects follow, and neither is cosmetic:
--     * HR cancels a submission and the senior's card keeps saying "you are submitted to X"
--       forever, because no query can find the card to correct it;
--     * the REPLACE branch of `JobQueueActionsService.submit` DELETEs a RELEASED assignment row and
--       INSERTs a fresh one with a NEW id, so `uq_job_queue_assignments_opportunity_senior` does
--       NOT make submission once-per-pair across time — a release-then-replace would hand the
--       senior a second, duplicate card for the same vacancy.
--   Design and the rejected no-DDL alternatives:
--   `~/.claude/handoffs/sources-connect-2026-11-19/task-07c-DESIGN.md`.
--
-- WHY KEYED ON THE OPPORTUNITY, NOT ON THE ASSIGNMENT
-- ---------------------------------------------------
--   An assignment-id key does not work: the REPLACE branch deletes the assignment row, so
--   ON DELETE SET NULL would null the link and the following INSERT carries a new id — a second
--   card appears anyway and the defect survives. The (opportunity, senior) pair is the thing that
--   is actually stable, and it is the same pair `uq_job_queue_assignments_opportunity_senior`
--   already guards. Verified stable: no production code path deletes a `job_opportunities` row
--   (`grep -rn "DELETE FROM job_opportunities" apps/api/src` outside specs returns only the test
--   fixture `apps/api/src/test/record-store-fixtures.ts`).
--
-- ON DELETE SET NULL, NOT CASCADE
-- -------------------------------
--   Production never deletes an opportunity today. If it ever does, a card the senior has already
--   moved forward and written notes on must NOT vanish with it: the card survives, it merely stops
--   knowing which vacancy it came from. The same choice `created_project_id` makes on this table.
--
-- WHY THE INDEX IS PARTIAL
-- ------------------------
--   Every interview created by hand on the board — the overwhelming majority — has
--   `job_opportunity_id IS NULL`, and in Postgres NULLs do not collide in a unique index anyway;
--   the `WHERE job_opportunity_id IS NOT NULL` predicate keeps the index to queue-born cards only
--   and makes "one card per (opportunity, senior)" a DATABASE fact rather than a service
--   convention. Exactly the shape `uq_interviews_created_project_id` already uses on this table.
--
-- DATA: NONE MOVES, NONE CHANGES. The column is nullable with no default, so every existing
-- `interviews` row keeps `job_opportunity_id = NULL` and is excluded from the partial index. No
-- backfill is possible or wanted: no card in production came from the queue (the queue tables were
-- measured empty, plan r5 §4), and inventing a link for an existing hand-made card would be a lie.
--
-- No grant: `interviews` is class A in `privileges/privilege-classes.ts` (table-level grants cover
-- a new column), and this is an ALTER of an existing relation, so it was never and is not in
-- STAGED_RELATIONS.
--
-- The Drizzle declaration is `interviews.jobOpportunityId` (`schema/interviews.ts`);
-- `interviews-job-opportunity-forward-ddl.integration.spec.ts` applies this file TWICE into a
-- scratch SCHEMA over stub tables carrying the real nullability and the real `stage` default, then
-- asserts the column, the FK and the partial index against the shapes written out below, and proves
-- the per-(opportunity, senior) uniqueness together with the NULL exemption. It does NOT run
-- `db:push`; the expected shapes are pinned here by hand, and the two were reconciled by hand on
-- 2026-11-19 against a `db:push` of this branch into a scratch database.
--
-- APPLY WITH (one transaction, stop on first error):
--   psql -v ON_ERROR_STOP=1 --single-transaction \
--     -f apps/api/drizzle/manual/2026-11-19_interviews_job_opportunity.sql
--   The closing check is all-or-nothing only if a failure rolls back everything above it.
--
-- ORDER: APPLY 2026-11-19_interview_stage_submitted.sql FIRST. That file is independent of this
-- one at the schema level, but the application code needs both, and the enum file is the
-- irreversible half — if it fails, this reversible half should not have run either.
--
-- RE-RUNNABLE: each statement runs only when its column, FK or index is missing, so a replay takes
-- no lock on `interviews` (backlog 535; that check compares names only). The closing block refuses to finish unless the result is
-- exactly the intended state.
--
-- LOCKS: TAKEN NON-CONCURRENTLY, DELIBERATELY (security review round 1, SR-L-6)
-- -----------------------------------------------------------------------------
--   `CREATE UNIQUE INDEX` (not `CONCURRENTLY`) and `ADD CONSTRAINT … FOREIGN KEY` take an
--   ACCESS EXCLUSIVE / SHARE ROW EXCLUSIVE lock on a live `interviews` table, so concurrent
--   reads and writes of that table block for the duration. Accepted, for two reasons:
--     * `CREATE INDEX CONCURRENTLY` CANNOT run inside a transaction block, and this file is
--       applied with `--single-transaction` (above) precisely so that a failing closing check
--       rolls back everything. Concurrency here would mean giving up all-or-nothing, and a
--       half-applied schema is the worse failure — `CONCURRENTLY` can also leave an INVALID
--       index behind on failure, which needs a manual DROP before the next attempt.
--     * the blocking window is bounded twice: one wait for the lock is 2s and is tried ten times
--       (queued requests go on in between, then the apply fails loudly), and
--       `interviews` is a small table (hundreds of rows, one row per interview process).
--   Deploy already applies this during the stack swap, so the API is being replaced anyway.
--   Revisit if `interviews` ever reaches a size where the index build is not acceptable.
--
-- ROLLBACK (by hand, one transaction; valid only while no code reads the column):
--   DROP INDEX IF EXISTS "uq_interviews_job_opportunity_senior";
--   ALTER TABLE "interviews" DROP CONSTRAINT IF EXISTS "interviews_job_opportunity_id_job_opportunities_id_fk";
--   ALTER TABLE "interviews" DROP COLUMN IF EXISTS "job_opportunity_id";
-- =============================================================================

DO $$
DECLARE
  v_attempt integer := 0;
  v_invalid text;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);

  LOOP
    v_attempt := v_attempt + 1;
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_attribute
                      WHERE attrelid = 'interviews'::regclass AND attname = 'job_opportunity_id' AND NOT attisdropped) THEN
        ALTER TABLE "interviews" ADD COLUMN IF NOT EXISTS "job_opportunity_id" uuid;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint
                      WHERE conrelid = 'interviews'::regclass
                        AND conname = 'interviews_job_opportunity_id_job_opportunities_id_fk') THEN
        ALTER TABLE "interviews" ADD CONSTRAINT "interviews_job_opportunity_id_job_opportunities_id_fk"
          FOREIGN KEY ("job_opportunity_id") REFERENCES "job_opportunities"("id")
          ON DELETE set null ON UPDATE no action;
      END IF;
      IF to_regclass(current_schema() || '.uq_interviews_job_opportunity_senior') IS NULL THEN
        CREATE UNIQUE INDEX IF NOT EXISTS "uq_interviews_job_opportunity_senior"
          ON "interviews" ("job_opportunity_id", "senior_id")
          WHERE "job_opportunity_id" IS NOT NULL;
      END IF;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      IF v_attempt >= 10 THEN
        RAISE;
      END IF;
      RAISE NOTICE 'interviews job opportunity: lock attempt % timed out, trying again', v_attempt;
    END;
    PERFORM pg_sleep(1);
  END LOOP;

  SELECT string_agg(indexrelid::regclass::text, ', ') INTO v_invalid
    FROM pg_index
   WHERE NOT indisvalid
     AND indexrelid IN (to_regclass(current_schema() || '.uq_interviews_job_opportunity_senior'));
  IF v_invalid IS NOT NULL THEN
    RAISE WARNING 'index exists but is not valid, rebuild it by hand: %', v_invalid;
  END IF;
END
$$;

-- The closing check: the intended state, exactly, or the apply fails (and, applied in one
-- transaction, rolls back everything above it). Expected definitions are the normalised forms
-- Postgres stores, as a `db:push` of the Drizzle schema produces them.
DO $$
DECLARE
  problems text[] := ARRAY[]::text[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = current_schema()
                    AND table_name = 'interviews'
                    AND column_name = 'job_opportunity_id'
                    AND data_type = 'uuid' AND is_nullable = 'YES' AND column_default IS NULL) THEN
    problems := problems || 'column job_opportunity_id is missing or not nullable uuid without a default'::text;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'interviews'::regclass
                    AND conname = 'interviews_job_opportunity_id_job_opportunities_id_fk'
                    AND contype = 'f' AND convalidated
                    AND pg_get_constraintdef(oid)
                        = 'FOREIGN KEY (job_opportunity_id) REFERENCES job_opportunities(id) ON DELETE SET NULL') THEN
    problems := problems || 'FK interviews_job_opportunity_id_job_opportunities_id_fk is missing, not validated or not exactly the intended definition'::text;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes
                  WHERE schemaname = current_schema()
                    AND tablename = 'interviews'
                    AND indexname = 'uq_interviews_job_opportunity_senior'
                    AND indexdef LIKE 'CREATE UNIQUE INDEX%(job_opportunity_id, senior_id)%WHERE (job_opportunity_id IS NOT NULL)') THEN
    problems := problems || 'the partial UNIQUE index uq_interviews_job_opportunity_senior is missing or not exactly (job_opportunity_id, senior_id) WHERE job_opportunity_id IS NOT NULL'::text;
  END IF;

  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION 'interviews job-opportunity DDL is not in the intended state: %', array_to_string(problems, '; ');
  END IF;
END $$;

-- =============================================================================
-- VERIFY (after applying):
--   \d interviews                        -- job_opportunity_id uuid, nullable
--   SELECT indexdef FROM pg_indexes WHERE indexname = 'uq_interviews_job_opportunity_senior';
-- =============================================================================
