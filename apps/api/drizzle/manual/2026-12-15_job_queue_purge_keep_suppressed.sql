-- =============================================================================
-- job_queue_actions — the two-year purge keeps SUPPRESSED rows (backlog 353),
-- STAGED expand-only DDL, NOT wired into the deploy
-- =============================================================================
--
-- WHY THIS FILE EXISTS
-- --------------------
-- A SUPPRESSED row is the only record that a queue item was suppressed, and there is no
-- un-suppress route. The two-year purge `crm_retention_purge_job_queue_actions()` deletes
-- every row older than two years regardless of kind, so after two years a suppressed item
-- would silently become eligible again. Owner decision 2026-12-15 (backlog 353): the purge
-- keeps rows whose kind is SUPPRESSED. Every other kind keeps the two-year horizon.
--
-- WHAT IT DOES — ONE TRANSACTION, EXPAND-ONLY
-- -------------------------------------------
--   `CREATE OR REPLACE FUNCTION` with a body identical to the one in
--   `2026-10-18_job_queue_append_only_triggers.sql` except for ONE added conjunct,
--   `AND kind <> 'SUPPRESSED'`. Same signature, same SECURITY DEFINER, same pinned
--   `SET search_path = pg_catalog, public, pg_temp`, then the same three ADR §3 conditions
--   re-applied by name: OWNER TO crm_retention_owner, REVOKE ALL FROM PUBLIC, GRANT EXECUTE
--   TO crm_app. No DROP of anything, no data change, no new caller. Idempotent: a second
--   apply replaces the function with itself. The function only ever deletes LESS than
--   before, so the append-only trigger (which refuses deletes inside two years) still
--   permits every delete it attempts.
--
-- WHY IT IS STAGED, AND WHAT PROMOTING IT REQUIRES
-- ------------------------------------------------
--   1. The function is NOT inert: `JobQueueActionRetentionCronService` calls it daily. The
--      new body takes effect on the first call after this file is applied.
--   2. `2026-10-18_job_queue_append_only_triggers.sql` is re-applied on EVERY deploy and
--      carries the OLD body. Applied on its own, this file is reverted by the next deploy.
--   3. `2026-10-18_job_queue_append_only_check.sql` pins `md5(pg_get_functiondef(...))` of
--      this function. The new body has a different md5, so after this file the catalog
--      check fails the deploy until the pin is updated.
--   Promotion (owner / DevOps, one PR): copy the body below into the triggers file
--   (byte-identical), re-pin the md5 in the check file and `PINNED_PURGE_MD5` in
--   `job-queue-purge-keep-suppressed.integration.spec.ts`, and wire this file into the deploy
--   (deploy.yml hard-required list + scp step, deploy-stack-on-vps.sh, runbook §9) — or
--   drop this file once the triggers file carries the new body. Until then it is listed in
--   `KNOWN_NOT_WIRED` of `scripts/devops/check-prod-ddl-wiring.py`.
--
-- HOW TO APPLY (only together with the promotion above)
-- ------------
--   docker compose -f docker-compose.prod.yml exec -T postgres psql \
--     -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 \
--     < apps/api/drizzle/manual/2026-12-15_job_queue_purge_keep_suppressed.sql
-- =============================================================================

BEGIN;

-- Same bound and reasoning as the triggers file: nothing should hold a lock on a function
-- this file replaces, so any wait at all is a reason to stop.
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.crm_retention_purge_job_queue_actions()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  purged bigint;
BEGIN
  -- Two years, uniform across every event kind (owner, 2026-10-17; legal memo §6.2).
  -- The SAME interval is written in job_queue_actions_append_only(), which refuses
  -- any delete this function could attempt outside it. Change one, change both.
  -- SUPPRESSED rows are never purged (owner, 2026-12-15; backlog 353): they are the
  -- only record of a suppression and there is no un-suppress route.
  DELETE FROM job_queue_actions
   WHERE created_at <= now() - interval '2 years'
     AND kind <> 'SUPPRESSED';
  GET DIAGNOSTICS purged = ROW_COUNT;

  IF purged > 0 THEN
    RAISE LOG 'crm_retention: purged % expired job_queue_actions row(s)', purged;
  END IF;

  RETURN purged;
END
$fn$;

ALTER FUNCTION public.crm_retention_purge_job_queue_actions() OWNER TO crm_retention_owner;
REVOKE ALL ON FUNCTION public.crm_retention_purge_job_queue_actions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.crm_retention_purge_job_queue_actions() TO crm_app;

COMMIT;
