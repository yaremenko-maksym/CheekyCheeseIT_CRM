-- =============================================================================
-- job_collection_runs.quarantined (backlog 471)
-- =============================================================================
--
-- APPLY:
--   psql -v ON_ERROR_STOP=1 --single-transaction < <this file>
--
-- ORDER
--   After 2026-10-17_job_opportunities_store.sql (it creates the table and the three CHECKs this
--   file rebuilds). Before the container swap: the API of this change names `quarantined` in the
--   run ledger's terminal UPDATE, so a new API on an old schema fails every run finish. The old API
--   on the new schema is fine: it never writes the column, which then stays at its default 0.
--
-- WHAT
--   One `integer NOT NULL DEFAULT 0` column: items a run read that the identity / observation
--   seam quarantined. A quarantined item counts in `received` AND in `quarantined`, never in
--   `invalid`, so an all-quarantined board stores received = N, quarantined = N (not received = 0,
--   an empty feed) and does not read as SCHEMA_DRIFT. Three CHECKs are rebuilt with the new term:
--     ck_job_collection_runs_counts_nonneg          + quarantined >= 0
--     ck_job_collection_runs_dispositions_bounded   + quarantined in the bounded sum
--     ck_job_collection_runs_succeeded_complete     + quarantined in the SUCCEEDED identity
--   Every existing row satisfies the new CHECKs: `quarantined` is 0 on it (the column default), so
--   each new sum equals the old one. Expand-only: nothing is dropped but the three CHECKs, each
--   re-added in the same transaction.
--
-- IDEMPOTENT
--   `ADD COLUMN IF NOT EXISTS`; each CHECK is `DROP CONSTRAINT IF EXISTS` then `ADD CONSTRAINT`
--   inside the one transaction, so the replay on every later deploy ends in the same catalog. Each
--   ADD CONSTRAINT revalidates the table under the ACCESS EXCLUSIVE lock, bounded by lock_timeout.
--
-- ROLLBACK
--   Re-add the three CHECKs without the `quarantined` term (the 2026-10-17 definitions), then
--   ALTER TABLE job_collection_runs DROP COLUMN IF EXISTS quarantined;
--   (only after the API is rolled back below this change; a row with quarantined > 0 would fail
--   the old SUCCEEDED CHECK, so the old CHECKs go back only once no such row exists)
-- =============================================================================

-- A busy `job_collection_runs` must fail this deploy step loud, never queue every run write
-- behind the DDL lock (the deploy applies the file with --single-transaction).
SET LOCAL lock_timeout = '10s';

ALTER TABLE job_collection_runs ADD COLUMN IF NOT EXISTS quarantined integer DEFAULT 0 NOT NULL;

ALTER TABLE job_collection_runs DROP CONSTRAINT IF EXISTS ck_job_collection_runs_counts_nonneg;
ALTER TABLE job_collection_runs ADD CONSTRAINT ck_job_collection_runs_counts_nonneg CHECK ("job_collection_runs"."received" >= 0 AND "job_collection_runs"."created" >= 0 AND "job_collection_runs"."revised" >= 0 AND "job_collection_runs"."unchanged" >= 0 AND "job_collection_runs"."duplicates" >= 0 AND "job_collection_runs"."invalid" >= 0 AND "job_collection_runs"."quarantined" >= 0 AND "job_collection_runs"."persistence_errors" >= 0);

ALTER TABLE job_collection_runs DROP CONSTRAINT IF EXISTS ck_job_collection_runs_dispositions_bounded;
ALTER TABLE job_collection_runs ADD CONSTRAINT ck_job_collection_runs_dispositions_bounded CHECK ("job_collection_runs"."created" + "job_collection_runs"."revised" + "job_collection_runs"."unchanged" + "job_collection_runs"."duplicates" + "job_collection_runs"."invalid" + "job_collection_runs"."quarantined" + "job_collection_runs"."persistence_errors" <= "job_collection_runs"."received");

ALTER TABLE job_collection_runs DROP CONSTRAINT IF EXISTS ck_job_collection_runs_succeeded_complete;
ALTER TABLE job_collection_runs ADD CONSTRAINT ck_job_collection_runs_succeeded_complete CHECK ("job_collection_runs"."outcome" <> 'SUCCEEDED' OR ("job_collection_runs"."persistence_errors" = 0 AND "job_collection_runs"."created" + "job_collection_runs"."revised" + "job_collection_runs"."unchanged" + "job_collection_runs"."duplicates" + "job_collection_runs"."invalid" + "job_collection_runs"."quarantined" = "job_collection_runs"."received"));
