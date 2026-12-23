-- A busy table fails this step loud; without a bound every query queues behind the DDL lock.
SET lock_timeout = '10s';

-- Manual salary idempotency keys must identify one immutable request meaning.
-- Nullable preserves historical rows; those rows are deliberately treated as
-- unverifiable legacy retries by the API rather than guessed/backfilled.
-- Every deploy replays this file: look first, so a replay takes no lock on the table.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = current_schema() AND table_name = 'transactions'
                    AND column_name = 'salary_creation_intent') THEN
    ALTER TABLE transactions
      ADD COLUMN IF NOT EXISTS salary_creation_intent jsonb;
  END IF;
END $$;

-- The public non-deleted view is SELECT * and PostgreSQL freezes its column
-- list at CREATE time, so refresh it after appending the physical column.
-- Every deploy replays this file: look first, so a replay takes no lock on the table.
DO $$
BEGIN
  IF EXISTS (SELECT column_name FROM information_schema.columns
              WHERE table_schema = current_schema() AND table_name = 'transactions'
             EXCEPT
             SELECT column_name FROM information_schema.columns
              WHERE table_schema = current_schema() AND table_name = 'non_deleted_transactions') THEN
    CREATE OR REPLACE VIEW non_deleted_transactions AS
    SELECT * FROM transactions WHERE deleted_at IS NULL;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION reject_salary_creation_intent_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.salary_creation_intent IS DISTINCT FROM NEW.salary_creation_intent THEN
    RAISE EXCEPTION 'salary_creation_intent is immutable'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

-- Every deploy replays this file: look first, so a replay takes no lock on the table.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger
                  WHERE tgrelid = 'transactions'::regclass
                    AND tgname = 'trg_transactions_salary_creation_intent_immutable') THEN
    CREATE TRIGGER trg_transactions_salary_creation_intent_immutable
    BEFORE UPDATE OF salary_creation_intent ON transactions
    FOR EACH ROW
    EXECUTE FUNCTION reject_salary_creation_intent_update();
  END IF;
END $$;
