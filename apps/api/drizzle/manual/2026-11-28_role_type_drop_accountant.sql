-- =============================================================================
-- Retire the ACCOUNTANT role: recreate the `role` type without the label
-- (manager-role plan PR 1d, design §13.4, owner answer Q-B: recreate)
-- =============================================================================
--
-- APPLY (one transaction, so any failure leaves the type and both columns as they were):
--   psql -v ON_ERROR_STOP=1 --single-transaction < <this file>
--
-- ORDER
--   After 2026-11-27_accountant_role_retire.sql (PR 1a): that file deletes the ACCOUNTANT
--   contract templates and asserts that no row holds the label, so this file finds nothing to
--   convert. Before the container swap: the API of PR 1d no longer knows ACCOUNTANT.
--
-- WHAT IT DOES
--   Postgres cannot drop an enum label, so the type is rebuilt:
--   1. Refuses on any dependent of `role` it does not know how to carry across. Known kinds: the
--      array type `role[]`, table columns, indexes on those columns, column defaults.
--   2. Refuses (RAISE EXCEPTION, counts only) when any column of type `role` still holds
--      ACCOUNTANT. The columns are found in pg_attribute (today users.role and
--      contract_templates.target_role), never named by hand.
--   3. Refuses when an index or default text names ACCOUNTANT or the type itself (`::role`): the
--      column rewrite could not rebuild it on the new type.
--   4. Captures and drops every column default, creates `role_new` with the labels of `role`
--      minus ACCOUNTANT in their enumsortorder (read from pg_enum, so a label a later PR adds,
--      e.g. MANAGER, is kept), converts every column with `USING col::text::role_new` (Postgres
--      rebuilds the indexes on the column, incl. the unique (target_role, version) constraint and
--      the partial unique index uq_contract_templates_active_role), drops `role` WITHOUT CASCADE
--      (anything still on it fails the file), renames `role_new` to `role`, restores the owner and
--      the defaults.
--   5. Closing check: every captured index definition and default reads back verbatim, and the
--      label list is the intended one.
--
-- IDEMPOTENT
--   When `role` has no ACCOUNTANT label in pg_enum the file does nothing (the replay on every later
--   deploy, and any database built from the PR 1d schema).
--
-- ROLLBACK
--   Re-add the label with `ALTER TYPE role ADD VALUE 'ACCOUNTANT'` in its own file (a value added in
--   a transaction cannot be used before the commit). An API rolled back below PR 1d still runs: no
--   row holds ACCOUNTANT, it only cannot write the label.
--
-- LOCKS
--   ACCESS EXCLUSIVE on users and contract_templates while they are rewritten (small tables).
--   lock_timeout bounds the wait.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

DO $$
DECLARE
  typ oid;
  arr oid;
  nsp text;
  owner_name text;
  labels text;
  r record;
  n bigint;
  problems text[] := '{}';
BEGIN
  typ := to_regtype('role');
  IF typ IS NULL THEN
    RAISE EXCEPTION 'role_type_drop_accountant: type role not found';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_enum WHERE enumtypid = typ AND enumlabel = 'ACCOUNTANT') THEN
    RAISE NOTICE 'role_type_drop_accountant: role has no ACCOUNTANT label, nothing to rebuild';
    RETURN;
  END IF;
  SELECT t.typarray, n2.nspname, pg_get_userbyid(t.typowner) INTO arr, nsp, owner_name
    FROM pg_type t JOIN pg_namespace n2 ON n2.oid = t.typnamespace WHERE t.oid = typ;
  IF EXISTS (SELECT 1 FROM pg_type WHERE oid = typ AND typacl IS NOT NULL) THEN
    RAISE EXCEPTION 'role_type_drop_accountant: role carries explicit privileges this file does not carry across';
  END IF;

  -- Step 1: only kinds this file knows how to carry across may depend on the type.
  FOR r IN
    SELECT d.classid, d.objid, pg_describe_object(d.classid, d.objid, d.objsubid) AS what
      FROM pg_depend d
     WHERE d.refobjid IN (typ, arr) AND d.refclassid = 'pg_type'::regclass
  LOOP
    IF NOT (
         (r.classid = 'pg_type'::regclass AND r.objid = arr)
      OR (r.classid = 'pg_class'::regclass
          AND (SELECT relkind FROM pg_class WHERE oid = r.objid) IN ('r', 'p', 'i'))
      OR r.classid = 'pg_attrdef'::regclass
    ) THEN
      RAISE EXCEPTION 'role_type_drop_accountant: unexpected dependent of role: %', r.what;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
              WHERE a.atttypid = arr AND a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r', 'p')) THEN
    RAISE EXCEPTION 'role_type_drop_accountant: a role[] column exists; this file converts scalar columns only';
  END IF;

  -- Step 2: no row may still hold the label. Compared as text, counts only.
  FOR r IN
    SELECT a.attrelid::regclass AS rel, a.attname
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
     WHERE a.atttypid = typ AND a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r', 'p')
  LOOP
    EXECUTE format('SELECT count(*) FROM %s WHERE %I::text = %L', r.rel, r.attname, 'ACCOUNTANT') INTO n;
    IF n > 0 THEN
      RAISE EXCEPTION 'role_type_drop_accountant: % row(s) of %.% still hold ACCOUNTANT', n, r.rel, r.attname;
    END IF;
  END LOOP;

  -- Step 3: capture the indexes and defaults that the rewrite touches. An index on a `role` column
  -- has no pg_depend row on the type (it depends on the column), so it is found by the type of its
  -- own attributes.
  CREATE TEMP TABLE role_drop_acc_indexes ON COMMIT DROP AS
    SELECT c.oid::regclass::text AS name, c.relname, n2.nspname, pg_get_indexdef(c.oid) AS def
      FROM pg_class c JOIN pg_namespace n2 ON n2.oid = c.relnamespace
     WHERE c.relkind = 'i'
       AND EXISTS (SELECT 1 FROM pg_attribute ia WHERE ia.attrelid = c.oid AND ia.atttypid = typ);
  CREATE TEMP TABLE role_drop_acc_defaults ON COMMIT DROP AS
    SELECT ad.adrelid, ad.adnum, ad.adrelid::regclass::text AS rel, a.attname,
           pg_get_expr(ad.adbin, ad.adrelid) AS expr
      FROM pg_attrdef ad
      JOIN pg_attribute a ON a.attrelid = ad.adrelid AND a.attnum = ad.adnum
     WHERE ad.oid IN (SELECT objid FROM pg_depend
                       WHERE classid = 'pg_attrdef'::regclass AND refobjid = typ);

  IF EXISTS (SELECT 1 FROM role_drop_acc_indexes WHERE def LIKE '%ACCOUNTANT%' OR def ~ '::(\w+\.)?"?role"?\M')
     OR EXISTS (SELECT 1 FROM role_drop_acc_defaults WHERE expr LIKE '%ACCOUNTANT%') THEN
    RAISE EXCEPTION 'role_type_drop_accountant: an index or default names ACCOUNTANT or the role type and cannot be carried across';
  END IF;

  -- Step 4: rebuild.
  FOR r IN SELECT * FROM role_drop_acc_defaults LOOP
    EXECUTE format('ALTER TABLE %s ALTER COLUMN %I DROP DEFAULT', r.rel, r.attname);
  END LOOP;

  SELECT string_agg(quote_literal(enumlabel), ', ' ORDER BY enumsortorder) INTO labels
    FROM pg_enum WHERE enumtypid = typ AND enumlabel <> 'ACCOUNTANT';
  EXECUTE format('CREATE TYPE %I.role_new AS ENUM (%s)', nsp, labels);

  FOR r IN
    SELECT a.attrelid::regclass AS rel, a.attname
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
     WHERE a.atttypid = typ AND a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r', 'p')
     ORDER BY a.attrelid, a.attnum
  LOOP
    EXECUTE format('ALTER TABLE %s ALTER COLUMN %I TYPE %I.role_new USING %I::text::%I.role_new',
                   r.rel, r.attname, nsp, r.attname, nsp);
  END LOOP;

  -- Without CASCADE: anything still on the old type fails the whole file.
  EXECUTE format('DROP TYPE %I.role', nsp);
  EXECUTE format('ALTER TYPE %I.role_new RENAME TO role', nsp);
  IF owner_name IS DISTINCT FROM current_user THEN
    EXECUTE format('ALTER TYPE %I.role OWNER TO %I', nsp, owner_name);
  END IF;

  -- The captured text says `'JUNIOR'::role`: restored after the rename, it binds to the new type.
  FOR r IN SELECT * FROM role_drop_acc_defaults LOOP
    EXECUTE format('ALTER TABLE %s ALTER COLUMN %I SET DEFAULT %s', r.rel, r.attname, r.expr);
  END LOOP;

  -- Step 5: closing check.
  typ := to_regtype(format('%I.role', nsp));
  FOR r IN SELECT * FROM role_drop_acc_indexes LOOP
    IF pg_get_indexdef(to_regclass(format('%I.%I', r.nspname, r.relname))) IS DISTINCT FROM r.def THEN
      problems := problems || format('index %s changed', r.name);
    END IF;
  END LOOP;
  FOR r IN SELECT * FROM role_drop_acc_defaults LOOP
    IF (SELECT pg_get_expr(adbin, adrelid) FROM pg_attrdef
         WHERE adrelid = r.adrelid AND adnum = r.adnum) IS DISTINCT FROM r.expr THEN
      problems := problems || format('default of %s.%s changed', r.rel, r.attname);
    END IF;
  END LOOP;
  IF (SELECT string_agg(quote_literal(enumlabel), ', ' ORDER BY enumsortorder) FROM pg_enum
       WHERE enumtypid = typ) IS DISTINCT FROM labels THEN
    problems := problems || 'the rebuilt label list differs'::text;
  END IF;
  IF (SELECT pg_get_userbyid(typowner) FROM pg_type WHERE oid = typ) IS DISTINCT FROM owner_name THEN
    problems := problems || 'the type owner changed'::text;
  END IF;
  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION 'role_type_drop_accountant: the rebuilt role type is not in the intended state: %',
      array_to_string(problems, '; ');
  END IF;
  RAISE NOTICE 'role_type_drop_accountant: role rebuilt without ACCOUNTANT (% indexes, % defaults carried)',
    (SELECT count(*) FROM role_drop_acc_indexes), (SELECT count(*) FROM role_drop_acc_defaults);
END
$$;
