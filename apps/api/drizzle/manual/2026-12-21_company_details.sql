-- =============================================================================
-- Company details in contracts: company_details + employee_contracts.company_details_snapshot
-- =============================================================================
--
-- APPLY:
--   psql -v ON_ERROR_STOP=1 --single-transaction < 2026-12-21_company_details.sql
--   `SET LOCAL lock_timeout` only binds inside a transaction, and the closing check is
--   all-or-nothing only if a failure rolls back everything above it.
--
-- WHAT
--   1. company_details: one row (id = 1, enforced by a CHECK) with the company requisites printed in
--      contracts. An ADMIN edits it.
--   2. Its first row, with exactly the values the code held as constants on 2026-12-21. The five
--      empty values are empty in the code too.
--   3. employee_contracts.company_details_snapshot (nullable jsonb): the details a contract was
--      checked against when it was marked ready to sign. No backfill: NULL means a draft, or a
--      contract marked ready before this column existed, which keeps the old constants.
--
-- The Drizzle declarations are `companyDetails` (schema/company-details.ts) and
-- `employeeContracts.companyDetailsSnapshot` (schema/documents.ts); dev and CI get them by db:push.
-- company-details-ddl.integration.spec.ts applies this file twice into a scratch schema and
-- compares it with db:push.
--
-- PRIVILEGE CLASS
--   class A (PRIVILEGE_CLASSES): the API reads, inserts and updates the row.
--
-- ORDER
--   Before 2026-10-18_db_grants.sql: this file creates a table, and the grant names it
--   unconditionally. Before the container swap: the new API reads both the table and the column.
--
-- COST
--   A new table; its foreign key briefly locks `users` on the first run. The new column has no
--   default, so `employee_contracts` is not rewritten.
--
-- IDEMPOTENT
--   This file is replayed on every deploy. The seed is ON CONFLICT (id) DO NOTHING, so a replay
--   NEVER overwrites a row that an ADMIN has edited; do not turn it into DO UPDATE. The column sits
--   behind a catalog check: `ADD COLUMN IF NOT EXISTS` alone takes the ACCESS EXCLUSIVE lock first
--   and looks second, which can deadlock with a live request.
--
-- ROLLBACK
--   The old code ignores both the table and the column, so rolling back the API needs no DDL. But
--   contracts marked ready with edited details would then be signed with the old constants: revert
--   those to draft first. Drop by hand only after the API is rolled back and the values are saved:
--     ALTER TABLE employee_contracts DROP COLUMN IF EXISTS company_details_snapshot;
--     DROP TABLE IF EXISTS company_details;
-- =============================================================================

-- A busy `users` or `employee_contracts` must fail this deploy step loud, never queue every API
-- query behind the DDL lock.
SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS company_details (
  "id" smallint DEFAULT 1 NOT NULL,
  "company_name" text NOT NULL,
  "company_legal_name" text NOT NULL,
  "company_address" text NOT NULL,
  "company_country" text NOT NULL,
  "company_contact_email" text DEFAULT '' NOT NULL,
  "company_reg_number" text DEFAULT '' NOT NULL,
  "company_vat" text DEFAULT '' NOT NULL,
  "company_bank" text DEFAULT '' NOT NULL,
  "company_authority_basis" text DEFAULT '' NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_by" uuid,
  CONSTRAINT "company_details_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "company_details_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE set null,
  CONSTRAINT "ck_company_details_single_row" CHECK ("id" = 1)
);

INSERT INTO company_details (
  "id", "company_name", "company_legal_name", "company_address", "company_country",
  "company_contact_email", "company_reg_number", "company_vat", "company_bank",
  "company_authority_basis"
) VALUES (
  1, 'Cheeky Cheese IT', 'VolkerWessels Nederland IE B.V.', 'Reggesingel 4, NL-7461 BA Rijssen',
  'Netherlands', '', '', '', '', ''
)
ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute
                  WHERE attrelid = 'employee_contracts'::regclass
                    AND attname = 'company_details_snapshot'
                    AND NOT attisdropped) THEN
    ALTER TABLE "employee_contracts" ADD COLUMN IF NOT EXISTS "company_details_snapshot" jsonb;
  END IF;
END $$;

DO $$
DECLARE
  problems text[] := ARRAY[]::text[];
  expected text[] := ARRAY[
    'company_details_pkey',
    'company_details_updated_by_users_id_fk',
    'ck_company_details_single_row'
  ];
  c text;
BEGIN
  FOREACH c IN ARRAY expected LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'company_details'::regclass AND conname = c AND convalidated
    ) THEN
      problems := problems || format('constraint %s is missing or not validated', c);
    END IF;
  END LOOP;

  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION 'company_details DDL is not in the intended state: %', array_to_string(problems, '; ');
  END IF;
END $$;
