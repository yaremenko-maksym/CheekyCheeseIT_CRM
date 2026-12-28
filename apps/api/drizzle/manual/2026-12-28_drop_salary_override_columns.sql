-- =============================================================================
-- Drop the two dead columns of the project salary override (owner decision 2026-12-27)
-- =============================================================================
--
-- APPLY:
--   psql -v ON_ERROR_STOP=1 --single-transaction < <this file>
--
-- ORDER
--   After 2026-12-06_expense_attribution.sql, which added transactions.salary_override_conflict
--   until 2026-12-28. Only after an API image that no longer declares the columns is live
--   (`refactor(finance): stop declaring the two dead salary override columns`): every image before
--   it selects both columns in its whole-row reads and fails after the DROP.
--
-- WHAT
--   1. project_finance_settings.junior_salary_override: refused when a row holds a value, else
--      dropped.
--   2. transactions.salary_override_conflict: the same. The `SELECT *` view
--      non_deleted_transactions lists the column, so it is dropped and created again in the same
--      transaction with the owner, the options and the grants it had. DROP VIEW has no CASCADE: an
--      object that depends on the view stops the file.
--   3. Fails loud if a column or the view is not as expected at the end.
--   A refusal rolls everything back.
--
-- LOCKS
--   ACCESS EXCLUSIVE, each only while its column exists: project_finance_settings, then the view
--   non_deleted_transactions, then transactions. A reader of the view locks the view before the
--   table too, so it waits instead of deadlocking. Locking through the view needs an owner of the
--   view who may lock the table; both belong to the deploy role, else the file stops. The columns exist on the first apply, and on one
--   after an older copy of 2026-12-06_expense_attribution.sql added the flag again. DROP COLUMN does
--   not rewrite the table. A replay takes no such lock. `lock_timeout` (10s, transaction-local)
--   bounds each wait; on a timeout the deploy stops before the container swap. Retry the deploy.
--
-- ROLLBACK
--   Nothing to restore: the file runs only when both columns are empty.
--   No image from before this file can be reached with the `image_tag` input of deploy.yml: its
--   preflight wants every listed DDL file in the target commit. Use the "Emergency SSH path" of
--   docs/runbooks/deployment.md, which applies no DDL. The image of `refactor(finance): stop
--   declaring the two dead salary override columns` runs without the columns. For an older one add
--   them back first:
--     ALTER TABLE project_finance_settings ADD COLUMN junior_salary_override numeric(10, 2);
--     ALTER TABLE transactions ADD COLUMN salary_override_conflict boolean;
--     CREATE OR REPLACE VIEW non_deleted_transactions AS
--       SELECT * FROM transactions WHERE deleted_at IS NULL;
--   Then run no deploy (a merge to main and the Sunday rebuild are deploys too) before this file is
--   reverted in main: it drops the columns again before the swap, while the older image is live.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

-- 1. The salary amount of a project.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'project_finance_settings' AND column_name = 'junior_salary_override'
  ) THEN
    RETURN;
  END IF;

  LOCK TABLE project_finance_settings IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM project_finance_settings WHERE junior_salary_override IS NOT NULL) THEN
    RAISE EXCEPTION 'project_finance_settings.junior_salary_override still holds values, nothing dropped';
  END IF;
  ALTER TABLE project_finance_settings DROP COLUMN junior_salary_override;
END
$$;

-- 2. The conflict flag of a salary, and the view that lists it.
DO $$
DECLARE
  view_owner name;
  view_options text[];
  view_acl aclitem[];
  g record;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'transactions' AND column_name = 'salary_override_conflict'
  ) THEN
    RETURN;
  END IF;

  -- Locks the view, then its table: the order of every reader. The other order can deadlock with one.
  LOCK TABLE non_deleted_transactions IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM transactions WHERE salary_override_conflict IS NOT NULL) THEN
    RAISE EXCEPTION 'transactions.salary_override_conflict still holds values, nothing dropped';
  END IF;

  -- No stored grants means the owner's default ones.
  SELECT pg_get_userbyid(relowner), reloptions, coalesce(relacl, acldefault('r', relowner))
  INTO STRICT view_owner, view_options, view_acl
  FROM pg_class WHERE oid = 'non_deleted_transactions'::regclass;
  IF EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'non_deleted_transactions'::regclass AND attacl IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'non_deleted_transactions has column grants this file does not carry over';
  END IF;

  DROP VIEW non_deleted_transactions;
  ALTER TABLE transactions DROP COLUMN salary_override_conflict;
  CREATE OR REPLACE VIEW non_deleted_transactions AS
    SELECT * FROM transactions WHERE deleted_at IS NULL;
  IF view_options IS NOT NULL THEN
    EXECUTE format('ALTER VIEW non_deleted_transactions SET (%s)', array_to_string(view_options, ', '));
  END IF;
  EXECUTE format('ALTER VIEW non_deleted_transactions OWNER TO %I', view_owner);
  -- Default privileges may have granted something to the new view.
  FOR g IN
    SELECT DISTINCT grantee FROM pg_class, aclexplode(relacl)
    WHERE oid = 'non_deleted_transactions'::regclass AND grantee <> relowner
  LOOP
    EXECUTE format(
      'REVOKE ALL ON non_deleted_transactions FROM %s',
      CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee)) END
    );
  END LOOP;
  FOR g IN SELECT * FROM aclexplode(view_acl) LOOP
    EXECUTE format(
      'GRANT %s ON non_deleted_transactions TO %s%s',
      g.privilege_type,
      CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee)) END,
      CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END
    );
  END LOOP;

  -- The same set of grants, whatever their order.
  IF EXISTS (
    (SELECT grantee, privilege_type, is_grantable FROM aclexplode(view_acl)
     EXCEPT
     SELECT grantee, privilege_type, is_grantable
     FROM pg_class, aclexplode(coalesce(relacl, acldefault('r', relowner)))
     WHERE oid = 'non_deleted_transactions'::regclass)
    UNION ALL
    (SELECT grantee, privilege_type, is_grantable
     FROM pg_class, aclexplode(coalesce(relacl, acldefault('r', relowner)))
     WHERE oid = 'non_deleted_transactions'::regclass
     EXCEPT
     SELECT grantee, privilege_type, is_grantable FROM aclexplode(view_acl))
  ) THEN
    RAISE EXCEPTION 'non_deleted_transactions did not get its grants back';
  END IF;
END
$$;

-- 3. The end state.
DO $$
DECLARE
  leftover text;
BEGIN
  SELECT string_agg(table_name || '.' || column_name, ', ') INTO leftover
  FROM information_schema.columns
  WHERE table_schema = current_schema()
    AND ((table_name = 'project_finance_settings' AND column_name = 'junior_salary_override')
      OR (table_name IN ('transactions', 'non_deleted_transactions')
          AND column_name = 'salary_override_conflict'));
  IF leftover IS NOT NULL THEN
    RAISE EXCEPTION 'salary override columns still there: %', leftover;
  END IF;
  IF to_regclass('non_deleted_transactions') IS NULL THEN
    RAISE EXCEPTION 'the view non_deleted_transactions is missing';
  END IF;
END
$$;
