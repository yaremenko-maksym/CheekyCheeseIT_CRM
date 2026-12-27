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
--
-- LOCKS
--   lock_timeout 5s. The candidate rows are locked FOR SHARE, by id, before they are read for the
--   write, so none of them is edited or deleted in between. Row first, then the claim: the order of
--   every settlement in the API.
--
-- RUNS ONCE
--   Nothing left to claim (a fresh database too), or claims of this file already there: one NOTICE,
--   nothing written. The deploy log is public: no counts, ids or hashes are printed.
--
-- DATA ROLLBACK: delete the `consumed_tx_hashes` rows this run wrote (`consumed_by_user_id IS NULL`,
--   purpose ADMIN_INCOME or SALARY, one shared `created_at`).
-- =============================================================================

DO $$
DECLARE
  approved constant text := '3bf55a9b151f3895d7dac3d55856fe42b8d530c474938fb58b7b213c831d1bfe';
  found text;
  claim_types text[];
  claim_ids uuid[];
  claim_hashes text[];
BEGIN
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
         array_agg(f.hash ORDER BY f.id) FILTER (WHERE NOT f.shared)
    INTO found, claim_types, claim_ids, claim_hashes
    FROM unclaimed f;

  IF claim_ids IS NULL THEN
    RAISE NOTICE 'onchain claim backfill: nothing to claim';
  ELSIF found = approved THEN
    INSERT INTO consumed_tx_hashes (tx_hash, purpose, reference_id)
    SELECT c.hash, c.type, c.id
      FROM unnest(claim_hashes, claim_types, claim_ids) AS c(hash, type, id);
    RAISE NOTICE 'onchain claim backfill: claims written';
  ELSIF EXISTS (
    SELECT 1 FROM consumed_tx_hashes
     WHERE purpose IN ('ADMIN_INCOME', 'SALARY') AND consumed_by_user_id IS NULL
  ) THEN
    RAISE NOTICE 'onchain claim backfill: already applied, skipped';
  ELSE
    RAISE EXCEPTION 'onchain claim backfill: the rows found are not the approved set; nothing was written. Run the listing again.';
  END IF;
END $$;
