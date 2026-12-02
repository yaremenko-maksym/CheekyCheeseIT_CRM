BEGIN TRANSACTION READ ONLY;

-- =============================================================================
-- transactions.period_month near the 2026-11 / 2026-12 cutoff (manager-role plan PR 4). READ ONLY.
-- =============================================================================
--
-- OWNER / MASTER-RUN ONLY, NEVER WIRED into deploy.yml or CI: the repo and its Action logs are
-- public, and the output is shared in the owner chat, never in a PR or a log.
--
-- RUN after the deploy that applied drizzle/manual/2026-12-02_transactions_period_month.sql
-- (and after `SELECT current_database();` confirms the database):
--   psql -v ON_ERROR_STOP=1 -f <this file>
--
-- The transaction is READ ONLY, so any write in it fails; the file ends with ROLLBACK.
-- Output: ids, types, statuses, dates and periods. No amount, no name, no email.
--
-- What to look for: a row whose stamped period differs from the Kyiv month of its tx_date is
-- expected for SALARY (salary_month), payout batch rows and company IOUs (the batch's latest
-- income / the source income). Any other mismatch, or a period the owner would book on the
-- other side of the cutoff, is a correction for an ADMIN edit (the edit crossing the cutoff
-- re-stamps the period), not for SQL.
--
-- Result sets:
--   1. Per type and stamped period: rows dated (Kyiv) 2026-11-25 .. 2026-12-07.
--   2. Those rows, one line each, with the tx_date month beside the stamped period.
--   3. Every row (any date) whose stamped period differs from its Kyiv tx_date month.
--   4. Rows still without a period (must be 0 after the backfill).
-- =============================================================================

-- 1. Near the cutoff, per type and stamped period.
SELECT type::text AS type,
       period_month,
       count(*) AS rows,
       count(*) FILTER (WHERE deleted_at IS NOT NULL) AS soft_deleted
  FROM transactions
 WHERE (tx_date AT TIME ZONE 'Europe/Kyiv')::date BETWEEN DATE '2026-11-25' AND DATE '2026-12-07'
 GROUP BY 1, 2
 ORDER BY 1, 2;

-- 2. Near the cutoff, one line per row.
SELECT id,
       type::text AS type,
       status::text AS status,
       to_char(tx_date AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM-DD HH24:MI') AS tx_date_kyiv,
       to_char(tx_date AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM') AS tx_date_month,
       period_month,
       salary_month,
       payout_request_id,
       deleted_at IS NOT NULL AS soft_deleted
  FROM transactions
 WHERE (tx_date AT TIME ZONE 'Europe/Kyiv')::date BETWEEN DATE '2026-11-25' AND DATE '2026-12-07'
 ORDER BY tx_date, id;

-- 3. Any date: stamped period differs from the Kyiv tx_date month.
SELECT id,
       type::text AS type,
       status::text AS status,
       to_char(tx_date AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM') AS tx_date_month,
       period_month,
       salary_month,
       payout_request_id,
       EXISTS (
         SELECT 1 FROM pending_obligations po
          WHERE po.source_transaction_id = t.id OR po.closing_transaction_id = t.id
       ) AS obligation_linked
  FROM transactions t
 WHERE period_month IS DISTINCT FROM to_char(tx_date AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM')
 ORDER BY period_month, tx_date, id;

-- 4. Rows without a period.
SELECT count(*) AS rows_without_period FROM transactions WHERE period_month IS NULL;

ROLLBACK;
