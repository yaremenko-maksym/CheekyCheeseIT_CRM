-- #1688: the settled rows that name an on-chain transfer nobody claimed.
-- READ-ONLY, one statement, run BY HAND before the deploy that carries
-- drizzle/manual/2026-12-27_onchain_claim_backfill.sql. Prints row ids and dates, never a hash, a
-- name or an amount. Its output stays out of the repo, PRs and logs.
--   psql -v ON_ERROR_STOP=1 < <this file>
--
-- How to read it
--   shared = true          two live rows name one transfer; the write file leaves them out.
--   transfer_no            the same number = the same transfer.
--   released_before        must be false everywhere: a released claim was an ADMIN's decision.
--   claims_without_submitter  must be 0: the write file recognises its own claims by the empty
--                          submitter.
--   fingerprint            the value the write file will require. It covers ids, transfers and the
--                          shared mark, so any other set of rows gives another value.
--   No rows at all = nothing to claim.
BEGIN READ ONLY;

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
SELECT u.type, u.id, u.tx_date, u.created_at, u.in_column, u.shared, u.transfer_no,
       EXISTS (SELECT 1 FROM consumed_tx_hashes c WHERE c.tx_hash = u.hash) AS released_before,
       (SELECT count(*) FROM consumed_tx_hashes
         WHERE purpose IN ('ADMIN_INCOME', 'SALARY') AND consumed_by_user_id IS NULL)
         AS claims_without_submitter,
       (SELECT encode(sha256(convert_to(
                 string_agg(f.type || ':' || f.id || ':' || f.hash || ':' || f.shared, ',' ORDER BY f.id),
                 'UTF8')), 'hex') FROM unclaimed f) AS fingerprint
FROM unclaimed u
ORDER BY u.type, u.tx_date, u.id;

ROLLBACK;
