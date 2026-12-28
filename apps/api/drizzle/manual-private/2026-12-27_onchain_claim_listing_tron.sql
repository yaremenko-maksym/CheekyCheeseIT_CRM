-- #1721: the settled rows that name a Tron transfer they do not hold.
-- READ-ONLY, two statements, run BY HAND right before the deploy that carries
-- drizzle/manual/2026-12-27_onchain_claim_backfill_tron.sql, and once more after it. Prints row ids and
-- dates, never a hash, a name or an amount. Its output stays out of the repo, PRs and logs.
--   psql -v ON_ERROR_STOP=1 < <this file>
--
-- How to read it
--   held_by, held_by_id    empty = nobody holds the transfer: the row belongs to the set the write
--                          file claims. Filled = another record holds it already: nothing is written
--                          for this row, a person looks at the pair.
--   shared = true          two live rows name one transfer; the write file leaves them out.
--   transfer_no            the same number = the same transfer (rows without a holder).
--   released_before        must be false where held_by is empty: a released claim was an ADMIN's
--                          decision, and the write file refuses the whole set.
--   fingerprint            the value the write file will require. It covers ids, transfers and the
--                          shared mark of the rows without a holder.
--   claims_of_the_backfill (second statement) 0 before the deploy. After it: the number of rows that
--                          the first run showed with no holder and shared = false.
BEGIN READ ONLY;

WITH named AS (
  SELECT t.id, t.type::text AS type, t.tx_date, t.created_at, t.tx_hash IS NOT NULL AS in_column,
         -- The rule of TRON_TX_HASH_RE (packages/shared), column first, then the link.
         coalesce(
           substring(lower(t.tx_hash) from '^\s*(?:https://(?:[^/?#\\]*@)?(?:www\.)?tronscan\.org(?::[0-9]*)?[/?#](?:.*(?:[^0-9a-f]|%[0-9a-f]{2}))?|(?=[0-9a-f]{64}\s*$))([0-9a-f]{64})(?![0-9a-f])'),
           CASE WHEN coalesce(t.tx_hash, '') !~* '(?<=^|[^0-9a-f]|%[0-9a-f]{2})0x[0-9a-f]{64}(?![0-9a-f])'
             THEN substring(lower(t.receipt_external_url) from '^\s*(?:https://(?:[^/?#\\]*@)?(?:www\.)?tronscan\.org(?::[0-9]*)?[/?#](?:.*(?:[^0-9a-f]|%[0-9a-f]{2}))?|(?=[0-9a-f]{64}\s*$))([0-9a-f]{64})(?![0-9a-f])')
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
),
listed AS (
  SELECT u.*, NULL::text AS held_by, NULL::uuid AS held_by_id FROM unclaimed u
  UNION ALL
  SELECT n.*, NULL, NULL, c.purpose, c.reference_id
  FROM named n
  JOIN consumed_tx_hashes c ON c.tx_hash = n.hash AND c.released_at IS NULL
  WHERE c.reference_id IS DISTINCT FROM n.id
)
SELECT u.type, u.id, u.tx_date, u.created_at, u.in_column, u.held_by, u.held_by_id, u.shared,
       u.transfer_no,
       EXISTS (SELECT 1 FROM consumed_tx_hashes c
                WHERE c.tx_hash = u.hash AND c.released_at IS NOT NULL) AS released_before,
       (SELECT encode(sha256(convert_to(
                 string_agg(f.type || ':' || f.id || ':' || f.hash || ':' || f.shared, ',' ORDER BY f.id),
                 'UTF8')), 'hex') FROM unclaimed f) AS fingerprint
FROM listed u
ORDER BY u.held_by NULLS FIRST, u.type, u.tx_date, u.id;

SELECT count(*) AS claims_of_the_backfill
FROM consumed_tx_hashes
WHERE id = md5('onchain-claim-backfill-tron-2026-12-27:' || tx_hash)::uuid;

ROLLBACK;
