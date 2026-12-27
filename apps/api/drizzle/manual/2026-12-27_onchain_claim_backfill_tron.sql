-- =============================================================================
-- Claim the Tron transfers that old settled rows name — ONE-TIME DATA-FIX (#1721)
-- =============================================================================
--
-- APPLY:
--   psql -v ON_ERROR_STOP=1 -v VERBOSITY=terse --single-transaction < <this file>
--
-- WHY
--   Until this deploy a tronscan.org link was stored without a claim, so the same Tron transfer
--   could settle a second record. This file writes the claims of the rows settled before it.
--   `consumed_by_user_id` stays NULL: nobody submitted these hashes through the claim path.
--
-- The Tron half of 2026-12-27_onchain_claim_backfill.sql. Which rows, FAIL-LOUD, WHEN IT REFUSES and
-- LOCKS are described there and are the same here. The differences:
--   - the hash is read by the rule of TRON_TX_HASH_RE: 64 hex characters without 0x, from `tx_hash`,
--     else from the receipt link of a row whose `tx_hash` names no transfer on another chain;
--   - the listing is drizzle/manual-private/2026-12-27_onchain_claim_listing_tron.sql;
--   - the claim ids have their own prefix, so each file knows its own run.
--
-- RUNS ONCE
--   A claim with an id of this file, released or not, ends the run: "already applied, skipped".
--   The first production run must print "claims written". "nothing to claim" is right only on a
--   database without such rows. The deploy log is public: no counts, ids or hashes are printed.
--
-- DATA ROLLBACK (take the step out of the deploy first, or the next one writes the claims again).
--   Released claims stay: they are the record of an ADMIN's decision.
--     DELETE FROM consumed_tx_hashes
--      WHERE id = md5('onchain-claim-backfill-tron-2026-12-27:' || tx_hash)::uuid
--        AND released_at IS NULL;
-- =============================================================================

DO $$
DECLARE
  -- No set is approved yet: these zeros match none, so the file refuses until the listing is approved.
  approved constant text := '0000000000000000000000000000000000000000000000000000000000000000';
  found text;
  claim_types text[];
  claim_ids uuid[];
  claim_hashes text[];
  any_released boolean;
BEGIN
  IF EXISTS (
    SELECT 1 FROM consumed_tx_hashes
     WHERE id = md5('onchain-claim-backfill-tron-2026-12-27:' || tx_hash)::uuid
  ) THEN
    RAISE NOTICE 'tron claim backfill: already applied, skipped';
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
           -- The rule of TRON_TX_HASH_RE (packages/shared), column first, then the link.
           coalesce(
             substring(lower(t.tx_hash) from '^\s*(?:https://(?:[^/?#]*@)?(?:www\.)?tronscan\.org(?::[^/?#]*)?[/?#](?:.*(?:[^0-9a-f]|%[0-9a-f]{2}))?|(?=[0-9a-f]{64}\s*$))([0-9a-f]{64})(?![0-9a-f])'),
             CASE WHEN coalesce(t.tx_hash, '') !~* '(?<=^|[^0-9a-f]|%[0-9a-f]{2})0x[0-9a-f]{64}(?![0-9a-f])'
               THEN substring(lower(t.receipt_external_url) from '^\s*(?:https://(?:[^/?#]*@)?(?:www\.)?tronscan\.org(?::[^/?#]*)?[/?#](?:.*(?:[^0-9a-f]|%[0-9a-f]{2}))?|(?=[0-9a-f]{64}\s*$))([0-9a-f]{64})(?![0-9a-f])')
             END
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
    RAISE NOTICE 'tron claim backfill: nothing to claim';
  ELSIF any_released THEN
    RAISE EXCEPTION 'tron claim backfill: a transfer found was released by an ADMIN; nothing was written. Run the listing again.';
  ELSIF found = approved THEN
    INSERT INTO consumed_tx_hashes (id, tx_hash, purpose, reference_id)
    SELECT md5('onchain-claim-backfill-tron-2026-12-27:' || c.hash)::uuid, c.hash, c.type, c.id
      FROM unnest(claim_hashes, claim_types, claim_ids) AS c(hash, type, id);
    RAISE NOTICE 'tron claim backfill: claims written';
  ELSE
    RAISE EXCEPTION 'tron claim backfill: the rows found are not the approved set; nothing was written. Run the listing again.';
  END IF;
END $$;
