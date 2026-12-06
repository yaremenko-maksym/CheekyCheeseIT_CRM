-- =============================================================================
-- Backup table (and run marker) of the one-time retained-share IOU close — PREPARE
-- =============================================================================
--
-- Owner decision 2026-12-05 (A3), follow-up of #1594. Creates the empty table the data-fix
-- drizzle/manual/2026-12-06_retained_iou_close.sql writes into. Split out of that file because the
-- data-fix runs AFTER the container swap, and every relation must exist before
-- 2026-10-18_db_grants.sql (check-prod-ddl-wiring.py GRANTS-AFTER-CREATORS). Same shape as the
-- multipart-salary prepare / activate pair.
--
-- Privilege class E (privilege-classes.ts): kept, never dropped by a deploy, no grant to the app
-- role. It holds ids and the prior funding_source only: no name, no amount.
--
-- ORDER: before the grants file; no dependency on any other file. One transaction:
--   psql -v ON_ERROR_STOP=1 --single-transaction < 2026-12-06_retained_iou_close_backup.sql
-- Idempotent: CREATE TABLE IF NOT EXISTS; a replay changes nothing. It never writes the run marker
-- (the table comment); only the data-fix does.
-- =============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public._retained_iou_close_backup_20261206 (
  obligation_id uuid PRIMARY KEY,
  transaction_id uuid NOT NULL UNIQUE,
  prior_funding_source text,
  closed_at timestamptz NOT NULL DEFAULT now()
);
