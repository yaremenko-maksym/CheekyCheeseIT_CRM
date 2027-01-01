-- =============================================================================
-- Claim the on-chain transfers that old settled rows name — ONE-TIME DATA-FIX (#1688)
-- =============================================================================
--
-- APPLY:
--   psql -v ON_ERROR_STOP=1 -v VERBOSITY=terse --single-transaction < <this file>
--
-- WHY
--   One on-chain transfer settles one record: the active row in `consumed_tx_hashes` says which.
--   Incomes and salaries settled before they claimed their transfer have no such row, so another
--   record could still be settled with the same transfer. This file writes the missing claims.
--   `consumed_by_user_id` stays NULL: nobody submitted these hashes through the claim path.
--
-- WHICH ROWS (the same `named` and `unclaimed` queries as the read-only listing
-- drizzle/manual-private/2026-12-27_onchain_claim_listing.sql; a test holds the two together)
--   Live rows: every ADMIN_INCOME, and SALARY / COMPANY_DEPOSIT once PAID. The hash is the one in
--   `tx_hash`, else the one in the receipt link (the rule of ON_CHAIN_TX_HASH_RE). Rows whose
--   transfer already has an active claim are out. Rows that share one unclaimed transfer are left
--   out of the write: which of them holds it is the owner's decision.
--
-- FAIL-LOUD
--   The fingerprint covers the id, the type, the transfer and the shared mark of every row found.
--   Any other set than the one the owner approved raises, and everything rolls back. A claim that
--   the live API writes in between hits the unique index of active claims, with the same result.
--   A transfer whose earlier claim was released raises too: the release was an ADMIN's decision.
--
-- WHEN IT REFUSES
--   The step runs after the container swap, so the new code is already live and works; only the old
--   rows stay unclaimed. The deploy is red, its final privileges check did not run, and every later
--   deploy stops here too (a rollback deploy skips the step) until one of these is merged:
--   - the listing was run again, the owner approved its set, and `approved` holds its fingerprint;
--   - for a released transfer: the row is left out of both files, then the same;
--   - the step is taken out of the deploy (KNOWN_NOT_WIRED in check-prod-ddl-wiring.py).
--
-- LOCKS
--   lock_timeout 5s. The candidate rows are locked FOR SHARE, by id, before they are read for the
--   write, so none of them is edited or deleted in between. Row first, then the claim: the order of
--   every settlement in the API.
--
-- RUNS ONCE
--   The id of every claim written here is derived from its transfer, so the file knows its own claims
--   from any other. If one exists, released or not, the run is over: "already applied, skipped".
--   The first production run must print "claims written". "nothing to claim" is right only on a
--   database without such rows. The deploy log is public: no counts, ids or hashes are printed.
--
-- DATA ROLLBACK (take the step out of the deploy first, or the next one writes the claims again).
--   Released claims stay: they are the record of an ADMIN's decision.
--     DELETE FROM consumed_tx_hashes
--      WHERE id = md5('onchain-claim-backfill-2026-12-27:' || tx_hash)::uuid AND released_at IS NULL;
-- =============================================================================

DO $$
DECLARE
  approved constant text := '3e1f35b339e75b63de267a778ad9b3f2365b73ce7c6c164a525f5f49a3432415';
  found text;
  claim_types text[];
  claim_ids uuid[];
  claim_hashes text[];
  any_released boolean;
BEGIN
  IF EXISTS (
    SELECT 1 FROM consumed_tx_hashes
     WHERE id = md5('onchain-claim-backfill-2026-12-27:' || tx_hash)::uuid
  ) THEN
    RAISE NOTICE 'onchain claim backfill: already applied, skipped';
    RETURN;
  END IF;

  SET LOCAL lock_timeout = '5s';

  PERFORM 1
    FROM transactions t
   WHERE t.deleted_at IS NULL
     AND (t.type = 'ADMIN_INCOME' OR (t.type IN ('SALARY', 'COMPANY_DEPOSIT') AND t.status = 'PAID'))
     AND (t.tx_hash IS NOT NULL OR t.receipt_external_url IS NOT NULL)
   ORDER BY t.id
     FOR SHARE;

  WITH named AS (
    SELECT t.id, t.type::text AS type, t.tx_date, t.created_at, t.tx_hash IS NOT NULL AS in_column,
           -- The rule of ON_CHAIN_TX_HASH_RE (packages/shared), column first, then the link.
           coalesce(
             substring(lower(t.tx_hash) from '(?<=^|[^0-9a-f]|%[0-9a-f]{2})(0x[0-9a-f]{64})(?![0-9a-f])'),
             substring(lower(t.receipt_external_url) from '(?<=^|[^0-9a-f]|%[0-9a-f]{2})(0x[0-9a-f]{64})(?![0-9a-f])')
           ) AS hash
    FROM transactions t
    WHERE t.deleted_at IS NULL
      AND (t.type = 'ADMIN_INCOME' OR (t.type IN ('SALARY', 'COMPANY_DEPOSIT') AND t.status = 'PAID'))
  ),
  unclaimed AS (
    SELECT n.*, count(*) OVER (PARTITION BY n.hash) > 1 AS shared,
           dense_rank() OVER (ORDER BY n.hash) AS transfer_no
    FROM named n
    WHERE n.hash IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM consumed_tx_hashes c WHERE c.tx_hash = n.hash AND c.released_at IS NULL
      )
  )
  SELECT encode(sha256(convert_to(
           string_agg(f.type || ':' || f.id || ':' || f.hash || ':' || f.shared, ',' ORDER BY f.id),
           'UTF8')), 'hex'),
         array_agg(f.type ORDER BY f.id) FILTER (WHERE NOT f.shared),
         array_agg(f.id ORDER BY f.id) FILTER (WHERE NOT f.shared),
         array_agg(f.hash ORDER BY f.id) FILTER (WHERE NOT f.shared),
         -- An active claim already took the row out, so any claim left is a released one.
         bool_or(EXISTS (SELECT 1 FROM consumed_tx_hashes c WHERE c.tx_hash = f.hash))
    INTO found, claim_types, claim_ids, claim_hashes, any_released
    FROM unclaimed f;

  IF claim_ids IS NULL THEN
    RAISE NOTICE 'onchain claim backfill: nothing to claim';
  ELSIF any_released THEN
    RAISE EXCEPTION 'onchain claim backfill: a transfer found was released by an ADMIN; nothing was written. Run the listing again.';
  ELSIF found = approved THEN
    INSERT INTO consumed_tx_hashes (id, tx_hash, purpose, reference_id)
    SELECT md5('onchain-claim-backfill-2026-12-27:' || c.hash)::uuid, c.hash, c.type, c.id
      FROM unnest(claim_hashes, claim_types, claim_ids) AS c(hash, type, id);
    RAISE NOTICE 'onchain claim backfill: claims written';
  ELSE
    RAISE EXCEPTION 'onchain claim backfill: the rows found are not the approved set; nothing was written. Run the listing again.';
  END IF;
END $$;
