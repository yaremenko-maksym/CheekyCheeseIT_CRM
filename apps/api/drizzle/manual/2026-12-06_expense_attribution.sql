-- =============================================================================
-- Expense attribution and the junior salary override flag
-- (manager-role plan PR 5c, design §4.4 / §4.5)
-- =============================================================================
--
-- APPLY:
--   psql -v ON_ERROR_STOP=1 --single-transaction < <this file>
--
-- TARGET
--   Databases built by the deploy's ordered manual files (prod, staging): there every new column
--   is appended at the end of its table, so the `SELECT *` view can be re-created with the columns
--   appended. A database built by `db:push` is NOT a target: it already has every column from the
--   schema (in schema order, not appended), and CREATE OR REPLACE VIEW over it can fail with
--   42P16. Do not run this file there.
--
-- ORDER
--   After 2026-12-03_manager_share_snapshot.sql and
--   2026-12-03_transactions_period_month_not_null.sql. Before the container swap: the API of PR 5c
--   selects these columns (whole-row reads of transactions) and writes them on every expense and
--   junior salary insert. The API below PR 5c ignores them (all nullable, no default), so a row the
--   old image writes between this file and the swap carries none of them (a legacy-shaped row).
--
-- WHAT
--   1. Creates, each only while it is missing (pg_type in the current schema):
--        type expense_category  AS ENUM ('CURRENCY_CONVERSION', 'TRANSFER_FEE', 'TAX', 'OTHER')
--        type expense_scope     AS ENUM ('PROJECT', 'GENERAL', 'MANAGER_SETTLEMENT')
--      CREATE TYPE (unlike ALTER TYPE ... ADD VALUE) runs inside the transaction.
--   2. Adds, each only while it is missing (information_schema.columns):
--        transactions.expense_category          expense_category, nullable
--        transactions.expense_scope             expense_scope, nullable
--        transactions.salary_override_conflict  boolean, nullable
--   3. Re-creates the `SELECT *` view non_deleted_transactions only while it lacks a new column:
--      Postgres freezes a view's column list at CREATE time.
--   4. Fails loud if either type, any of the three columns or the three view columns is missing.
--   No data migration: every new column stays NULL on existing rows (no backfill). Legacy expense
--   rows keep their free-text category in receiver_label.
--
-- LOCKS
--   CREATE TYPE takes no lock on a table. ADD COLUMN / CREATE OR REPLACE VIEW take strong locks,
--   so every step runs only when its object is missing: only the first apply takes them; a replay
--   takes none. `lock_timeout` (10s, transaction-local) bounds the wait on the first apply. If an
--   old-API transaction holds a lock longer than that, this file FAILS (lock_not_available)
--   instead of queueing every read and write behind it; the deploy stops before the container
--   swap and the old API keeps serving. Retry the deploy. No column has a default, so no step
--   rewrites the table.
--
-- IDEMPOTENT
--   On a target database (see TARGET), every step is guarded on the object it creates; the DDL
--   inside is also `IF NOT EXISTS` / `OR REPLACE` of the same definition. A replay changes
--   nothing.
--
-- ROLLBACK
--   Leave the columns and types: they are nullable and the API below PR 5c never reads them.
--   Dropping them needs the dependent view dropped first and the grants re-applied:
--     DROP VIEW non_deleted_transactions;
--     ALTER TABLE transactions DROP COLUMN IF EXISTS expense_category,
--       DROP COLUMN IF EXISTS expense_scope,
--       DROP COLUMN IF EXISTS salary_override_conflict;
--     DROP TYPE IF EXISTS expense_category; DROP TYPE IF EXISTS expense_scope;
--     then re-apply 2026-08-03_non_deleted_transactions_view.sql and 2026-10-18_db_grants.sql.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

-- 1. The enum types, each only while it is missing. CREATE TYPE has no IF NOT EXISTS.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_type
    WHERE typname = 'expense_category' AND typnamespace = current_schema()::regnamespace
  ) THEN
    CREATE TYPE expense_category AS ENUM ('CURRENCY_CONVERSION', 'TRANSFER_FEE', 'TAX', 'OTHER');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_type
    WHERE typname = 'expense_scope' AND typnamespace = current_schema()::regnamespace
  ) THEN
    CREATE TYPE expense_scope AS ENUM ('PROJECT', 'GENERAL', 'MANAGER_SETTLEMENT');
  END IF;
END
$$;

-- 2. The columns, each only while it is missing (see LOCKS).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'transactions' AND column_name = 'expense_category'
  ) THEN
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS expense_category expense_category;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'transactions' AND column_name = 'expense_scope'
  ) THEN
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS expense_scope expense_scope;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'transactions' AND column_name = 'salary_override_conflict'
  ) THEN
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS salary_override_conflict boolean;
  END IF;
END
$$;

-- 3. The `SELECT *` view, only while it lacks the last new column. Checked on its own, apart from
--    step 2, so a replay after a partial first apply still re-creates it. Definition unchanged
--    (2026-08-03_non_deleted_transactions_view.sql); appending columns is the one change
--    CREATE OR REPLACE VIEW permits, which is why only a database whose columns were appended is
--    a target (see TARGET).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'non_deleted_transactions' AND column_name = 'salary_override_conflict'
  ) THEN
    CREATE OR REPLACE VIEW non_deleted_transactions AS
    SELECT * FROM transactions WHERE deleted_at IS NULL;
  END IF;
END
$$;

-- 4. Fail loud: both types and every column and view column must exist now. Names only.
DO $$
DECLARE
  missing text;
BEGIN
  SELECT string_agg(t.name, ', ') INTO missing
  FROM (VALUES ('expense_category'), ('expense_scope')) AS t(name)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_type
    WHERE typname = t.name AND typnamespace = current_schema()::regnamespace
  );
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'expense attribution DDL left types missing: %', missing;
  END IF;

  SELECT string_agg(e.rel || '.' || e.col, ', ') INTO missing
  FROM (VALUES
    ('transactions', 'expense_category'),
    ('transactions', 'expense_scope'),
    ('transactions', 'salary_override_conflict'),
    ('non_deleted_transactions', 'expense_category'),
    ('non_deleted_transactions', 'expense_scope'),
    ('non_deleted_transactions', 'salary_override_conflict')
  ) AS e(rel, col)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns c
    WHERE c.table_schema = current_schema() AND c.table_name = e.rel AND c.column_name = e.col
  );
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'expense attribution DDL left columns missing: %', missing;
  END IF;
END
$$;
