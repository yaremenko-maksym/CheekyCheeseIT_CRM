-- =============================================================================
-- Manager scope columns: projects.manager_id, teams.manager_id, users.created_by_id
-- (manager-role plan PR 3, design §5)
-- =============================================================================
--
-- APPLY:
--   psql -v ON_ERROR_STOP=1 --single-transaction < <this file>
--
-- ORDER
--   After 2026-11-29_role_manager.sql (PR 2). Before the container swap: the API of PR 3 reads
--   and writes the three columns. The old API ignores them (all nullable, no default).
--
-- WHAT
--   Three nullable uuid columns, each a foreign key to users(id) ON DELETE SET NULL. The
--   constraint names are the ones `drizzle-kit push` derives from the Drizzle schema, so a
--   pushed dev / CI database and prod carry the same names.
--   No backfill: every existing row keeps NULL (= the owner's, in no manager's scope).
--
-- IDEMPOTENT
--   `ADD COLUMN IF NOT EXISTS`; each constraint is added only when pg_constraint has no row of
--   that name. The replay on every later deploy is a no-op.
--
-- ROLLBACK
--   ALTER TABLE projects DROP COLUMN IF EXISTS manager_id;
--   ALTER TABLE teams    DROP COLUMN IF EXISTS manager_id;
--   ALTER TABLE users    DROP COLUMN IF EXISTS created_by_id;
--   (drops the constraints with the columns; only after the API is rolled back below PR 3)
-- =============================================================================

-- A busy table fails this step loud; without a bound every query queues behind the DDL lock.
SET lock_timeout = '10s';

ALTER TABLE projects ADD COLUMN IF NOT EXISTS manager_id uuid;
ALTER TABLE teams ADD COLUMN IF NOT EXISTS manager_id uuid;
ALTER TABLE users ADD COLUMN IF NOT EXISTS created_by_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'projects_manager_id_users_id_fk') THEN
    ALTER TABLE projects ADD CONSTRAINT projects_manager_id_users_id_fk
      FOREIGN KEY (manager_id) REFERENCES users(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'teams_manager_id_users_id_fk') THEN
    ALTER TABLE teams ADD CONSTRAINT teams_manager_id_users_id_fk
      FOREIGN KEY (manager_id) REFERENCES users(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_created_by_id_users_id_fk') THEN
    ALTER TABLE users ADD CONSTRAINT users_created_by_id_users_id_fk
      FOREIGN KEY (created_by_id) REFERENCES users(id) ON DELETE SET NULL;
  END IF;
END
$$;

-- The two views are `SELECT * FROM projects`, frozen at their creation: re-create them here so
-- they carry `manager_id` in this same transaction (the Drizzle views select every projects
-- column). Same definitions as 2026-09-02_project_status.sql; a column appended at the end is
-- the one change CREATE OR REPLACE VIEW permits.
CREATE OR REPLACE VIEW visible_projects AS
SELECT * FROM projects WHERE status = 'ACTIVE' AND archived_at IS NULL;

CREATE OR REPLACE VIEW confirmed_projects AS
SELECT * FROM projects WHERE status = 'ACTIVE';
