import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PgDialect, getTableConfig } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import { salaryOriginSchema } from '@crm/shared'

import { salaryMonthInitializations, transactions, users } from './schema'

const LEGACY_AUDIT_DDL = readFileSync(
  join(import.meta.dirname, '../../drizzle/manual/2026-07-04_audit_hardening_constraints.sql'),
  'utf8',
)
const SALARY_CREATION_INTENT_DDL = readFileSync(
  join(import.meta.dirname, '../../drizzle/manual/2026-10-10_salary_creation_intent.sql'),
  'utf8',
)
const MULTIPART_SALARY_PREPARE_DDL = readFileSync(
  join(
    import.meta.dirname,
    '../../drizzle/manual/2026-10-04_multiple_salary_transactions_prepare.sql',
  ),
  'utf8',
)

function normalize(sql: string): string {
  return sql
    .replace(/"/g, '')
    .replace(/\btransactions\./gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function indexColumnNames(index: { config: { columns: unknown[] } }): string[] {
  return index.config.columns.map((column) => (column as { name?: string }).name ?? String(column))
}

describe('multipart salary — Drizzle schema contract', () => {
  it('preserves the transaction columns and company-deposit index that share this changed schema region', () => {
    const config = getTableConfig(transactions)
    const column = (name: string) => config.columns.find((c) => c.name === name)

    expect(column('funding_source')?.getSQLType()).toBe('varchar(16)')
    expect(column('notes')?.getSQLType()).toBe('varchar(1000)')
    expect(column('salary_month')?.getSQLType()).toBe('varchar(7)')

    const companyDeposit = config.indexes.find(
      (i) => i.config.name === 'uq_transactions_company_deposit_tx_hash',
    )
    expect(companyDeposit).toBeDefined()
    expect(companyDeposit!.config.unique).toBe(true)
    expect(indexColumnNames(companyDeposit!)).toEqual(['tx_hash'])
    expect(
      normalize(new PgDialect().sqlToQuery(companyDeposit!.config.where!, 'indexes').sql),
    ).toBe("type = 'company_deposit' and tx_hash is not null")
  })

  it('declares salary_origin as the nullable varchar(8) discriminator', () => {
    const column = getTableConfig(transactions).columns.find((c) => c.name === 'salary_origin')
    expect(column).toBeDefined()
    expect(column!.getSQLType()).toBe('varchar(8)')
    expect(column!.notNull).toBe(false)
  })

  it('declares salary_creation_intent as nullable jsonb for durable manual retry semantics', () => {
    const column = getTableConfig(transactions).columns.find(
      (c) => c.name === 'salary_creation_intent',
    )
    expect(column).toBeDefined()
    expect(column!.getSQLType()).toBe('jsonb')
    expect(column!.notNull).toBe(false)
  })

  it('adds the salary intent column append-only, refreshes the public view, and makes the intent immutable', () => {
    expect(SALARY_CREATION_INTENT_DDL).toMatch(
      /ALTER TABLE transactions\s+ADD COLUMN IF NOT EXISTS salary_creation_intent jsonb;/,
    )
    expect(SALARY_CREATION_INTENT_DDL).toMatch(
      /CREATE OR REPLACE VIEW non_deleted_transactions AS\s+SELECT \* FROM transactions WHERE deleted_at IS NULL;/,
    )
    expect(SALARY_CREATION_INTENT_DDL).toMatch(
      /IF OLD\.salary_creation_intent IS DISTINCT FROM NEW\.salary_creation_intent THEN[\s\S]*?RAISE EXCEPTION 'salary_creation_intent is immutable'/,
    )
    expect(SALARY_CREATION_INTENT_DDL).toMatch(
      /CREATE TRIGGER trg_transactions_salary_creation_intent_immutable\s+BEFORE UPDATE OF salary_creation_intent ON transactions[\s\S]*?EXECUTE FUNCTION reject_salary_creation_intent_update\(\);/,
    )
  })

  it('keeps receiver/month lookup non-unique and scoped to salary rows', () => {
    const index = getTableConfig(transactions).indexes.find(
      (i) => i.config.name === 'idx_transactions_salary_receiver_month',
    )
    expect(index).toBeDefined()
    expect(index!.config.unique).toBe(false)
    expect(indexColumnNames(index!)).toEqual(['receiver_id', 'salary_month'])
    expect(normalize(new PgDialect().sqlToQuery(index!.config.where!, 'indexes').sql)).toBe(
      "type = 'salary' and salary_month is not null",
    )
  })

  it('prevents replayed legacy audit DDL from restoring receiver/month uniqueness after multipart salary', () => {
    expect(LEGACY_AUDIT_DDL).toMatch(
      /DO \$\$[\s\S]*?IF to_regclass\('public\.salary_month_initializations'\) IS NULL\s+AND to_regclass\(current_schema\(\) \|\| '\.uq_transactions_salary_receiver_month'\) IS NULL THEN\s+CREATE UNIQUE INDEX IF NOT EXISTS uq_transactions_salary_receiver_month[\s\S]*?END IF;[\s\S]*?\$\$;/,
    )
  })

  it('enforces one manual salary intent per idempotency key', () => {
    const config = getTableConfig(transactions)
    const index = config.indexes.find(
      (i) => i.config.name === 'uq_transactions_salary_idempotency_key',
    )
    expect(index).toBeDefined()
    expect(index!.config.unique).toBe(true)
    expect(indexColumnNames(index!)).toEqual(['idempotency_key'])
    expect(normalize(new PgDialect().sqlToQuery(index!.config.where!, 'indexes').sql)).toBe(
      "type = 'salary' and idempotency_key is not null",
    )

    const check = config.checks.find(
      (c) => c.name === 'ck_transactions_manual_salary_idempotency_key',
    )
    expect(check).toBeDefined()
    expect(normalize(new PgDialect().sqlToQuery(check!.value).sql)).toBe(
      "type <> 'salary' or salary_origin is distinct from 'manual' or idempotency_key is not null",
    )
  })

  // SR-795-L-3 (task-retro-salary-ledger-integrity). `varchar(8)` accepted any
  // 8-character string: a stored 'Manual' or 'cron' would fall out of the
  // automatic-component predicate AND out of the month-accounting one, making
  // the row invisible to cron idempotency and to the gap report at once, with
  // no error anywhere. The CHECK is the only layer that can refuse it — `.$type`
  // constrains TypeScript, not Postgres.
  it('confines salary_origin to the shared SalaryOrigin domain, in the schema and in the replayed DDL', () => {
    const check = getTableConfig(transactions).checks.find(
      (c) => c.name === 'ck_transactions_salary_origin_domain',
    )
    expect(check).toBeDefined()
    expect(normalize(new PgDialect().sqlToQuery(check!.value).sql)).toBe(
      "salary_origin is null or salary_origin in ('manual', 'cron', 'adjusted')",
    )

    // Same constraint, same name, in the migration the deploy actually applies —
    // and added through a name-guarded DO block, because this file is replayed
    // on every deploy (see its header).
    expect(MULTIPART_SALARY_PREPARE_DDL).toContain('ck_transactions_salary_origin_domain')
    expect(MULTIPART_SALARY_PREPARE_DDL).toMatch(
      /CHECK \(salary_origin IS NULL OR salary_origin IN \(%s\)\) NOT VALID/,
    )
  })

  // CR-M-2. SQL cannot import the TypeScript union, so the one thing that can
  // keep them together is arithmetic: the DDL states the domain ONCE, and this
  // reconciles that single copy against `salaryOriginSchema.options`. A second
  // hand-typed copy — the defect this replaces, where the constraint and its
  // validation precondition each spelled the list out and could drift — fails
  // the count, not somebody's attention.
  it('states the salary_origin domain exactly once in the DDL, and it matches the union', () => {
    const expectedList = salaryOriginSchema.options.map((o) => `''${o}''`).join(', ')
    expect(expectedList).toBe("''MANUAL'', ''CRON'', ''ADJUSTED''")

    expect(MULTIPART_SALARY_PREPARE_DDL).toContain(`v_domain text := '${expectedList}';`)

    // One declaration, and no bare re-statement of the list anywhere else in the
    // file. `%s` placeholders are the uses; they carry no list of their own.
    //
    // WHAT THIS CHECKS, exactly: a single LINE that mentions two or more of the
    // origins in single quotes is treated as a re-statement — except the
    // declaration itself, which is the one copy allowed. That is wider than the
    // literal regex it replaces (`'MANUAL', 'CRON', 'ADJUSTED'`, which a
    // reordering or a different gap between values walked straight past) and it
    // is NOT "however it is written", which an earlier edition of this comment
    // claimed. These shapes still pass: one origin per line in a vertical list,
    // double-quoted or curly-quoted values, and lowercase values. A guard whose
    // comment promises more than it checks is worse than one that states its
    // limits, so the limits are stated.
    const lines = MULTIPART_SALARY_PREPARE_DDL.split('\n')
    const namesTwoOrMoreOrigins = (line: string): boolean =>
      salaryOriginSchema.options.filter((o) => line.includes(`'${o}'`)).length >= 2
    const restatements = lines.filter(
      (line) => namesTwoOrMoreOrigins(line) && !line.includes('v_domain text :='),
    )
    expect(restatements).toEqual([])

    const declarations = lines.filter((line) => line.includes('v_domain text :='))
    expect(declarations).toHaveLength(1)
  })

  // SR-795-M-1 / owner decision D-3. The marker backfill originally adopted only
  // legacy/CRON rows, on the reasoning that a manual part must never claim the
  // cron marker. D-3 reverses that: the first manual part of a receiver/month
  // claims it. Without this half of the change, every manual part created before
  // the fix keeps its month markerless, and the next cron run or Backfill press
  // still mints the second payable salary the finding is about.
  it('adopts every existing salary month as initialized, manual parts included', () => {
    const backfill = MULTIPART_SALARY_PREPARE_DDL.slice(
      MULTIPART_SALARY_PREPARE_DDL.indexOf('INSERT INTO salary_month_initializations'),
    )
    expect(backfill).toContain("WHERE type = 'SALARY'")
    expect(backfill).not.toMatch(/AND \(salary_origin IS NULL OR salary_origin = 'CRON'\)/)
    // An ADJUSTED row accounts for no month (it was reclassified because another
    // row already held one), so it must not be able to claim a marker on replay.
    expect(backfill).toMatch(/salary_origin IS DISTINCT FROM 'ADJUSTED'/)
    expect(backfill).toContain('ON CONFLICT (receiver_id, salary_month) DO NOTHING')
  })

  it('declares the durable cron-initialization table exactly', () => {
    const config = getTableConfig(salaryMonthInitializations)
    expect(config.name).toBe('salary_month_initializations')
    expect(
      config.columns.map((c) => ({
        name: c.name,
        type: c.getSQLType(),
        notNull: c.notNull,
        hasDefault: c.hasDefault,
      })),
    ).toEqual([
      { name: 'id', type: 'uuid', notNull: true, hasDefault: true },
      { name: 'receiver_id', type: 'uuid', notNull: true, hasDefault: false },
      { name: 'salary_month', type: 'varchar(7)', notNull: true, hasDefault: false },
      { name: 'initialized_by', type: 'uuid', notNull: false, hasDefault: false },
      {
        name: 'initialized_at',
        type: 'timestamp with time zone',
        notNull: true,
        hasDefault: true,
      },
    ])

    const receiverFk = config.foreignKeys.find((fk) =>
      fk.reference().columns.some((column) => column.name === 'receiver_id'),
    )
    expect(receiverFk).toBeDefined()
    expect(receiverFk!.reference().foreignTable).toBe(users)
    expect(receiverFk!.reference().foreignColumns.map((c) => c.name)).toEqual(['id'])
    expect(receiverFk!.onDelete).toBe('cascade')

    const initializedByFk = config.foreignKeys.find((fk) =>
      fk.reference().columns.some((column) => column.name === 'initialized_by'),
    )
    expect(initializedByFk).toBeDefined()
    expect(initializedByFk!.reference().foreignTable).toBe(users)
    expect(initializedByFk!.reference().foreignColumns.map((c) => c.name)).toEqual(['id'])
    expect(initializedByFk!.onDelete).toBe('set null')

    expect(config.indexes).toHaveLength(1)
    expect(config.indexes[0]!.config.name).toBe('uq_salary_month_initializations_receiver_month')
    expect(config.indexes[0]!.config.unique).toBe(true)
    expect(indexColumnNames(config.indexes[0]!)).toEqual(['receiver_id', 'salary_month'])
  })
})
