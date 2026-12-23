-- =============================================================================
-- Membership indexes: team_members / project_members (backlog 16 index half, 369b)
-- =============================================================================
--
-- APPLY:
--   psql -v ON_ERROR_STOP=1 --single-transaction < <this file>
--
-- ORDER
--   Any time after the tables exist (they predate every manual file). Independent of the API
--   image: the API reads and writes the same columns with or without these indexes, so the file
--   may run before or after the container swap.
--
-- WHAT
--   1. `team_members_team_user_active_uidx`: a partial UNIQUE index on (team_id, user_id) WHERE
--      left_at IS NULL. It closes the rejoin race of backlog 16 (two concurrent inserts of the same
--      active pair) and serves every `team_id = $1 AND left_at IS NULL` member list and the
--      `team_id + user_id` membership check.
--      PROD MAY ALREADY HOLD A DUPLICATE ACTIVE PAIR, and a failed CREATE UNIQUE INDEX would fail
--      the whole deploy. So the index is created only when no duplicate exists; otherwise the file
--      RAISEs a WARNING with the count and the deploy continues without it. Audit (read-only):
--        SELECT team_id, user_id, count(*) AS active_rows
--          FROM team_members
--         WHERE left_at IS NULL
--         GROUP BY team_id, user_id
--        HAVING count(*) > 1;
--      Resolve the duplicates by hand (set `left_at` on all but one row of each pair); the next
--      deploy then creates the index. Right after this file, deploy-stack-on-vps.sh
--      (MEMBERSHIP_UIDX_CHECK) prints an `::error::` line listing the pairs while the index is
--      missing (owner decision 2026-12-18: skip, but loudly; the deploy still continues).
--   2. `team_members_user_idx` on (user_id): the most frequent membership predicate is
--      `user_id = $1 AND left_at IS NULL` ("which team is this user in"), which the (team_id,
--      user_id) index above cannot serve as a range scan (user_id is its second column).
--   3. `project_members_project_user_idx` on (project_id, user_id): project member lists
--      (`project_id = $1` / `project_id IN (...)`) and the `project_id + user_id` check.
--   4. `project_members_user_idx` on (user_id): "which projects is this user on"
--      (`user_id = $1 AND left_at IS NULL`), same reason as 2.
--   Column lists taken from EXPLAIN of those queries on a seeded scratch DB (2026-12-15, PG 16).
--   Matching declarations live in the Drizzle schema (users.ts / projects.ts), so `db:push` and
--   this file produce the same indexes.
--
-- NO CONCURRENTLY: the deploy replays this file inside one transaction, where CREATE INDEX
-- CONCURRENTLY is not allowed. Both tables are small (one row per membership, tens to hundreds
-- of rows), so a plain CREATE INDEX holds its SHARE lock for milliseconds.
--
-- IDEMPOTENT
--   Every index is checked by name first, so the replay on every later deploy is a no-op and
--   takes no lock. While duplicates keep the unique index away, each replay still asks for the lock
--   (in the same short attempts) and runs the audit.
--   The check compares names only. An index with one of these names and another definition counts
--   as present. One that exists but is not valid gives a WARNING; nothing is dropped or rebuilt.
--
-- ROLLBACK
--   DROP INDEX IF EXISTS team_members_team_user_active_uidx;
--   DROP INDEX IF EXISTS team_members_user_idx;
--   DROP INDEX IF EXISTS project_members_project_user_idx;
--   DROP INDEX IF EXISTS project_members_user_idx;
-- =============================================================================

-- A waiting lock queues every new writer behind it, so the wait is 2s and is tried ten times
-- (backlog 535; see LOCKS in 2026-12-07_finance_create_idempotency.sql). Then it fails loud.
-- Both tables are locked in one attempt: a lock on the first is not held while the second waits
-- for its next try.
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
       to_regclass(current_schema() || '.team_members_team_user_active_uidx'),
       to_regclass(current_schema() || '.team_members_user_idx'),
       to_regclass(current_schema() || '.project_members_project_user_idx'),
       to_regclass(current_schema() || '.project_members_user_idx')
     );
  IF v_invalid IS NOT NULL THEN
    RAISE WARNING 'index exists but is not valid, rebuild it by hand: %', v_invalid;
  END IF;

  IF to_regclass(current_schema() || '.team_members_team_user_active_uidx') IS NOT NULL
     AND to_regclass(current_schema() || '.team_members_user_idx') IS NOT NULL
     AND to_regclass(current_schema() || '.project_members_project_user_idx') IS NOT NULL
     AND to_regclass(current_schema() || '.project_members_user_idx') IS NOT NULL THEN
    RETURN;
  END IF;

  LOOP
    v_attempt := v_attempt + 1;
    BEGIN
      LOCK TABLE team_members, project_members IN SHARE MODE;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      IF v_attempt >= 10 THEN
        RAISE;
      END IF;
      RAISE NOTICE 'membership indexes: lock attempt % timed out, trying again', v_attempt;
    END;
    PERFORM pg_sleep(1);
  END LOOP;

  IF to_regclass(current_schema() || '.team_members_user_idx') IS NULL THEN
    CREATE INDEX team_members_user_idx ON team_members (user_id);
  END IF;
  IF to_regclass(current_schema() || '.project_members_project_user_idx') IS NULL THEN
    CREATE INDEX project_members_project_user_idx ON project_members (project_id, user_id);
  END IF;
  IF to_regclass(current_schema() || '.project_members_user_idx') IS NULL THEN
    CREATE INDEX project_members_user_idx ON project_members (user_id);
  END IF;
END
$$;

DO $$
DECLARE
  duplicate_pairs integer;
BEGIN
  IF to_regclass('public.team_members_team_user_active_uidx') IS NOT NULL THEN
    RETURN;
  END IF;

  SELECT count(*) INTO duplicate_pairs
    FROM (
      SELECT 1
        FROM team_members
       WHERE left_at IS NULL
       GROUP BY team_id, user_id
      HAVING count(*) > 1
    ) d;

  IF duplicate_pairs > 0 THEN
    RAISE WARNING
      'team_members_team_user_active_uidx NOT created: % duplicate active (team_id, user_id) pair(s); run the audit SELECT in 2026-12-15_membership_indexes.sql',
      duplicate_pairs;
    RETURN;
  END IF;

  CREATE UNIQUE INDEX IF NOT EXISTS team_members_team_user_active_uidx
    ON team_members (team_id, user_id)
    WHERE left_at IS NULL;
END
$$;
