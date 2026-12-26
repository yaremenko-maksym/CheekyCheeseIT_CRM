import { inArray, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ExpenseScope, Role } from '@crm/shared'
import { MAKSYM_ID } from '@crm/shared'

import {
  expenseScopeEnum,
  pendingObligations,
  projects,
  transactionStatusEnum,
  transactions,
  transactionTypeEnum,
  users,
} from '../database/schema'
import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import type { TransactionStatus } from './accepted-tx-status'
import { classifyRow, isProfitRowCounted, type TransactionType } from './profit-layer'
import { PROFIT_CLASS_SQL, earnedRowIdsSql } from './profit-layer-sql'

/**
 * Manager-role plan PR 6, review round 1 (CR-M-1, SO1-1): the SQL of the profit layer and its TS
 * twins agree row by row. A matrix of rows — one per `transaction_type`, `EXPENSE` x every
 * `expense_scope` (+ none), `SALARY` x receiver JUNIOR / HR / none x manager snapshot set / none,
 * four earned shapes x every `transaction_status`, each guard of `isProfitRowCounted`, and two
 * closing rows — is classified by `PROFIT_CLASS_SQL` and counted by `earnedRowIdsSql`, and each
 * answer must equal `classifyRow` / `isProfitRowCounted` on the same row as Postgres stores it.
 * The sums themselves are proven in `profit-layer.integration.spec.ts`.
 *
 * Run against a scratch DB (NEVER the live crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_pm6 \
 *     pnpm --filter @crm/api test -- profit-layer-parity.integration
 *
 * SEED: own rows in namespace e7f8091a-2b3c-4d5e-8f01-<seq>, cleared by id. DB-SKIP-GUARD:
 * describe.skipIf.
 */

const NS = 'e7f8091a-2b3c-4d5e-8f01-'
const id = (seq: number) => `${NS}${String(seq).padStart(12, '0')}`

const MANAGER = id(1)
const JUNIOR = id(2)
const HR = id(3)
const SENIOR = id(4)
const ROLE_OF: Record<string, Role> = {
  [MANAGER]: 'MANAGER',
  [JUNIOR]: 'JUNIOR',
  [HR]: 'HR',
  [SENIOR]: 'SENIOR',
}
const OWN_USER_IDS = Object.keys(ROLE_OF)
const PROJECT = id(10)

type Row = typeof transactions.$inferInsert & { id: string; type: TransactionType }

let nextSeq = 100
// Defaults: a PAID December 2026 USD row with every snapshot (MANAGER at 50%, senior 26%, drop 0%).
const row = (extra: Partial<Row> & Pick<Row, 'type'>): Row => ({
  id: id(nextSeq++),
  amount: '100',
  status: 'PAID',
  currency: 'USD',
  projectId: PROJECT,
  txDate: new Date('2026-12-10T12:00:00Z'),
  periodMonth: '2026-12',
  createdBy: MAKSYM_ID,
  managerId: MANAGER,
  managerSharePercent: 50,
  seniorSharePercent: 26,
  dropSharePercent: 0,
  ...extra,
})

const noManager = { managerId: null, managerSharePercent: null }
const statuses = transactionStatusEnum.enumValues as readonly TransactionStatus[]

// One earned shape per class, run through every status.
const EARNED_SHAPES: Array<Partial<Row> & Pick<Row, 'type'>> = [
  { type: 'SENIOR_INCOME', receiverId: SENIOR },
  { type: 'EXPENSE', expenseScope: 'PROJECT' },
  { type: 'EXPENSE', expenseScope: 'MANAGER_SETTLEMENT' },
  { type: 'SALARY', receiverId: JUNIOR },
]

const FLIPPED_IOU = row({
  type: 'SENIOR_INCOME',
  amount: '260',
  receiverId: SENIOR,
  seniorSharePercent: null,
  dropSharePercent: null,
})
const INCOME_FOR_CLOSING = row({ type: 'SENIOR_INCOME', amount: '1000', receiverId: SENIOR })
const CLOSING = row({ type: 'SENIOR_INCOME', amount: '260', receiverId: SENIOR })
const CLOSING_IDS = new Set([FLIPPED_IOU.id, CLOSING.id])
// A manager share of 0% is a share, not a missing one: the row counts and contributes 0.
const ZERO_SHARE = row({ type: 'SENIOR_INCOME', receiverId: SENIOR, managerSharePercent: 0 })

const ROWS: Row[] = [
  ...transactionTypeEnum.enumValues.map((type) => row({ type })),
  ...[...expenseScopeEnum.enumValues, null].map((expenseScope) =>
    row({ type: 'EXPENSE', expenseScope }),
  ),
  ...[JUNIOR, HR, null].flatMap((receiverId) => [
    row({ type: 'SALARY', receiverId }),
    row({ type: 'SALARY', receiverId, ...noManager }),
  ]),
  ...EARNED_SHAPES.flatMap((shape) => statuses.map((status) => row({ ...shape, status }))),
  // Each guard of isProfitRowCounted, on an otherwise counted row.
  row({ type: 'SENIOR_INCOME', deletedAt: new Date('2026-12-15T00:00:00Z') }),
  row({ type: 'SENIOR_INCOME', periodMonth: '2026-11' }),
  row({ type: 'SENIOR_INCOME', periodMonth: '2027-01' }),
  row({ type: 'SENIOR_INCOME', seniorSharePercent: null }),
  row({ type: 'DROP_INCOME', dropSharePercent: null }),
  row({ type: 'ADMIN_INCOME', ...noManager }),
  row({ type: 'ADMIN_INCOME', managerSharePercent: null }),
  row({ type: 'SALARY', receiverId: JUNIOR, managerSharePercent: null }),
  row({ type: 'EXPENSE', expenseScope: 'PROJECT', ...noManager }),
  row({
    type: 'EXPENSE',
    expenseScope: 'PROJECT',
    seniorSharePercent: null,
    dropSharePercent: null,
  }),
  FLIPPED_IOU,
  INCOME_FOR_CLOSING,
  CLOSING,
  ZERO_SHARE,
]
const ROW_IDS = ROWS.map((r) => r.id)
const idList = () =>
  sql.join(
    ROW_IDS.map((rowId) => sql`${rowId}`),
    sql`, `,
  )

describe.skipIf(!hasDatabaseUrl())('Profit layer SQL <-> TS parity (real DB, PR 6)', () => {
  let pool: Pool
  let db: ReturnType<typeof drizzle<typeof schema>>

  async function clear() {
    await db
      .delete(pendingObligations)
      .where(inArray(pendingObligations.creditorUserId, OWN_USER_IDS))
    await db.delete(transactions).where(inArray(transactions.id, ROW_IDS))
    await db.delete(projects).where(inArray(projects.id, [PROJECT]))
    await db.delete(users).where(inArray(users.id, OWN_USER_IDS))
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    try {
      await pool.query('SELECT 1')
    } catch {
      throw new Error('[profit-layer-parity] FAILED — no DB reachable at DATABASE_URL')
    }
    db = drizzle(pool, { schema })
    await clear()

    await db.insert(users).values(
      OWN_USER_IDS.map((userId) => ({
        id: userId,
        email: `plp-${userId.slice(-4)}@test.spec`,
        displayName: `PLP ${ROLE_OF[userId]}`,
        role: ROLE_OF[userId],
        googleId: `test-google-${userId}`,
      })),
    )
    await db.insert(projects).values({
      id: PROJECT,
      name: 'PLP project',
      companyName: 'PLP Corp',
      domain: 'ai',
      startDate: new Date('2025-01-01'),
      seniorId: SENIOR,
      managerId: MANAGER,
      currency: 'USD',
      rate: 1000,
    })
    await db.insert(transactions).values(ROWS)
    const settled = (source: string, closing: string): typeof pendingObligations.$inferInsert => ({
      creditorUserId: SENIOR,
      debtorType: 'ADMIN',
      sourceTransactionId: source,
      closingTransactionId: closing,
      amount: '260',
      currency: 'USD',
      status: 'PAID',
    })
    await db
      .insert(pendingObligations)
      .values([settled(FLIPPED_IOU.id, FLIPPED_IOU.id), settled(INCOME_FOR_CLOSING.id, CLOSING.id)])
  }, 30_000)

  afterAll(async () => {
    if (!pool) return
    await clear()
    await pool.end()
  })

  // Every seeded row as Postgres stores it, with its SQL class and its TS class / counted flag.
  async function readBack() {
    const { rows } = await db.execute(sql`
      SELECT t.id, t.type::text AS type, t.expense_scope::text AS expense_scope,
        t.receiver_id, t.status::text AS status, t.deleted_at, t.period_month, t.manager_id,
        t.manager_share_percent, t.senior_share_percent, t.drop_share_percent,
        ${PROFIT_CLASS_SQL} AS cls
      FROM transactions t LEFT JOIN users r ON r.id = t.receiver_id
      WHERE t.id IN (${idList()})
      ORDER BY t.id`)
    return rows.map((r) => {
      const receiverId = r.receiver_id as string | null
      const tsClass = classifyRow({
        type: r.type as TransactionType,
        expenseScope: r.expense_scope as ExpenseScope | null,
        receiverRole: receiverId === null ? null : ROLE_OF[receiverId]!,
        managerId: r.manager_id as string | null,
        closesObligation: CLOSING_IDS.has(r.id as string),
      })
      const tsCounted = isProfitRowCounted(tsClass, {
        status: r.status as TransactionStatus,
        deletedAt: r.deleted_at === null ? null : new Date(r.deleted_at as string),
        periodMonth: r.period_month as string,
        managerId: r.manager_id as string | null,
        managerSharePercent: r.manager_share_percent as number | null,
        seniorSharePercent: r.senior_share_percent as number | null,
        dropSharePercent: r.drop_share_percent as number | null,
      })
      return { id: r.id as string, sqlClass: r.cls as string, tsClass, tsCounted }
    })
  }

  it('classifies every seeded row in SQL exactly as classifyRow does', async () => {
    const rows = await readBack()
    expect(rows).toHaveLength(ROWS.length)
    for (const r of rows) {
      expect({ id: r.id, cls: r.sqlClass }).toEqual({ id: r.id, cls: r.tsClass })
    }
    // The matrix reaches every class, so the comparison is not vacuous.
    expect(new Set(rows.map((r) => r.tsClass))).toEqual(
      new Set([
        'PROFIT_INCOME',
        'PROFIT_EXPENSE',
        'PROFIT_SALARY',
        'SETTLEMENT_EXPENSE',
        'CASH',
        'NEVER',
      ]),
    )
    expect(rows.find((r) => r.id === FLIPPED_IOU.id)?.sqlClass).toBe('CASH')
  })

  it('counts in SQL exactly the rows isProfitRowCounted counts', async () => {
    const rows = await readBack()
    const { rows: sqlRows } = await db.execute(sql`
      SELECT e.id FROM (${earnedRowIdsSql()}) e WHERE e.id IN (${idList()}) ORDER BY e.id`)
    const tsIds = rows.filter((r) => r.tsCounted).map((r) => r.id)
    expect(sqlRows.map((r) => r.id as string)).toEqual(tsIds)
    expect(tsIds).toContain(ZERO_SHARE.id)
    // Both sides discriminate: some rows count, most do not.
    expect(tsIds.length).toBeGreaterThan(10)
    expect(tsIds.length).toBeLessThan(ROWS.length / 2)
  })
})
