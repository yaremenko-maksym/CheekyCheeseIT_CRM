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
-- OWNER DECISION 2026-12-06 (A3, chat) — THE CLOSE RULE. Close a payer's IOUs on a payout request
-- only when the SUM of their UNPAID amounts matches what the payer kept within one cent in BOTH
-- directions, inclusive (|sum - kept| <= 0.01: a difference of exactly 0.01 closes; 2 x 13 against
-- kept 26 closes both). This is deliberately stricter than the runtime `splitPayerIou`
-- (retained-share.util.ts), which only tolerates an IOU up to one cent ABOVE kept. Standing rule:
-- anything this file cannot prove clean is never closed. Never touch anything else: an IOU partly or
-- fully paid with money, an IOU in another currency, an amount mismatch. Those go to the read-only
-- listing (drizzle/manual-private/2026-12-06_retained_iou_listing.sql) for the owner's per-row
-- decision.
--
-- WHICH ROWS
--   A "payer IOU": a company IOU row (debtor COMPANY, not soft-deleted, not RETAINED) of type
--   DROP_PENDING_PAYOUT / SENIOR_PENDING_PAYOUT, or of the type the settle flips it to
--   (PAYOUT_DROP / SENIOR_INCOME, `settleObligationInTx` in
--   apps/api/src/finance/pending-settlement-tx.util.ts); payout link = the IOU row's, then the
--   obligation's own copy (settle resets the row's link to NULL, the obligation keeps it);
--   creditor = the obligation's, then the row's recipient / receiver; the creditor is the payer of
--   that payout request; NO retained sibling (`assertNotRetainedShareIou`: same payout request,
--   same IOU type, same recipient, RETAINED, equal created_at). One line per transaction: a
--   transaction with a PAID and a PENDING obligation (allowed by uq_pending_obligations_source_pending)
--   is one IOU, the PENDING obligation preferred.
--   An "open" payer IOU: IOU type, transaction PENDING_PAYMENT, obligation PENDING.
--   "Money touched": the settle wrote on it at some point — a flipped type, a funding_source, a
--   non-zero settled_amount, a settled_currency, or a PAID obligation on the same transaction. A
--   settle reopened by the income-edit revert (edit-cascade-apply.util.ts) keeps settled_amount,
--   settled_currency and funding_source, so a reopened IOU stays money touched.
--   Kept currency: USDT. payout_requests has no currency column; createPayoutRequest
--   (payout-request.service.ts) converts every batch to USDT, so income_amount / payable_amount are
--   USDT. The IOU's transaction currency and obligation currency must both be USDT.
--   "Legacy": booked (transactions.created_at) before markers_live_from = 2026-08-23 00:00 UTC.
--   settled_amount / settled_currency are the only markers a settle with personal funds leaves
--   (it writes funding_source NULL); they reached prod with PR #599, deployed 2026-08-22 ~13:30
--   UTC (2026-08-22_settled_amount_snapshot.sql, no backfill). The payout link on the obligation
--   (2026-08-21_pending_obligations_payout_request_id.sql) is older. Fail closed: the whole of the
--   latest documented day counts as before the markers.
--   A "clean" IOU: open, not money touched, not legacy, in USDT, and its obligation amount equals
--   its transaction amount (pending_obligations.amount = transactions.amount).
--   CLOSED: a clean payer IOU on a payout request where EVERY payer IOU that is open or money
--   touched is clean, and their SUM matches kept within one cent inclusive (compared per payout
--   request, as the runtime does per batch), and whose payer has no unlinked paid IOU (below).
--   LEFT (counted here, listed by the listing), first matching reason wins:
--     MONEY_TOUCHED              the IOU itself is money touched.
--     LEGACY_PRE_MARKERS         booked before markers_live_from: a payment then left no trace.
--     CURRENCY_MISMATCH          not in USDT.
--     OBLIGATION_AMOUNT_MISMATCH obligation amount differs from the transaction amount.
--     UNLINKED_PAID_SIBLING      the payer (the creditor) has a money-touched company IOU of the four
--                                types with no payout link, open or not (e.g. settled before the
--                                link existed, or settled and then reopened; an open one is listed
--                                as PAYER_UNRESOLVED): the sibling rule cannot see it, so none of
--                                that payer's IOUs is closed.
--     SIBLING_NOT_CLOSABLE       clean itself, but another payer IOU of the same payout request is not.
--     KEPT_MISMATCH              the clean IOUs of the payout request do not add up to kept.
--   An open IOU without a payout link (payer unknown) is never touched; it is counted and listed.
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
--   - Row locks: on a first run, every payer-IOU-shaped transaction and its obligations are locked
--     FOR UPDATE before the match is computed, so the live API cannot settle, edit or delete a row
--     between the read and the write. A later run (marker set) takes no row lock.
--   - LOCK ORDER (SR-M-4): obligations first, then transactions, each ORDER BY id, in two
--     statements. The live API takes them in the same order: the settle claims the obligation
--     (`settleObligationInTx`, pending-settlement-tx.util.ts: update(pendingObligations) before
--     update(transactions)), the edit cascade locks pending_obligations then transactions
--     (edit-cascade.service.ts, lock order comment). No inversion, so no deadlock; a conflicting
--     lock fails this file on lock_timeout (55P03).
--   - Fail-loud: RAISE EXCEPTION (everything rolls back) unless the backup table holds exactly the
--     selected set (counted over the whole table, so a stray row fails the run), and the obligations
--     updated and the transactions updated each equal the selected set. Every UPDATE re-checks the
--     shape it selected: the obligations UPDATE — PENDING, its transaction not soft-deleted, no PAID
--     obligation on the same transaction; the transactions UPDATE — PENDING_PAYMENT, IOU type, not
--     soft-deleted, no money marker (funding_source, settled_amount, settled_currency).
--   - Runs once: the run marker is the COMMENT on the backup table, written in the same transaction
--     even when nothing is closed. If it is set, the file prints one NOTICE and changes nothing (a
--     second run is not an error). No CREATE of any relation here: the backup table comes from
--     drizzle/manual/2026-12-06_retained_iou_close_backup.sql, applied before the grants; without it
--     this file fails loud.
--   - Output is aggregate counts only (the deploy log is public): no ids, no amounts, no names.
--
-- Expected deploy-log lines (first run, then every later run):
--   NOTICE:  retained iou close: prior_run=false
--   NOTICE:  retained iou close: candidates=<n> closed=<n> left_money_touched=<n> left_legacy_pre_markers=<n> left_currency_mismatch=<n> left_obligation_amount_mismatch=<n> left_unlinked_paid_sibling=<n> left_sibling_not_closable=<n> left_kept_mismatch=<n> open_payer_unresolved=<n>
--   NOTICE:  retained iou close: prior_run=true; already applied, skipped (closable_now=<n>)
--
-- RECOVERY: public._retained_iou_close_backup_20261206 keeps every closed obligation id, its IOU
-- transaction id and the funding_source it had. Nothing drops it (privilege class E). ROLLBACK
-- (only rows still in the shape this file wrote; the integration spec runs these lines verbatim):
-- ROLLBACK SQL (begin)
--   UPDATE public.pending_obligations o SET status = 'PENDING', updated_at = now()
--     FROM public._retained_iou_close_backup_20261206 b
--    WHERE o.id = b.obligation_id AND o.status = 'CANCELLED';
--   UPDATE public.transactions t
--      SET status = 'PENDING_PAYMENT', funding_source = b.prior_funding_source, updated_at = now()
--     FROM public._retained_iou_close_backup_20261206 b
--    WHERE t.id = b.transaction_id AND t.status = 'PAID' AND t.funding_source = 'RETAINED';
-- ROLLBACK SQL (end)
-- De-wire this file's deploy step BEFORE the rollback; the marker (the table comment) stays, so a
-- wired file would only print "already applied".
-- =============================================================================

DO $$
DECLARE
  backup regclass := to_regclass('public._retained_iou_close_backup_20261206');
  -- SR-M-5: settled_amount / settled_currency (the only markers a personal-funds settle writes)
  -- reached prod with PR #599, deployed 2026-08-22 ~13:30 UTC. The whole of that day counts as
  -- before them (fail closed): an IOU booked earlier may have been paid without a trace.
  markers_live_from constant timestamptz := '2026-08-23 00:00:00+00';
  prior_run boolean;
  n_candidates bigint;
  n_selected bigint;
  n_money_touched bigint;
  n_legacy bigint;
  n_currency bigint;
  n_ob_amount bigint;
  n_unlinked bigint;
  n_sibling bigint;
  n_mismatch bigint;
  n_unresolved bigint;
  n_backed_up bigint;
  n_obligations bigint;
  n_transactions bigint;
  ob_ids uuid[];
  tx_ids uuid[];
  prior_sources text[];
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);

  IF backup IS NULL THEN
    RAISE EXCEPTION 'retained iou close: backup table _retained_iou_close_backup_20261206 is missing; apply 2026-12-06_retained_iou_close_backup.sql first';
  END IF;
  prior_run := obj_description(backup, 'pg_class') IS NOT NULL;

  -- Lock every row the match below reads (a superset: all company IOU rows of the four types and
  -- their obligations), in the live API's order (SR-M-4): obligations first, then transactions,
  -- each ORDER BY id, in separate statements (see the header, LOCK ORDER).
  IF NOT prior_run THEN
    PERFORM 1
       FROM public.pending_obligations po
      WHERE po.debtor_type = 'COMPANY'
        AND EXISTS (SELECT 1 FROM public.transactions t
                     WHERE t.id = po.source_transaction_id
                       AND t.type IN ('DROP_PENDING_PAYOUT', 'SENIOR_PENDING_PAYOUT', 'PAYOUT_DROP', 'SENIOR_INCOME')
                       AND t.deleted_at IS NULL)
      ORDER BY po.id
        FOR UPDATE;
    PERFORM 1
       FROM public.transactions t
      WHERE t.type IN ('DROP_PENDING_PAYOUT', 'SENIOR_PENDING_PAYOUT', 'PAYOUT_DROP', 'SENIOR_INCOME')
        AND t.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM public.pending_obligations po
                     WHERE po.source_transaction_id = t.id AND po.debtor_type = 'COMPANY')
      ORDER BY t.id
        FOR UPDATE;
  END IF;

  -- ONE query: every payer IOU (one line per transaction), its verdict, the counts and the ids.
  WITH iou_row AS (
    -- Every company IOU row of the four types (one line per obligation), payout link resolved.
    SELECT po.id AS obligation_id,
           t.id AS transaction_id,
           t.funding_source::text AS prior_funding_source,
           pr.id AS payout_request_id,
           pr.senior_id AS payer_id,
           COALESCE(po.creditor_user_id, t.recipient_id, t.receiver_id) AS creditor_id,
           t.type,
           t.amount,
           t.created_at,
           po.status = 'PENDING' AS ob_pending,
           pr.income_amount - pr.payable_amount AS kept_amount,
           (po.status = 'PENDING' AND t.status = 'PENDING_PAYMENT'
             AND t.type IN ('DROP_PENDING_PAYOUT', 'SENIOR_PENDING_PAYOUT')) AS is_open,
           (t.type IN ('PAYOUT_DROP', 'SENIOR_INCOME')
             OR t.funding_source IS NOT NULL
             OR COALESCE(t.settled_amount, 0) <> 0
             OR t.settled_currency IS NOT NULL
             OR EXISTS (SELECT 1 FROM public.pending_obligations p2
                         WHERE p2.source_transaction_id = t.id AND p2.status = 'PAID')) AS money_touched,
           (t.currency = 'USDT' AND po.currency = 'USDT') AS in_kept_currency,
           po.amount = t.amount AS amounts_agree,
           t.created_at < markers_live_from AS is_legacy
      FROM public.pending_obligations po
      JOIN public.transactions t ON t.id = po.source_transaction_id
      LEFT JOIN public.payout_requests pr ON pr.id = COALESCE(t.payout_request_id, po.payout_request_id)
     WHERE po.debtor_type = 'COMPANY'
       AND t.type IN ('DROP_PENDING_PAYOUT', 'SENIOR_PENDING_PAYOUT', 'PAYOUT_DROP', 'SENIOR_INCOME')
       AND t.deleted_at IS NULL
       AND t.funding_source IS DISTINCT FROM 'RETAINED'
  ), unlinked_paid AS (
    -- CR-L-1: creditors with a money-touched IOU the payout link cannot place, open or not (settled
    -- before the link existed, or settled and then reopened): none of their IOUs is provably unpaid.
    SELECT DISTINCT creditor_id FROM iou_row WHERE payout_request_id IS NULL AND money_touched
  ), payer_iou AS (
    SELECT DISTINCT ON (i.transaction_id) i.*
      FROM iou_row i
     WHERE i.payer_id = i.creditor_id
       AND NOT EXISTS (
             SELECT 1
               FROM public.transactions s
              WHERE s.payout_request_id = i.payout_request_id
                AND s.type::text = CASE i.type::text
                                     WHEN 'PAYOUT_DROP' THEN 'DROP_PENDING_PAYOUT'
                                     WHEN 'SENIOR_INCOME' THEN 'SENIOR_PENDING_PAYOUT'
                                     ELSE i.type::text END
                AND s.recipient_id = i.payer_id
                AND s.funding_source = 'RETAINED'
                AND s.id <> i.transaction_id
                AND s.deleted_at IS NULL
                AND s.created_at = i.created_at)
     ORDER BY i.transaction_id, i.ob_pending DESC, i.obligation_id
  ), payout_check AS (
    -- Written-off rows (CANCELLED, no money) are not part of the kept share; every other payer
    -- IOU of the payout request is, and all of them must be clean open USDT IOUs.
    SELECT payout_request_id,
           bool_and(is_open AND NOT money_touched AND NOT is_legacy AND in_kept_currency
                    AND amounts_agree) AS all_clean,
           abs(sum(amount) - min(kept_amount)) <= 0.01 AS kept_matches
      FROM payer_iou
     WHERE is_open OR money_touched
     GROUP BY payout_request_id
  ), classified AS (
    SELECT i.*,
           CASE WHEN i.money_touched THEN 'MONEY_TOUCHED'
                WHEN i.is_legacy THEN 'LEGACY_PRE_MARKERS'
                WHEN NOT i.in_kept_currency THEN 'CURRENCY_MISMATCH'
                WHEN NOT i.amounts_agree THEN 'OBLIGATION_AMOUNT_MISMATCH'
                WHEN i.payer_id IN (SELECT creditor_id FROM unlinked_paid) THEN 'UNLINKED_PAID_SIBLING'
                WHEN NOT c.all_clean THEN 'SIBLING_NOT_CLOSABLE'
                WHEN NOT c.kept_matches THEN 'KEPT_MISMATCH'
                ELSE 'CLOSE' END AS verdict
      FROM payer_iou i JOIN payout_check c USING (payout_request_id)
     WHERE i.is_open
  )
  SELECT count(*),
         count(*) FILTER (WHERE verdict = 'CLOSE'),
         count(*) FILTER (WHERE verdict = 'MONEY_TOUCHED'),
         count(*) FILTER (WHERE verdict = 'LEGACY_PRE_MARKERS'),
         count(*) FILTER (WHERE verdict = 'CURRENCY_MISMATCH'),
         count(*) FILTER (WHERE verdict = 'OBLIGATION_AMOUNT_MISMATCH'),
         count(*) FILTER (WHERE verdict = 'UNLINKED_PAID_SIBLING'),
         count(*) FILTER (WHERE verdict = 'SIBLING_NOT_CLOSABLE'),
         count(*) FILTER (WHERE verdict = 'KEPT_MISMATCH'),
         (SELECT count(*) FROM iou_row WHERE payout_request_id IS NULL AND is_open),
         COALESCE(array_agg(obligation_id ORDER BY obligation_id) FILTER (WHERE verdict = 'CLOSE'), '{}'),
         COALESCE(array_agg(transaction_id ORDER BY obligation_id) FILTER (WHERE verdict = 'CLOSE'), '{}'),
         COALESCE(array_agg(prior_funding_source ORDER BY obligation_id) FILTER (WHERE verdict = 'CLOSE'), '{}')
    INTO n_candidates, n_selected, n_money_touched, n_legacy, n_currency, n_ob_amount, n_unlinked,
         n_sibling, n_mismatch, n_unresolved, ob_ids, tx_ids, prior_sources
    FROM classified;

  IF prior_run THEN
    RAISE NOTICE 'retained iou close: prior_run=true; already applied, skipped (closable_now=%)', n_selected;
    RETURN;
  END IF;
  RAISE NOTICE 'retained iou close: prior_run=false';

  INSERT INTO public._retained_iou_close_backup_20261206 (obligation_id, transaction_id, prior_funding_source)
  SELECT o, t, f FROM unnest(ob_ids, tx_ids, prior_sources) AS u(o, t, f);
  -- The whole table, not this INSERT's row count: a row left there by anything else breaks the
  -- rollback's "rows = the IOUs it closed" and fails the run.
  SELECT count(*) INTO n_backed_up FROM public._retained_iou_close_backup_20261206;

  UPDATE public.pending_obligations o
     SET status = 'CANCELLED', updated_at = now()
   WHERE o.id = ANY (ob_ids)
     AND o.status = 'PENDING'
     AND EXISTS (SELECT 1 FROM public.transactions t
                  WHERE t.id = o.source_transaction_id AND t.deleted_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM public.pending_obligations p2
                      WHERE p2.source_transaction_id = o.source_transaction_id AND p2.status = 'PAID');
  GET DIAGNOSTICS n_obligations = ROW_COUNT;

  UPDATE public.transactions
     SET status = 'PAID', funding_source = 'RETAINED', updated_at = now()
   WHERE id = ANY (tx_ids)
     AND status = 'PENDING_PAYMENT'
     AND type IN ('DROP_PENDING_PAYOUT', 'SENIOR_PENDING_PAYOUT')
     AND deleted_at IS NULL
     AND funding_source IS NULL
     AND COALESCE(settled_amount, 0) = 0
     AND settled_currency IS NULL;
  GET DIAGNOSTICS n_transactions = ROW_COUNT;

  COMMENT ON TABLE public._retained_iou_close_backup_20261206 IS
    'Run marker of 2026-12-06_retained_iou_close.sql: applied. Rows = the IOUs it closed.';

  RAISE NOTICE 'retained iou close: candidates=% closed=% left_money_touched=% left_legacy_pre_markers=% left_currency_mismatch=% left_obligation_amount_mismatch=% left_unlinked_paid_sibling=% left_sibling_not_closable=% left_kept_mismatch=% open_payer_unresolved=%',
    n_candidates, n_selected, n_money_touched, n_legacy, n_currency, n_ob_amount, n_unlinked,
    n_sibling, n_mismatch, n_unresolved;

  IF n_backed_up <> n_selected OR n_obligations <> n_selected OR n_transactions <> n_selected THEN
    RAISE EXCEPTION 'retained iou close: counts disagree (selected=%, backed_up=%, obligations_updated=%, transactions_updated=%); rolled back, nothing written',
      n_selected, n_backed_up, n_obligations, n_transactions;
  END IF;
END
$$;
