-- =============================================================================
-- Manager share: the configured percentages and the income snapshot
-- (manager-role plan PR 5a, design §4.3)
-- =============================================================================
--
-- APPLY:
--   psql -v ON_ERROR_STOP=1 --single-transaction < <this file>
--
-- TARGET
--   Databases built by the deploy's ordered manual files (prod, staging): there every new column
--   is appended at the end of its table, so the `SELECT *` views can be re-created with the
--   column appended. A database built by `db:push` is NOT a target: it already has every column
--   from the schema (in schema order, not appended), and CREATE OR REPLACE VIEW over it can fail
--   with 42P16. Do not run this file there.
--
-- ORDER
--   After 2026-12-02_transactions_period_month.sql. Before the container swap: the API of PR 5a
--   selects these columns (whole-row reads of users / teams / projects / transactions) and
--   writes the snapshot on every income insert. The API below PR 5a ignores them (all nullable,
--   no default), so a row the old image writes between this file and the swap simply carries no
--   snapshot.
--
-- WHAT
--   1. Adds, each only while it is missing (information_schema.columns):
--        users.manager_share_percent              integer, nullable — the manager's default
--        teams.manager_share_percent_override     integer, nullable
--        projects.manager_share_percent_override  integer, nullable
--        transactions.manager_id                  uuid, nullable, FK users(id) ON DELETE SET NULL
--        transactions.manager_share_percent       integer, nullable
--        transactions.manager_share_percent_source varchar(16), nullable
--   2. Re-creates the `SELECT *` views over projects (visible_projects, confirmed_projects) and
--      over transactions (non_deleted_transactions), each only while the view lacks its new
--      column: Postgres freezes a view's column list at CREATE time.
--   3. Fails loud if any of the six columns or three view columns is still missing.
--   No data migration: every new column stays NULL on existing rows (no backfill). Percentages
--   are validated 0-100 at the API boundary (Zod), like the senior share.
--
-- LOCKS
--   ADD COLUMN / ADD CONSTRAINT / CREATE OR REPLACE VIEW take strong locks, so every step runs
--   only when its object is missing: only the first apply takes them; a replay takes none.
--   `lock_timeout` (10s, transaction-local) bounds the wait on the first apply. If an old-API
--   transaction holds a lock longer than that, this file FAILS (lock_not_available) instead of
--   queueing every read and write behind it; the deploy stops before the container swap and the
--   old API keeps serving. Retry the deploy. The FK validation scans transactions once, on the
--   first apply, when manager_id is NULL on every row.
--
-- IDEMPOTENT
--   On a target database (see TARGET), every step is guarded on the object it creates; the DDL
--   inside is also `IF NOT EXISTS` / `OR REPLACE` of the same definition. A replay changes
--   nothing.
--
-- ROLLBACK
--   Leave the columns: they are nullable and the API below PR 5a never reads them. Dropping them
--   needs the dependent views dropped first and the grants re-applied:
--     DROP VIEW non_deleted_transactions; DROP VIEW visible_projects; DROP VIEW confirmed_projects;
--     ALTER TABLE transactions DROP COLUMN IF EXISTS manager_id,
--       DROP COLUMN IF EXISTS manager_share_percent,
--       DROP COLUMN IF EXISTS manager_share_percent_source;
--     ALTER TABLE projects DROP COLUMN IF EXISTS manager_share_percent_override;
--     ALTER TABLE teams DROP COLUMN IF EXISTS manager_share_percent_override;
--     ALTER TABLE users DROP COLUMN IF EXISTS manager_share_percent;
--     then re-apply 2026-11-30_manager_scope_columns.sql (project views),
--     2026-08-03_non_deleted_transactions_view.sql and 2026-10-18_db_grants.sql.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

-- 1. The columns, each only while it is missing (see LOCKS).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'users' AND column_name = 'manager_share_percent'
  ) THEN
    ALTER TABLE users ADD COLUMN IF NOT EXISTS manager_share_percent integer;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'teams' AND column_name = 'manager_share_percent_override'
  ) THEN
    ALTER TABLE teams ADD COLUMN IF NOT EXISTS manager_share_percent_override integer;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'projects' AND column_name = 'manager_share_percent_override'
  ) THEN
    ALTER TABLE projects ADD COLUMN IF NOT EXISTS manager_share_percent_override integer;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'transactions' AND column_name = 'manager_id'
  ) THEN
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS manager_id uuid;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'transactions_manager_id_users_id_fk'
      AND connamespace = current_schema()::regnamespace
  ) THEN
    ALTER TABLE transactions ADD CONSTRAINT transactions_manager_id_users_id_fk
      FOREIGN KEY (manager_id) REFERENCES users(id) ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'transactions' AND column_name = 'manager_share_percent'
  ) THEN
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS manager_share_percent integer;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'transactions' AND column_name = 'manager_share_percent_source'
  ) THEN
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS manager_share_percent_source varchar(16);
  END IF;
END
$$;

-- 2. The `SELECT *` views, each only while it lacks its new column. Checked on their own, apart
--    from step 1, so a replay after a partial first apply still re-creates them. Definitions
--    unchanged (2026-11-30_manager_scope_columns.sql, 2026-08-03_non_deleted_transactions_view.sql);
--    appending columns is the one change CREATE OR REPLACE VIEW permits, which is why only a
--    database whose columns were appended is a target (see TARGET).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'visible_projects' AND column_name = 'manager_share_percent_override'
  ) THEN
    CREATE OR REPLACE VIEW visible_projects AS
    SELECT * FROM projects WHERE status = 'ACTIVE' AND archived_at IS NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'confirmed_projects' AND column_name = 'manager_share_percent_override'
  ) THEN
    CREATE OR REPLACE VIEW confirmed_projects AS
    SELECT * FROM projects WHERE status = 'ACTIVE';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'non_deleted_transactions' AND column_name = 'manager_share_percent_source'
  ) THEN
    CREATE OR REPLACE VIEW non_deleted_transactions AS
    SELECT * FROM transactions WHERE deleted_at IS NULL;
  END IF;
END
$$;

-- 3. Fail loud: every column and view column must exist now. Names only, never row data.
DO $$
DECLARE
  missing text;
BEGIN
  SELECT string_agg(e.rel || '.' || e.col, ', ') INTO missing
  FROM (VALUES
    ('users', 'manager_share_percent'),
    ('teams', 'manager_share_percent_override'),
    ('projects', 'manager_share_percent_override'),
    ('transactions', 'manager_id'),
    ('transactions', 'manager_share_percent'),
    ('transactions', 'manager_share_percent_source'),
    ('visible_projects', 'manager_share_percent_override'),
    ('confirmed_projects', 'manager_share_percent_override'),
    ('non_deleted_transactions', 'manager_id'),
    ('non_deleted_transactions', 'manager_share_percent'),
    ('non_deleted_transactions', 'manager_share_percent_source')
  ) AS e(rel, col)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns c
    WHERE c.table_schema = current_schema() AND c.table_name = e.rel AND c.column_name = e.col
  );
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'manager share snapshot DDL left columns missing: %', missing;
  END IF;
END
$$;
