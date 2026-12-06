-- =============================================================================
-- Close the OPEN company IOUs booked before #1594 for a share the payer already kept — ONE-TIME DATA-FIX
-- =============================================================================
--
-- Owner decision 2026-12-05 (A3), follow-up of #1594. A drop-project payer keeps its own share
-- before it transfers the rest (`createPayoutRequest`: kept = income_amount - payable_amount), yet
-- the payout cascade booked a company IOU for that same share. Since #1594 such an IOU is booked
-- settled-by-retention: transaction PAID with funding_source 'RETAINED', obligation CANCELLED. IOUs
-- booked BEFORE #1594 are still open: the settle gate refuses them
-- (FINANCE_OBLIGATION_RETAINED_SHARE_NOT_PAYABLE) but display and totals count them as owed. This
-- file gives each of them the shape a new row gets.
--
-- WHICH ROWS (mirrors `assertNotRetainedShareIou` in apps/api/src/finance/retained-share.util.ts):
--   - a company IOU: type DROP_PENDING_PAYOUT / SENIOR_PENDING_PAYOUT, debtor COMPANY, not
--     soft-deleted, not already RETAINED, transaction PENDING_PAYMENT and obligation PENDING;
--   - payout link = the IOU row's, then the obligation's own copy; creditor = the obligation's,
--     then the IOU row's recipient / receiver; the payer of that payout request is the creditor;
--   - NO retained sibling: an open IOU next to a RETAINED row of the same payout request, type and
--     recipient with an equal created_at is the payable remainder of a split (SO-2). Skipped.
--   - the payer's kept amount equals the IOU within one cent. Compared per payout request, as the
--     runtime does per batch: the sum of the payer's non-retained IOUs on that payout request
--     (obligation PENDING or PAID) against income_amount - payable_amount, |difference| < 0.01.
--     A payout request that fails the check keeps ALL its open IOUs as they are; the read-only
--     listing (drizzle/manual-private/2026-12-06_retained_iou_listing.sql) shows them.
--   An IOU without a payout link (payer unknown) is never touched; it is counted and listed.
--
-- RUN AFTER the #1594 API is live (deploy-stack-on-vps.sh applies it after the container swap):
-- the new API never books an open IOU to the payer without a retained sibling, so nothing this file
-- selects can be created again. Apply line:
--   psql -v ON_ERROR_STOP=1 --single-transaction < 2026-12-06_retained_iou_close.sql
--
-- SAFETY
--   - The whole file is ONE DO block: one transaction under any invocation (psql -f, psql
--     --single-transaction, node-pg). lock_timeout 5s: a lock held by the live API fails the step
--     (55P03) instead of queueing; nothing is written, retry the deploy.
--   - Fail-loud: RAISE EXCEPTION (everything rolls back) unless the rows updated in
--     pending_obligations and in transactions both equal the selected set, and the selected set plus
--     the kept mismatches equals the candidates.
--   - Runs once: the backup table below is the marker. If it exists, the file prints one NOTICE and
--     changes nothing (a second run is not an error).
--   - Output is aggregate counts only (the deploy log is public): no ids, no amounts, no names.
--
-- Expected deploy-log lines (first run, then every later run):
--   NOTICE:  retained iou close: prior_run=false
--   NOTICE:  retained iou close: candidates=<n> closed=<n> left_kept_mismatch=<n> open_payer_unresolved=<n>
--   NOTICE:  retained iou close: prior_run=true; already applied, skipped (closable_now=0)
--
-- RECOVERY: public._retained_iou_close_backup_20261206 keeps every closed obligation id, its IOU
-- transaction id and the funding_source it had. It is never dropped by this file (privilege
-- class E). ROLLBACK (only rows still in the shape this file wrote):
--   UPDATE public.pending_obligations o SET status = 'PENDING', updated_at = now()
--     FROM public._retained_iou_close_backup_20261206 b
--    WHERE o.id = b.obligation_id AND o.status = 'CANCELLED';
--   UPDATE public.transactions t
--      SET status = 'PENDING_PAYMENT', funding_source = b.prior_funding_source, updated_at = now()
--     FROM public._retained_iou_close_backup_20261206 b
--    WHERE t.id = b.transaction_id AND t.status = 'PAID' AND t.funding_source = 'RETAINED';
-- De-wire this file's deploy step BEFORE the rollback; the backup table (the marker) stays, so a
-- wired file would only print "already applied".
-- =============================================================================

DO $$
DECLARE
  prior_run boolean := to_regclass('public._retained_iou_close_backup_20261206') IS NOT NULL;
  n_candidates bigint;
  n_selected bigint;
  n_mismatch bigint;
  n_unresolved bigint;
  n_obligations bigint;
  n_transactions bigint;
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);

  -- Every company IOU whose payer is its creditor and that is not the remainder of a split.
  CREATE TEMP TABLE riou_payer_iou ON COMMIT DROP AS
  SELECT po.id AS obligation_id,
         t.id AS transaction_id,
         t.funding_source AS prior_funding_source,
         pr.id AS payout_request_id,
         t.amount,
         pr.income_amount - pr.payable_amount AS kept_amount,
         (po.status = 'PENDING' AND t.status = 'PENDING_PAYMENT') AS is_open,
         po.status AS obligation_status
    FROM public.pending_obligations po
    JOIN public.transactions t ON t.id = po.source_transaction_id
    JOIN public.payout_requests pr ON pr.id = COALESCE(t.payout_request_id, po.payout_request_id)
   WHERE po.debtor_type = 'COMPANY'
     AND t.type IN ('DROP_PENDING_PAYOUT', 'SENIOR_PENDING_PAYOUT')
     AND t.deleted_at IS NULL
     AND t.funding_source IS DISTINCT FROM 'RETAINED'
     AND pr.senior_id = COALESCE(po.creditor_user_id, t.recipient_id, t.receiver_id)
     AND NOT EXISTS (
           SELECT 1
             FROM public.transactions s
            WHERE s.payout_request_id = pr.id
              AND s.type = t.type
              AND s.recipient_id = pr.senior_id
              AND s.funding_source = 'RETAINED'
              AND s.id <> t.id
              AND s.deleted_at IS NULL
              AND s.created_at = t.created_at);

  SELECT count(*) INTO n_candidates FROM riou_payer_iou WHERE is_open;

  -- Open IOUs whose payer cannot be resolved (no payout link): never touched, counted only.
  SELECT count(*) INTO n_unresolved
    FROM public.pending_obligations po
    JOIN public.transactions t ON t.id = po.source_transaction_id
   WHERE po.debtor_type = 'COMPANY'
     AND po.status = 'PENDING'
     AND t.status = 'PENDING_PAYMENT'
     AND t.type IN ('DROP_PENDING_PAYOUT', 'SENIOR_PENDING_PAYOUT')
     AND t.deleted_at IS NULL
     AND t.funding_source IS DISTINCT FROM 'RETAINED'
     AND NOT EXISTS (SELECT 1 FROM public.payout_requests pr
                      WHERE pr.id = COALESCE(t.payout_request_id, po.payout_request_id));

  -- Payout requests where the payer's IOUs add up to what the payer kept, within one cent.
  CREATE TEMP TABLE riou_kept_match ON COMMIT DROP AS
  SELECT payout_request_id
    FROM riou_payer_iou
   WHERE obligation_status IN ('PENDING', 'PAID')
   GROUP BY payout_request_id, kept_amount
  HAVING abs(sum(amount) - kept_amount) < 0.01;

  IF prior_run THEN
    SELECT count(*) INTO n_selected
      FROM riou_payer_iou i JOIN riou_kept_match m USING (payout_request_id)
     WHERE i.is_open;
    RAISE NOTICE 'retained iou close: prior_run=true; already applied, skipped (closable_now=%)', n_selected;
    RETURN;
  END IF;
  RAISE NOTICE 'retained iou close: prior_run=false';

  CREATE TABLE public._retained_iou_close_backup_20261206 (
    obligation_id uuid PRIMARY KEY,
    transaction_id uuid NOT NULL UNIQUE,
    prior_funding_source text,
    closed_at timestamptz NOT NULL DEFAULT now()
  );

  INSERT INTO public._retained_iou_close_backup_20261206 (obligation_id, transaction_id, prior_funding_source)
  SELECT i.obligation_id, i.transaction_id, i.prior_funding_source
    FROM riou_payer_iou i JOIN riou_kept_match m USING (payout_request_id)
   WHERE i.is_open;
  GET DIAGNOSTICS n_selected = ROW_COUNT;

  SELECT count(*) INTO n_mismatch
    FROM riou_payer_iou i
   WHERE i.is_open
     AND NOT EXISTS (SELECT 1 FROM riou_kept_match m WHERE m.payout_request_id = i.payout_request_id);

  UPDATE public.pending_obligations o
     SET status = 'CANCELLED', updated_at = now()
    FROM public._retained_iou_close_backup_20261206 b
   WHERE o.id = b.obligation_id AND o.status = 'PENDING';
  GET DIAGNOSTICS n_obligations = ROW_COUNT;

  UPDATE public.transactions t
     SET status = 'PAID', funding_source = 'RETAINED', updated_at = now()
    FROM public._retained_iou_close_backup_20261206 b
   WHERE t.id = b.transaction_id AND t.status = 'PENDING_PAYMENT';
  GET DIAGNOSTICS n_transactions = ROW_COUNT;

  RAISE NOTICE 'retained iou close: candidates=% closed=% left_kept_mismatch=% open_payer_unresolved=%',
    n_candidates, n_selected, n_mismatch, n_unresolved;

  IF n_obligations <> n_selected OR n_transactions <> n_selected
     OR n_selected + n_mismatch <> n_candidates THEN
    RAISE EXCEPTION 'retained iou close: counts disagree (selected=%, obligations_updated=%, transactions_updated=%, candidates=%, kept_mismatch=%); rolled back, nothing written',
      n_selected, n_obligations, n_transactions, n_candidates, n_mismatch;
  END IF;
END
$$;
