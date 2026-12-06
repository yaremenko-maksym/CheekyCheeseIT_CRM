BEGIN TRANSACTION READ ONLY;

-- =============================================================================
-- Retained-share IOUs the one-time close leaves, and kept shares already paid twice. READ ONLY.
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
-- A "payer IOU" is a company IOU (DROP_PENDING_PAYOUT / SENIOR_PENDING_PAYOUT, debtor COMPANY, not
-- soft-deleted, not RETAINED) whose creditor is the payer of its payout request, with no retained
-- sibling (the same predicate as the close file and `assertNotRetainedShareIou`).
--
-- Reasons:
--   PAID_TWICE       a payer IOU whose obligation is PAID: the kept share was paid with money too.
--   KEPT_MISMATCH    an open payer IOU on a payout request where the payer's IOUs do not add up to
--                    income_amount - payable_amount within one cent: the close file left it open.
--   PAYER_UNRESOLVED an open company IOU with no payout link (payout request deleted, or booked
--                    outside a payout): the payer is unknown, the settle gate fails open on it.
--
-- One result set, one line per row; reason_rows / reason_total_amount are the per-reason
-- aggregates (window sums, repeated on every line of that reason). Zero lines = nothing to decide.
-- =============================================================================

WITH payer_iou AS (
  SELECT po.id AS obligation_id,
         t.id AS transaction_id,
         pr.id AS payout_request_id,
         t.type,
         t.amount,
         po.currency,
         t.tx_date,
         t.created_at,
         pr.income_amount - pr.payable_amount AS kept_amount,
         po.status AS obligation_status,
         (po.status = 'PENDING' AND t.status = 'PENDING_PAYMENT') AS is_open
    FROM pending_obligations po
    JOIN transactions t ON t.id = po.source_transaction_id
    JOIN payout_requests pr ON pr.id = COALESCE(t.payout_request_id, po.payout_request_id)
   WHERE po.debtor_type = 'COMPANY'
     AND t.type IN ('DROP_PENDING_PAYOUT', 'SENIOR_PENDING_PAYOUT')
     AND t.deleted_at IS NULL
     AND t.funding_source IS DISTINCT FROM 'RETAINED'
     AND pr.senior_id = COALESCE(po.creditor_user_id, t.recipient_id, t.receiver_id)
     AND NOT EXISTS (
           SELECT 1
             FROM transactions s
            WHERE s.payout_request_id = pr.id
              AND s.type = t.type
              AND s.recipient_id = pr.senior_id
              AND s.funding_source = 'RETAINED'
              AND s.id <> t.id
              AND s.deleted_at IS NULL
              AND s.created_at = t.created_at)
), payout_total AS (
  SELECT payout_request_id, sum(amount) AS payer_iou_total
    FROM payer_iou
   WHERE obligation_status IN ('PENDING', 'PAID')
   GROUP BY payout_request_id
), listing AS (
SELECT 'PAID_TWICE' AS reason, i.obligation_id, i.transaction_id, i.payout_request_id, i.type,
       i.amount, i.currency, pt.payer_iou_total, i.kept_amount, i.tx_date, i.created_at
  FROM payer_iou i JOIN payout_total pt USING (payout_request_id)
 WHERE i.obligation_status = 'PAID'
UNION ALL
SELECT 'KEPT_MISMATCH', i.obligation_id, i.transaction_id, i.payout_request_id, i.type,
       i.amount, i.currency, pt.payer_iou_total, i.kept_amount, i.tx_date, i.created_at
  FROM payer_iou i JOIN payout_total pt USING (payout_request_id)
 WHERE i.is_open
   AND abs(pt.payer_iou_total - i.kept_amount) >= 0.01
UNION ALL
SELECT 'PAYER_UNRESOLVED', po.id, t.id, NULL::uuid, t.type,
       t.amount, po.currency, NULL::numeric, NULL::numeric, t.tx_date, t.created_at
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
       count(*) OVER (PARTITION BY reason) AS reason_rows,
       sum(amount) OVER (PARTITION BY reason) AS reason_total_amount,
       obligation_id, transaction_id, payout_request_id, type, amount, currency,
       payer_iou_total, kept_amount, tx_date, created_at
  FROM listing
 ORDER BY reason, created_at, obligation_id;

ROLLBACK;
