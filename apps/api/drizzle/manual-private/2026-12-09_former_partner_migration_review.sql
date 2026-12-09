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
-- No id is committed here: the user and the 4 projects are psql variables. Copy the file to the
-- host first (runbook), then:
--
--   docker compose -f docker-compose.prod.yml exec -T postgres psql \
--     -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 \
--     -v user_id=<user-id> -v p1=<project-id> -v p2=<project-id> -v p3=<project-id> -v p4=<project-id> \
--     < /root/pm10/2026-12-09_former_partner_migration_review.sql
--
-- Sections are labelled [pre-run], [post-run] or [both]:
--   pre-run  (after the dry-run, before the real run): still ADMIN; section 3 lists every row the
--            run fills (selected by the NULL snapshot columns, not by a manager it does not have yet).
--   post-run (after the real run): MANAGER, 2026-11-30, 50; section 4 is EMPTY; section 5 lists
--            the user's rows.
-- =============================================================================

BEGIN TRANSACTION READ ONLY;

SELECT current_database() AS database;

-- 1. [both] The user: pre-run ADMIN; post-run MANAGER, admin_until 2026-11-30, manager share 50.
SELECT u.id, u.role, u.admin_until, u.manager_share_percent, u.archived_at IS NOT NULL AS archived
  FROM users u
 WHERE u.id = :'user_id';

-- 2. [both] The 4 projects: pre-run no manager; post-run managed by the user, override 50.
SELECT p.id, p.name, p.manager_id IS NULL AS no_manager, p.manager_id = :'user_id' AS managed_by_user,
       p.manager_share_percent_override
  FROM projects p
 WHERE p.id IN (:'p1', :'p2', :'p3', :'p4')
 ORDER BY p.name;

-- 3. [pre-run] Every new-period row the run fills, by what is still NULL:
--    manager — an income / project expense on one of the 4 projects or on a project whose manager
--              is an active MANAGER, and every SALARY (its junior attribution may still find no manager);
--    cut     — an income on ANY project without its senior / drop cut;
--    cash    — a per-income IOU / settled row whose income is or will be stamped;
--    batch   — a batch-sized cash row of an all-December payout request (stamped when its incomes
--              agree on one manager and one share, else listed in section 6).
--    Pre-run this section labels EVERY row of an all-December request `batch`, including the rows
--    of requests whose incomes are unmanaged or disagree on the manager / share, which the run will
--    NOT stamp: those requests show up in section 6 only post-run (and in the details file).
WITH bm AS (
  SELECT i.payout_request_id AS request_id,
         bool_and(i.period_month > '2026-11') AS all_after_cutoff
    FROM transactions i
   WHERE i.payout_request_id IS NOT NULL
     AND i.deleted_at IS NULL
     AND i.type IN ('SENIOR_INCOME', 'DROP_INCOME')
     AND NOT EXISTS (SELECT 1 FROM pending_obligations o WHERE o.source_transaction_id = i.id)
   GROUP BY i.payout_request_id
)
SELECT t.id, t.type, t.status, t.period_month, t.amount, t.currency, t.project_id,
       CASE
         WHEN t.source_income_transaction_id IS NOT NULL THEN 'cash'
         WHEN b.request_id IS NOT NULL THEN 'batch'
         WHEN t.manager_id IS NULL
              AND (t.type = 'SALARY' OR pm.id IS NOT NULL
                   OR p.id IN (:'p1', :'p2', :'p3', :'p4'))
           THEN 'manager'
         ELSE 'cut'
       END AS fills,
       t.senior_share_percent IS NULL AS no_senior_cut,
       t.drop_share_percent IS NULL AS no_drop_cut
  FROM transactions t
  LEFT JOIN projects p ON p.id = t.project_id
  LEFT JOIN users pm ON pm.id = p.manager_id AND pm.role = 'MANAGER' AND pm.archived_at IS NULL
  LEFT JOIN transactions i ON i.id = t.source_income_transaction_id
  LEFT JOIN projects ip ON ip.id = i.project_id
  LEFT JOIN users ipm ON ipm.id = ip.manager_id AND ipm.role = 'MANAGER' AND ipm.archived_at IS NULL
  LEFT JOIN bm b
    ON b.all_after_cutoff
   AND t.manager_id IS NULL
   AND t.source_income_transaction_id IS NULL
   AND (t.type IN ('PAYOUT', 'PAYOUT_CONFIRMED')
        OR (t.type IN ('SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT', 'SENIOR_INCOME', 'PAYOUT_DROP')
            AND EXISTS (SELECT 1 FROM pending_obligations o WHERE o.source_transaction_id = t.id)))
   AND b.request_id = coalesce(
         t.payout_request_id,
         (SELECT o.payout_request_id FROM pending_obligations o
           WHERE o.source_transaction_id = t.id LIMIT 1))
 WHERE t.period_month > '2026-11'
   AND t.deleted_at IS NULL
   AND (
         b.request_id IS NOT NULL
      OR (t.source_income_transaction_id IS NULL AND t.manager_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM pending_obligations c WHERE c.closing_transaction_id = t.id)
          AND (t.type = 'SALARY'
               OR ((t.type IN ('SENIOR_INCOME', 'DROP_INCOME', 'ADMIN_INCOME')
                    OR (t.type = 'EXPENSE' AND t.expense_scope = 'PROJECT'))
                   AND (pm.id IS NOT NULL OR p.id IN (:'p1', :'p2', :'p3', :'p4')))))
      OR (t.source_income_transaction_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM pending_obligations c WHERE c.closing_transaction_id = t.id)
          AND t.type IN ('SENIOR_INCOME', 'DROP_INCOME', 'ADMIN_INCOME')
          AND (t.senior_share_percent IS NULL OR t.drop_share_percent IS NULL))
      OR (t.source_income_transaction_id IS NOT NULL
          AND t.manager_id IS NULL
          AND i.deleted_at IS NULL
          AND t.type IN ('SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT', 'SENIOR_INCOME', 'PAYOUT_DROP')
          AND EXISTS (SELECT 1 FROM pending_obligations o WHERE o.source_transaction_id = t.id)
          AND (i.manager_id IS NOT NULL OR ipm.id IS NOT NULL
               OR ip.id IN (:'p1', :'p2', :'p3', :'p4')))
       )
 ORDER BY fills, t.period_month, t.id;

-- 4. [post-run] Stragglers on EVERY project the run fills. Expected EMPTY after the real run.
--    It mirrors the run's own predicates: an income / project expense with no manager snapshot on
--    a project whose manager is an active MANAGER; an income on any project without its senior /
--    drop cut; a cash row whose income has a manager and it has not; a batch-sized cash row of an
--    agreeing batch. A row the run deliberately skips (a project without an active MANAGER, a
--    SALARY no junior attribution reaches, a batch listed in section 6) is not a straggler and is
--    not listed. No psql variable.
WITH bm AS (
  SELECT i.payout_request_id AS request_id,
         bool_and(i.period_month > '2026-11') AS all_after_cutoff,
         bool_or(i.manager_id IS NULL) AS has_unmanaged,
         count(DISTINCT i.manager_id) AS managers,
         count(DISTINCT coalesce(i.manager_share_percent::text, '-') || '|' ||
                        coalesce(i.manager_share_percent_source, '-')) AS shares
    FROM transactions i
   WHERE i.payout_request_id IS NOT NULL
     AND i.deleted_at IS NULL
     AND i.type IN ('SENIOR_INCOME', 'DROP_INCOME')
     AND NOT EXISTS (SELECT 1 FROM pending_obligations o WHERE o.source_transaction_id = i.id)
   GROUP BY i.payout_request_id
)
SELECT t.id, t.type, t.status, t.period_month, t.amount, t.currency,
       CASE
         WHEN t.source_income_transaction_id IS NOT NULL THEN 'cash'
         WHEN t.type IN ('PAYOUT', 'PAYOUT_CONFIRMED') OR b.request_id IS NOT NULL THEN 'batch'
         WHEN t.manager_id IS NULL AND pm.id IS NOT NULL THEN 'no_manager'
         ELSE 'no_cut'
       END AS straggler
  FROM transactions t
  LEFT JOIN projects p ON p.id = t.project_id
  LEFT JOIN users pm ON pm.id = p.manager_id AND pm.role = 'MANAGER' AND pm.archived_at IS NULL
  LEFT JOIN transactions i ON i.id = t.source_income_transaction_id
  LEFT JOIN bm b
    ON t.source_income_transaction_id IS NULL
   AND (t.type IN ('PAYOUT', 'PAYOUT_CONFIRMED')
        OR (t.type IN ('SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT', 'SENIOR_INCOME', 'PAYOUT_DROP')
            AND EXISTS (SELECT 1 FROM pending_obligations o WHERE o.source_transaction_id = t.id)))
   AND b.request_id = coalesce(
         t.payout_request_id,
         (SELECT o.payout_request_id FROM pending_obligations o
           WHERE o.source_transaction_id = t.id LIMIT 1))
 WHERE t.period_month > '2026-11'
   AND t.deleted_at IS NULL
   AND (
         (t.source_income_transaction_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM pending_obligations c WHERE c.closing_transaction_id = t.id)
          AND t.manager_id IS NULL
          AND pm.id IS NOT NULL
          AND (t.type IN ('SENIOR_INCOME', 'DROP_INCOME', 'ADMIN_INCOME')
               OR (t.type = 'EXPENSE' AND t.expense_scope = 'PROJECT')))
      OR (t.source_income_transaction_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM pending_obligations c WHERE c.closing_transaction_id = t.id)
          AND t.type IN ('SENIOR_INCOME', 'DROP_INCOME', 'ADMIN_INCOME')
          AND (t.senior_share_percent IS NULL OR t.drop_share_percent IS NULL))
      OR (t.source_income_transaction_id IS NOT NULL
          AND t.manager_id IS NULL
          AND i.deleted_at IS NULL
          AND i.manager_id IS NOT NULL
          AND t.type IN ('SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT', 'SENIOR_INCOME', 'PAYOUT_DROP')
          AND EXISTS (SELECT 1 FROM pending_obligations o WHERE o.source_transaction_id = t.id))
      OR (t.manager_id IS NULL
          AND b.all_after_cutoff
          AND b.managers = 1 AND NOT b.has_unmanaged AND b.shares = 1)
       )
 ORDER BY straggler, t.period_month, t.id;

-- 5. [post-run] Every new-period row carrying the user's manager snapshot.
SELECT t.id, t.type, t.status, t.period_month, t.amount, t.currency,
       t.senior_share_percent, t.drop_share_percent,
       t.manager_share_percent, t.manager_share_percent_source,
       t.source_income_transaction_id, t.payout_request_id
  FROM transactions t
 WHERE t.manager_id = :'user_id'
   AND t.period_month > '2026-11'
   AND t.deleted_at IS NULL
 ORDER BY t.period_month, t.type, t.id;

-- 6. [both] Payout requests the run lists for settling by hand (spec §6.5): `mixed` = an open
--    request with November and December income; `manager` / `share` = all December, but the
--    incomes disagree on the manager / the share, so no batch cash row is stamped. Pre-run the
--    December incomes have no manager yet, so the conflicts show only post-run. A superset of the
--    details file: it also lists a disagreeing request with no unstamped cash row.
SELECT pr.id, pr.status, pr.income_amount,
       count(*) FILTER (WHERE i.period_month <= '2026-11') AS november_incomes,
       count(*) FILTER (WHERE i.period_month > '2026-11') AS december_incomes,
       CASE
         WHEN bool_or(i.period_month <= '2026-11') THEN 'mixed'
         WHEN count(DISTINCT i.manager_id) > 1 OR bool_or(i.manager_id IS NULL) THEN 'manager'
         ELSE 'share'
       END AS kind
  FROM payout_requests pr
  JOIN transactions i ON i.payout_request_id = pr.id
 WHERE i.deleted_at IS NULL
   AND i.type IN ('SENIOR_INCOME', 'DROP_INCOME')
   AND NOT EXISTS (SELECT 1 FROM pending_obligations o WHERE o.source_transaction_id = i.id)
 GROUP BY pr.id, pr.status, pr.income_amount
HAVING (pr.status = 'PENDING'
        AND bool_or(i.period_month <= '2026-11') AND bool_or(i.period_month > '2026-11'))
    OR (bool_and(i.period_month > '2026-11')
        AND count(DISTINCT i.manager_id) > 0
        AND (count(DISTINCT i.manager_id) > 1 OR bool_or(i.manager_id IS NULL)
             OR count(DISTINCT coalesce(i.manager_share_percent::text, '-') || '|' ||
                               coalesce(i.manager_share_percent_source, '-')) <> 1))
 ORDER BY kind, pr.id;

ROLLBACK;
