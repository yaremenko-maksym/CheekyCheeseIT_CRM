-- =============================================================================
-- Finance: five read indexes, and what a replay of the older files does not
-- repair (backlog 369, 562, 368)
-- =============================================================================
--
-- APPLY:
--   psql -v ON_ERROR_STOP=1 --single-transaction < <this file>
--
-- ORDER
--   After every file that adds a column to `transactions` and after the view, before the grants. An
--   index that a later file creates is checked on the next deploy. No API depends on this file for
--   correctness, only for speed.
--
-- WHAT
--   1. Indexes on payout_requests.senior_id, transactions.payout_request_id and
--      transactions.recipient_id. A balance reads one user's rows by sender, receiver or recipient:
--      Postgres uses the two older party indexes for that only when the third column has one too.
--      Partial indexes on transactions.project_id and transactions.manager_id (IS NOT NULL only).
--      Names equal the Drizzle schema. Not CONCURRENTLY: see 2026-12-09_transactions_party_indexes.sql.
--   2. A disabled salary_creation_intent trigger is enabled again, and a hand-edited view
--      non_deleted_transactions is put back. Both give a WARNING: somebody changed them by hand.
--   3. The older files look an index up by its name only. An index of theirs that is not valid or has
--      another definition gives a WARNING; nothing is dropped or rebuilt.
--
-- LOCKS (backlog 535)
--   Each part looks first, so a replay with nothing to do takes no lock that writers wait for. When a
--   lock is needed, one wait is 2s and is tried ten times. Then the file fails loud.
--
-- ROLLBACK
--   DROP INDEX IF EXISTS idx_payout_requests_senior_id;
--   DROP INDEX IF EXISTS idx_transactions_payout_request_id;
--   DROP INDEX IF EXISTS idx_transactions_recipient_id;
--   DROP INDEX IF EXISTS idx_transactions_project_id;
--   DROP INDEX IF EXISTS idx_transactions_manager_id;
-- =============================================================================

SET LOCAL lock_timeout = '2s';

DO $$
DECLARE
  v_attempt integer := 0;
  v_schema text := current_schema() || '.';
  v_view regclass := to_regclass(current_schema() || '.non_deleted_transactions');
  v_current text;
  v_wanted text;
  v_broken text;
BEGIN
  LOOP
    v_attempt := v_attempt + 1;
    BEGIN
      IF to_regclass(v_schema || 'idx_payout_requests_senior_id') IS NULL THEN
        CREATE INDEX IF NOT EXISTS idx_payout_requests_senior_id ON payout_requests (senior_id);
      END IF;
      IF to_regclass(v_schema || 'idx_transactions_payout_request_id') IS NULL
         OR to_regclass(v_schema || 'idx_transactions_recipient_id') IS NULL
         OR to_regclass(v_schema || 'idx_transactions_project_id') IS NULL
         OR to_regclass(v_schema || 'idx_transactions_manager_id') IS NULL THEN
        CREATE INDEX IF NOT EXISTS idx_transactions_payout_request_id ON transactions (payout_request_id);
        CREATE INDEX IF NOT EXISTS idx_transactions_recipient_id ON transactions (recipient_id);
        CREATE INDEX IF NOT EXISTS idx_transactions_project_id ON transactions (project_id)
          WHERE project_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_transactions_manager_id ON transactions (manager_id)
          WHERE manager_id IS NOT NULL;
      END IF;

      IF EXISTS (SELECT 1 FROM pg_trigger
                  WHERE tgrelid = 'transactions'::regclass
                    AND tgname = 'trg_transactions_salary_creation_intent_immutable'
                    AND tgenabled <> 'O') THEN
        ALTER TABLE transactions ENABLE TRIGGER trg_transactions_salary_creation_intent_immutable;
        RAISE WARNING 'trg_transactions_salary_creation_intent_immutable was disabled, enabled it again';
      END IF;

      IF v_view IS NOT NULL THEN
        -- Postgres stores a view expanded, so the text to compare with comes from Postgres too.
        CREATE TEMP VIEW wanted_ledger_view AS
          SELECT * FROM transactions WHERE deleted_at IS NULL;
        v_wanted := pg_get_viewdef('pg_temp.wanted_ledger_view'::regclass);
        DROP VIEW pg_temp.wanted_ledger_view;
        v_current := pg_get_viewdef(v_view);
        IF v_current <> v_wanted THEN
          BEGIN
            CREATE OR REPLACE VIEW non_deleted_transactions AS
            SELECT * FROM transactions WHERE deleted_at IS NULL;
            -- The shipped view ends its column list earlier when `transactions` got a column since.
            IF starts_with(v_wanted, split_part(v_current, E'\n   FROM ', 1) || ',')
               AND split_part(v_current, E'\n   FROM ', 2) = split_part(v_wanted, E'\n   FROM ', 2) THEN
              RAISE NOTICE 'view non_deleted_transactions got the new columns of transactions';
            ELSE
              RAISE WARNING 'view non_deleted_transactions had another definition, put it back';
            END IF;
          EXCEPTION WHEN invalid_table_definition THEN
            RAISE WARNING 'view non_deleted_transactions has other columns, rebuild it by hand: %', SQLERRM;
          END;
        END IF;
      END IF;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      IF v_attempt >= 10 THEN
        RAISE;
      END IF;
      RAISE NOTICE 'finance read indexes: lock attempt % timed out, trying again', v_attempt;
    END;
    PERFORM pg_sleep(1);
  END LOOP;

  SELECT string_agg(wanted.name, ', ' ORDER BY wanted.name) INTO v_broken
    FROM (
      SELECT 'uq_transactions_' || key_name || '_idempotency_key' AS name,
             'transactions' AS on_table,
             true AS is_unique,
             format('btree (idempotency_key) WHERE ((type = %L::transaction_type) AND (idempotency_key IS NOT NULL))',
                    tx_type) AS definition
        FROM (VALUES
          ('salary', 'SALARY'),
          ('dividend', 'DIVIDEND_TO_ADMIN'),
          ('admin_income', 'ADMIN_INCOME'),
          ('senior_income', 'SENIOR_INCOME'),
          ('drop_income', 'DROP_INCOME'),
          ('expense', 'EXPENSE'),
          ('admin_transfer', 'ADMIN_TRANSFER'),
          ('company_deposit', 'COMPANY_DEPOSIT'),
          ('manager_payout', 'MANAGER_PAYOUT')
        ) AS idempotency (key_name, tx_type)
      UNION ALL
      VALUES
        ('idx_transactions_sender_id', 'transactions', false, 'btree (sender_id)'),
        ('idx_transactions_receiver_id', 'transactions', false, 'btree (receiver_id)'),
        ('idx_transactions_recipient_id', 'transactions', false, 'btree (recipient_id)'),
        ('idx_transactions_payout_request_id', 'transactions', false, 'btree (payout_request_id)'),
        ('idx_transactions_project_id', 'transactions', false, 'btree (project_id) WHERE (project_id IS NOT NULL)'),
        ('idx_transactions_manager_id', 'transactions', false, 'btree (manager_id) WHERE (manager_id IS NOT NULL)'),
        ('idx_payout_requests_senior_id', 'payout_requests', false, 'btree (senior_id)')
    ) AS wanted
    JOIN pg_index i ON i.indexrelid = to_regclass(v_schema || wanted.name)
   WHERE NOT i.indisvalid
      OR i.indisunique <> wanted.is_unique
      OR i.indrelid <> to_regclass(v_schema || wanted.on_table)
      OR split_part(pg_get_indexdef(i.indexrelid), ' USING ', 2) <> wanted.definition;
  IF v_broken IS NOT NULL THEN
    RAISE WARNING 'index is not valid or has another definition, rebuild it by hand: %', v_broken;
  END IF;
END
$$;
