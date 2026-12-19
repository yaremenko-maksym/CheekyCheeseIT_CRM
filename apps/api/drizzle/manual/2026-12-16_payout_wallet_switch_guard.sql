-- =============================================================================
-- Payout wallet-switch guard + one PAYOUT_CONFIRMED per payout request (company-account removal S2)
-- =============================================================================
--
-- PURPOSE
--   S2 moves the payout recipient from the company wallet to the sole ADMIN's personal USDT
--   wallet. Every payout request created before S2 stores the company wallet, and under OD-5 a
--   payment that lands on the company wallet must never credit the admin. This file is the deploy
--   gate (task plan §5 S2 "In-flight payouts", gate 1) and the database backstop (round 3 H8).
--
-- GATES (first run only, i.e. while the run marker below is absent)
--   Refuses (RAISE EXCEPTION, the deploy stops before the container swap) when any of:
--     1. pending_requests > 0: a PENDING payout request exists. The owner pays every one first
--        (on-chain or manual confirm); payout_request_status has no reject value.
--     2. admin_wallet_is_company_wallet > 0: an active ADMIN's USDT wallet equals the company
--        wallet (case-insensitive), so the S2 pay path could not tell the two apart.
--     3. duplicate_payout_confirmed > 0: some payout request already has more than one
--        PAYOUT_CONFIRMED row (trashed rows included: the PAYOUT family is untrashable). That is
--        a pre-existing double credit, a per-row money call for the owner; no weaker fallback.
--     4. company_funded_partial_obligations > 0: a PENDING pending_obligations row whose source
--        transaction was already partially settled (settled_amount > 0) from COMPANY_ACCOUNT.
--        After S2 every settle is ADMIN_PERSONAL and a top-up from another pot is refused
--        (isFundingSourceMismatch), so such an obligation could never be closed. The owner
--        settles or closes each one first.
--   The message carries aggregate counts only: no ids, no personal data.
--   Then it creates uq_transactions_payout_confirmed_per_request (same definition as the Drizzle
--   schema in schema/transactions.ts) and sets the run marker.
--
-- RUN MARKER
--   COMMENT ON INDEX uq_transactions_payout_confirmed_per_request IS
--     's2-payout-wallet-switch-guard:applied'
--   With the marker present the file only raises a NOTICE, so a legitimate PENDING request
--   created after S2 never blocks a later deploy. An index that exists WITHOUT the marker (built
--   by db:push in dev / test / CI) still goes through the gates once.
--   The company_account read sits only in the not-yet-applied branch: PL/pgSQL plans a statement
--   only when it runs, so a marked database never touches that table. S3b deletes the read when
--   it drops the table (task plan §3.4 "Same PR").
--
-- TRANSACTION / LOCKS
--   No BEGIN / COMMIT here: the deploy runs it as
--     psql -v ON_ERROR_STOP=1 --single-transaction -f 2026-12-16_payout_wallet_switch_guard.sql
--   Everything is one DO block. CREATE INDEX takes a SHARE lock on transactions on the first run
--   only; lock_timeout (10s, transaction-local) makes it fail (lock_not_available) instead of
--   queueing every write behind an old-API transaction. Retry the deploy.
--
-- ROLLBACK (task plan §3.5)
--   S1 / S2 are ordinary code PRs: image rollback works until S3a. The index and its comment are
--   harmless to the pre-S2 image (plan §3.5 / §5 S2), so leave them in place. Removing
--   them by hand, if ever needed: DROP INDEX IF EXISTS uq_transactions_payout_confirmed_per_request;
--   (the next run of this file would then re-check the gates and re-create it).
-- =============================================================================

DO $$
DECLARE
  v_marker CONSTANT text := 's2-payout-wallet-switch-guard:applied';
  v_index regclass := to_regclass('public.uq_transactions_payout_confirmed_per_request');
  v_pending bigint;
  v_admin_is_company bigint;
  v_duplicates bigint;
  v_company_partials bigint;
  v_failed text;
BEGIN
  IF v_index IS NOT NULL AND obj_description(v_index, 'pg_class') IS NOT DISTINCT FROM v_marker THEN
    RAISE NOTICE 'payout wallet-switch guard: already applied (marker set), nothing to do';
    RETURN;
  END IF;

  PERFORM set_config('lock_timeout', '10s', true);

  SELECT count(*) INTO v_pending FROM payout_requests WHERE status::text = 'PENDING';

  SELECT count(*) INTO v_admin_is_company
    FROM users u, company_account ca
   WHERE u.role::text = 'ADMIN' AND u.archived_at IS NULL
     AND lower(u.wallet_usdt_erc20) = lower(ca.wallet_address);

  SELECT count(*) INTO v_duplicates FROM (
    SELECT payout_request_id FROM transactions
     WHERE type::text = 'PAYOUT_CONFIRMED' AND payout_request_id IS NOT NULL
     GROUP BY 1 HAVING count(*) > 1) d;

  SELECT count(*) INTO v_company_partials
    FROM pending_obligations po JOIN transactions t ON t.id = po.source_transaction_id
   WHERE po.status::text = 'PENDING' AND coalesce(t.settled_amount, 0) > 0
     AND t.funding_source = 'COMPANY_ACCOUNT';

  v_failed := concat_ws(', ',
    CASE WHEN v_pending > 0 THEN format('pending_requests=%s', v_pending) END,
    CASE WHEN v_admin_is_company > 0
         THEN format('admin_wallet_is_company_wallet=%s', v_admin_is_company) END,
    CASE WHEN v_duplicates > 0 THEN format('duplicate_payout_confirmed=%s', v_duplicates) END,
    CASE WHEN v_company_partials > 0
         THEN format('company_funded_partial_obligations=%s', v_company_partials) END);

  IF v_failed <> '' THEN
    RAISE EXCEPTION 'payout wallet-switch guard refused: %', v_failed
      USING HINT = 'Pay every PENDING payout request, give the sole ADMIN a wallet other than the '
                   'company wallet, resolve duplicate PAYOUT_CONFIRMED rows, and settle or close '
                   'every partially company-funded obligation (owner), then redeploy.';
  END IF;

  CREATE UNIQUE INDEX IF NOT EXISTS uq_transactions_payout_confirmed_per_request
    ON transactions (payout_request_id)
    WHERE type = 'PAYOUT_CONFIRMED' AND payout_request_id IS NOT NULL;

  COMMENT ON INDEX uq_transactions_payout_confirmed_per_request
    IS 's2-payout-wallet-switch-guard:applied';
END
$$;
