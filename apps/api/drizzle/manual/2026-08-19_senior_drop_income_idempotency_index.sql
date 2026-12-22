-- =============================================================================
-- SENIOR_INCOME / DROP_INCOME idempotency backstop — prod DDL (manual apply)
-- =============================================================================
--
-- Context
-- -------
-- Backlog item 73/A-3 (finance audit "приходы и бронирование обязательств",
-- 2026-08-17). `POST /transactions/senior-income` (createSeniorIncome) and
-- `POST /transactions/drop-income` (createDropIncome) had no idempotency key —
-- unlike `declareUsdtProjectIncome` (PR #367, MED-1) and the dividend flow
-- (BIZ-19, MED-2), which already carry this exact contract. A double-submit
-- (double click / network retry) by a SENIOR/DROP created TWO income rows with
-- identical data; once that pair reached payout validation,
-- `bookCompanyObligations` booked the company TWO obligations for the same
-- piece of work — a real money double-booking, not a display glitch.
--
-- The fix mirrors the ADMIN_INCOME contract 1:1 — client-supplied UUID,
-- early-SELECT replay guard in the service, key persisted on insert, and THESE
-- two partial unique indexes as the last line of defence against a truly
-- concurrent race that slips past the early-SELECT.
--
-- The `idempotency_key` column is SHARED across all four idempotent flows
-- (DIVIDEND_TO_ADMIN, ADMIN_INCOME, SENIOR_INCOME, DROP_INCOME). This script's
-- two indexes are DISJOINT from every other index on that column: each is
-- scoped to its own `type`, so they never overlap. The ADD COLUMN below is
-- idempotent so this script is safe whether or not any of the earlier
-- idempotency DDL has already run.
--
-- The dev database gets these changes via `pnpm --filter @crm/api db:push`
-- (drizzle-kit push). The prod image does NOT ship drizzle-kit, so prod is
-- migrated with THIS script.
--
-- How to apply
-- ------------
-- From the VPS (or any host with Docker access to the prod stack):
--
--   docker compose -f docker-compose.prod.yml exec -T postgres psql \
--     -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 \
--     < apps/api/drizzle/manual/2026-08-19_senior_drop_income_idempotency_index.sql
--
-- This file is wired into .github/workflows/deploy.yml in THIS SAME PR (Step
-- 2ab, apply; a matching unconditional copy step in the copy-compose job) —
-- corrected after security-review PR #587 round 1: an earlier version of this
-- comment claimed 2026-07-14_usdt_income_idempotency_index.sql (PR #367) was
-- wired by a SEPARATE follow-up DevOps commit. That was wrong — `git show
-- 2f6c53e8 --stat` (PR #367's own squash commit) shows `deploy.yml | 73 +` in
-- THAT SAME commit; the migration file and its deploy.yml wiring landed
-- together. That is the correct precedent this file follows: apps/api/** is
-- normally this PR's zone-of-write and .github/workflows/** DevOps's, but a
-- same-PR migration+wiring pair (not a cross-PR/parallel-dispatch case — see
-- scripts/devops/check-prod-ddl-wiring.py's guarded-vs-unconditional
-- distinction) carries both together, same as #367.
--
-- Idempotent: safe to re-run.
--
-- LOCKS (backlog 535)
--   The deploy replays this file every time, and Postgres locks the table before it looks at an
--   existing column or index name. So each statement runs only when its object is missing: a replay
--   takes no lock that writers wait for. The check compares names only, not definitions. When a lock
--   is needed, one wait is 2s and is tried ten times, so queued writers go on in between. Then the
--   file fails.
-- =============================================================================

-- 1. idempotency_key column (shared across all four idempotent flows; the indexes need it, so
--    an existing index means an existing column).
-- 2. Partial unique index scoped to SENIOR_INCOME — the DB backstop that turns
--    a concurrent duplicate submit into a 23505 (caught + re-read by the
--    service) instead of a second income row.
-- 3. Same backstop, scoped to DROP_INCOME.
DO $$
DECLARE
  v_attempt integer := 0;
  v_invalid text;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);

  LOOP
    v_attempt := v_attempt + 1;
    BEGIN
      IF to_regclass(current_schema() || '.uq_transactions_senior_income_idempotency_key') IS NULL THEN
        ALTER TABLE transactions
          ADD COLUMN IF NOT EXISTS idempotency_key uuid;
        CREATE UNIQUE INDEX IF NOT EXISTS uq_transactions_senior_income_idempotency_key
          ON transactions (idempotency_key)
          WHERE type = 'SENIOR_INCOME' AND idempotency_key IS NOT NULL;
      END IF;
      IF to_regclass(current_schema() || '.uq_transactions_drop_income_idempotency_key') IS NULL THEN
        ALTER TABLE transactions
          ADD COLUMN IF NOT EXISTS idempotency_key uuid;
        CREATE UNIQUE INDEX IF NOT EXISTS uq_transactions_drop_income_idempotency_key
          ON transactions (idempotency_key)
          WHERE type = 'DROP_INCOME' AND idempotency_key IS NOT NULL;
      END IF;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      IF v_attempt >= 10 THEN
        RAISE;
      END IF;
      RAISE NOTICE 'senior and drop income idempotency indexes: lock attempt % timed out, trying again', v_attempt;
    END;
    PERFORM pg_sleep(1);
  END LOOP;

  SELECT string_agg(indexrelid::regclass::text, ', ') INTO v_invalid
    FROM pg_index
   WHERE NOT indisvalid
     AND indexrelid IN (
       to_regclass(current_schema() || '.uq_transactions_senior_income_idempotency_key'),
       to_regclass(current_schema() || '.uq_transactions_drop_income_idempotency_key')
     );
  IF v_invalid IS NOT NULL THEN
    RAISE WARNING 'index exists but is not valid, rebuild it by hand: %', v_invalid;
  END IF;
END
$$;

-- =============================================================================
-- VERIFY (after applying):
--   SELECT indexname FROM pg_indexes
--    WHERE tablename = 'transactions'
--      AND indexname IN (
--        'uq_transactions_senior_income_idempotency_key',
--        'uq_transactions_drop_income_idempotency_key'
--      );
-- =============================================================================
--
-- Rollback (feature-level):
--   DROP INDEX IF EXISTS uq_transactions_senior_income_idempotency_key;
--   DROP INDEX IF EXISTS uq_transactions_drop_income_idempotency_key;
--   -- Do NOT drop idempotency_key — it is shared with dividend/admin-income.
-- =============================================================================
