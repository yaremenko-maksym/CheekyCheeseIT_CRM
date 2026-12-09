-- =============================================================================
-- Former-partner migration — ROW-LEVEL REVIEW (standalone, READ-ONLY, no writes)
-- MANUAL / PRIVATE ONLY — DO NOT WIRE THIS FILE INTO deploy.yml OR ANY CI JOB.
-- manager-role plan PR 10 (spec §6.3-6.7)
-- =============================================================================
--
-- The row-level counterpart of `apps/api/src/scripts/migrate-former-partner.ts`, which prints
-- counts only. This file prints ids, project names and amounts, so it runs ONLY in a private
-- terminal session by an owner with prod DB access; its output never goes to a CI log, a chat
-- or an issue. It lives in `manual-private/` because it must never be wired (see the directory
-- note in `2026-08-12_admin_income_drop_backfill_detail.sql`).
--
-- No id is committed here: the user is a psql variable.
--
--   docker compose -f docker-compose.prod.yml exec -T postgres psql \
--     -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -v user_id=<user-id> \
--     < apps/api/drizzle/manual-private/2026-12-09_former_partner_migration_review.sql
--
-- Run it after the dry-run (expect: still ADMIN, sections 3-4 list what the run will snapshot)
-- and after the real run (expect: MANAGER, 2026-11-30, 50; section 4 empty).
-- =============================================================================

BEGIN TRANSACTION READ ONLY;

SELECT current_database() AS database;

-- 1. The user: role and adminUntil change together; managerSharePercent 50.
SELECT u.id, u.role, u.admin_until, u.manager_share_percent, u.archived_at IS NOT NULL AS archived
  FROM users u
 WHERE u.id = :'user_id';

-- 2. The projects: manager and the 50 % override.
SELECT p.id, p.name, p.manager_id = :'user_id' AS managed_by_user, p.manager_share_percent_override
  FROM projects p
 WHERE p.manager_id = :'user_id'
 ORDER BY p.name;

-- 3. Every new-period row carrying the user's manager snapshot (income, IOU, cash, expense, salary).
SELECT t.id, t.type, t.status, t.period_month, t.amount, t.currency,
       t.senior_share_percent, t.drop_share_percent,
       t.manager_share_percent, t.manager_share_percent_source,
       t.source_income_transaction_id, t.payout_request_id
  FROM transactions t
 WHERE t.manager_id = :'user_id'
   AND t.period_month > '2026-11'
   AND t.deleted_at IS NULL
 ORDER BY t.period_month, t.type, t.id;

-- 4. Stragglers: new-period rows on the projects still without a manager snapshot, or an income
--    still without its senior / drop cut. Expected EMPTY after the real run.
SELECT t.id, t.type, t.status, t.period_month, t.amount, t.currency,
       t.manager_id IS NULL AS no_manager,
       t.senior_share_percent IS NULL AS no_senior_cut,
       t.drop_share_percent IS NULL AS no_drop_cut
  FROM transactions t
  JOIN projects p ON p.id = t.project_id
 WHERE p.manager_id = :'user_id'
   AND t.period_month > '2026-11'
   AND t.deleted_at IS NULL
   AND t.source_income_transaction_id IS NULL
   AND NOT EXISTS (SELECT 1 FROM pending_obligations c WHERE c.closing_transaction_id = t.id)
   AND (
         (t.manager_id IS NULL
          AND (t.type IN ('SENIOR_INCOME', 'DROP_INCOME', 'ADMIN_INCOME')
               OR (t.type = 'EXPENSE' AND t.expense_scope = 'PROJECT')))
      OR (t.type IN ('SENIOR_INCOME', 'DROP_INCOME', 'ADMIN_INCOME')
          AND (t.senior_share_percent IS NULL OR t.drop_share_percent IS NULL))
       )
 ORDER BY t.period_month, t.id;

-- 5. Open payout requests mixing November and December income (spec §6.5): settle by hand.
SELECT pr.id, pr.status, pr.income_amount,
       count(*) FILTER (WHERE i.period_month <= '2026-11') AS november_incomes,
       count(*) FILTER (WHERE i.period_month > '2026-11') AS december_incomes
  FROM payout_requests pr
  JOIN transactions i ON i.payout_request_id = pr.id
 WHERE pr.status = 'PENDING'
   AND i.deleted_at IS NULL
   AND i.type IN ('SENIOR_INCOME', 'DROP_INCOME')
   AND NOT EXISTS (SELECT 1 FROM pending_obligations o WHERE o.source_transaction_id = i.id)
 GROUP BY pr.id, pr.status, pr.income_amount
HAVING bool_or(i.period_month <= '2026-11') AND bool_or(i.period_month > '2026-11')
 ORDER BY pr.id;

ROLLBACK;
