BEGIN TRANSACTION READ ONLY;

-- =============================================================================
-- Retained-share IOUs the one-time close leaves, and kept shares already paid with money. READ ONLY.
-- =============================================================================
--
-- Owner decision 2026-12-05 (A3), follow-up of #1594. OWNER / MASTER-RUN ONLY, NEVER WIRED into
-- deploy.yml or CI: the repo and its Action logs are public, and the output is shared in the owner
-- chat, never in a PR or a log. Recover / write off is decided per row by the owner; this file
-- never writes (the transaction is READ ONLY and ends with ROLLBACK).
--
-- RUN after `SELECT current_database();` confirms the database, before or after the deploy that
-- applied drizzle/manual/2026-12-06_retained_iou_close.sql (the rows are derived, not read from
-- that file's backup table):
--   psql -v ON_ERROR_STOP=1 -f <this file>
--
-- Output: ids, amounts, currency, dates and the reason. No name, no email.
--
-- "Payer IOU", "open", "money touched", the kept currency (USDT) and the close rule (owner
-- decision 2026-12-06: |IOU - kept| < 0.01, both directions, untouched USDT IOUs only) are defined
-- in the close file's header; the CTE below is the same predicate. A settled IOU is found in the
-- shape the real settle writes (`settleObligationInTx`, apps/api/src/finance/pending-settlement-tx.util.ts):
-- type flipped to PAYOUT_DROP / SENIOR_INCOME, transaction payout link reset to NULL (the
-- obligation keeps its own), obligation PAID.
--
-- Reasons:
--   PAID_TWICE           a payer IOU no longer open whose money was touched (settled, flipped):
--                        the payer kept the share (kept > 0) and was also paid it with money.
--   MONEY_TOUCHED        an open payer IOU the settle wrote on (e.g. settled, then reopened by the
--                        income-edit revert, or a PAID obligation beside the PENDING one): not closed.
--   CURRENCY_MISMATCH    an open, untouched payer IOU not in USDT (kept is USDT): not closed.
--   SIBLING_NOT_CLOSABLE an open, untouched USDT payer IOU whose payout request has another payer
--                        IOU that is money touched or in another currency: not closed.
--   KEPT_MISMATCH        an open, untouched USDT payer IOU on a payout request where the payer's IOUs
--                        do not add up to income_amount - payable_amount within one cent: not closed.
--   PAYER_UNRESOLVED     an open company IOU with no payout link (payout request deleted, or booked
--                        outside a payout): the payer is unknown, the settle gate fails open on it.
--
-- One result set, one line per transaction. payer_iou_total is the payout request's sum of open or
-- money-touched payer IOUs in that line's currency. reason_rows / reason_total_amount are window
-- aggregates per reason AND currency (never summed across currencies), repeated on every line of
-- that group. Zero lines = nothing to decide.
-- =============================================================================

WITH payer_iou AS (
  SELECT DISTINCT ON (t.id)
         po.id AS obligation_id,
         t.id AS transaction_id,
         pr.id AS payout_request_id,
         t.type,
         t.amount,
         t.currency,
         t.settled_amount,
         t.tx_date,
         t.created_at,
         pr.income_amount - pr.payable_amount AS kept_amount,
         (po.status = 'PENDING' AND t.status = 'PENDING_PAYMENT'
           AND t.type IN ('DROP_PENDING_PAYOUT', 'SENIOR_PENDING_PAYOUT')) AS is_open,
         (t.type IN ('PAYOUT_DROP', 'SENIOR_INCOME')
           OR t.funding_source IS NOT NULL
           OR COALESCE(t.settled_amount, 0) <> 0
           OR t.settled_currency IS NOT NULL
           OR EXISTS (SELECT 1 FROM pending_obligations p2
                       WHERE p2.source_transaction_id = t.id AND p2.status = 'PAID')) AS money_touched,
         (t.currency = 'USDT' AND po.currency = 'USDT') AS in_kept_currency
    FROM pending_obligations po
    JOIN transactions t ON t.id = po.source_transaction_id
    JOIN payout_requests pr ON pr.id = COALESCE(t.payout_request_id, po.payout_request_id)
   WHERE po.debtor_type = 'COMPANY'
     AND t.type IN ('DROP_PENDING_PAYOUT', 'SENIOR_PENDING_PAYOUT', 'PAYOUT_DROP', 'SENIOR_INCOME')
     AND t.deleted_at IS NULL
     AND t.funding_source IS DISTINCT FROM 'RETAINED'
     AND pr.senior_id = COALESCE(po.creditor_user_id, t.recipient_id, t.receiver_id)
     AND NOT EXISTS (
           SELECT 1
             FROM transactions s
            WHERE s.payout_request_id = pr.id
              AND s.type::text = CASE t.type::text
                                   WHEN 'PAYOUT_DROP' THEN 'DROP_PENDING_PAYOUT'
                                   WHEN 'SENIOR_INCOME' THEN 'SENIOR_PENDING_PAYOUT'
                                   ELSE t.type::text END
              AND s.recipient_id = pr.senior_id
              AND s.funding_source = 'RETAINED'
              AND s.id <> t.id
              AND s.deleted_at IS NULL
              AND s.created_at = t.created_at)
   ORDER BY t.id, (po.status = 'PENDING') DESC, po.id
), payout_check AS (
  SELECT payout_request_id,
         bool_and(is_open AND NOT money_touched AND in_kept_currency) AS all_clean,
         abs(sum(amount) - min(kept_amount)) < 0.01 AS kept_matches
    FROM payer_iou
   WHERE is_open OR money_touched
   GROUP BY payout_request_id
), payout_total AS (
  SELECT payout_request_id, currency, sum(amount) AS payer_iou_total
    FROM payer_iou
   WHERE is_open OR money_touched
   GROUP BY payout_request_id, currency
), classified AS (
  SELECT CASE WHEN NOT i.is_open THEN 'PAID_TWICE'
              WHEN i.money_touched THEN 'MONEY_TOUCHED'
              WHEN NOT i.in_kept_currency THEN 'CURRENCY_MISMATCH'
              WHEN NOT c.all_clean THEN 'SIBLING_NOT_CLOSABLE'
              WHEN NOT c.kept_matches THEN 'KEPT_MISMATCH'
              ELSE NULL END AS reason,
         i.*, pt.payer_iou_total
    FROM payer_iou i
    JOIN payout_check c USING (payout_request_id)
    JOIN payout_total pt USING (payout_request_id, currency)
   WHERE i.is_open OR (i.money_touched AND i.kept_amount > 0)
), listing AS (
SELECT reason, obligation_id, transaction_id, payout_request_id, type, amount, currency,
       settled_amount, payer_iou_total, kept_amount, tx_date, created_at
  FROM classified
 WHERE reason IS NOT NULL
UNION ALL
SELECT 'PAYER_UNRESOLVED', po.id, t.id, NULL::uuid, t.type, t.amount, t.currency,
       t.settled_amount, NULL::numeric, NULL::numeric, t.tx_date, t.created_at
  FROM pending_obligations po
  JOIN transactions t ON t.id = po.source_transaction_id
 WHERE po.debtor_type = 'COMPANY'
   AND po.status = 'PENDING'
   AND t.status = 'PENDING_PAYMENT'
   AND t.type IN ('DROP_PENDING_PAYOUT', 'SENIOR_PENDING_PAYOUT')
   AND t.deleted_at IS NULL
   AND t.funding_source IS DISTINCT FROM 'RETAINED'
   AND NOT EXISTS (SELECT 1 FROM payout_requests pr
                    WHERE pr.id = COALESCE(t.payout_request_id, po.payout_request_id))
)
SELECT reason,
       count(*) OVER (PARTITION BY reason, currency) AS reason_rows,
       sum(amount) OVER (PARTITION BY reason, currency) AS reason_total_amount,
       obligation_id, transaction_id, payout_request_id, type, amount, currency,
       settled_amount, payer_iou_total, kept_amount, tx_date, created_at
  FROM listing
 ORDER BY reason, currency, created_at, obligation_id;

ROLLBACK;
