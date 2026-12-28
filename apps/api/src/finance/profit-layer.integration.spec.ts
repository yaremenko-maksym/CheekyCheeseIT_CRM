import { inArray, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ExpenseScope, Role } from '@crm/shared'
import { MAKSYM_ID } from '@crm/shared'

import { pendingObligations, projects, transactions, users } from '../database/schema'
import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import { classifyRow, type TransactionType } from './profit-layer'
import {
  PROFIT_CLASS_SQL,
  readManagerEarned,
  readProjectNetProfit,
  readUncountedProfitRows,
} from './profit-layer-sql'

/**
 * Manager-role plan PR 6 — real-DB integration: the profit layer summed by Postgres (AC 3, AC 6).
 * One manager's ledger holds counted rows, cash rows that carry the same manager snapshot (an
 * IOU, a payout, a closing row), and rows that must stay out (rejected, soft-deleted, the legacy
 * period 2026-11, missing share snapshots, wrong classes). The sums must equal the counted rows
 * alone: nothing is counted twice and nothing leaks in.
 *
 * Run against a scratch DB (NEVER the live crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_pm6 \
 *     pnpm --filter @crm/api test -- profit-layer.integration
 *
 * SEED: own rows in namespace e7f8091a-2b3c-4d5e-8f00-<seq>; the canonical admin row is only read
 * (created by the seed or by a sibling spec), never written. DB-SKIP-GUARD: describe.skipIf.
 */

const NS = 'e7f8091a-2b3c-4d5e-8f00-0000000000'
const id = (seq: string) => `${NS}${seq}`

const MANAGER = id('01')
const MANAGER_2 = id('02')
const JUNIOR = id('03')
const HR = id('04')
const SENIOR = id('05')
const ROLE_OF: Record<string, Role> = {
  [MANAGER]: 'MANAGER',
  [MANAGER_2]: 'MANAGER',
  [JUNIOR]: 'JUNIOR',
  [HR]: 'HR',
  [SENIOR]: 'SENIOR',
}
const OWN_USER_IDS = Object.keys(ROLE_OF)

const P1 = id('11')
const P2 = id('12')
const PROJECT_IDS = [P1, P2]

type Row = typeof transactions.$inferInsert & { id: string; type: TransactionType }

// Defaults: a PAID USD row of December 2026 on P1, attributed to MANAGER at 50%.
const row = (seq: string, extra: Partial<Row> & Pick<Row, 'type' | 'amount'>): Row => ({
  id: id(seq),
  status: 'PAID',
  currency: 'USD',
  projectId: P1,
  txDate: new Date('2026-12-10T12:00:00Z'),
  periodMonth: '2026-12',
  createdBy: MAKSYM_ID,
  managerId: MANAGER,
  managerSharePercent: 50,
  ...extra,
})
const income = { seniorSharePercent: 26, dropSharePercent: 0 }
const adminIncome = { seniorSharePercent: 0, dropSharePercent: 10 }
const JANUARY = { periodMonth: '2027-01', txDate: new Date('2027-01-12T12:00:00Z') }

// Counted, December 2026 USD — earned 370 + 90 + 37 − 50 − 20 = 427.
const COUNTED_DEC: Row[] = [
  // 1000 × (100 − 26)% = 740 company take; × 50% = 370.
  row('21', { type: 'SENIOR_INCOME', amount: '1000', receiverId: SENIOR, ...income }),
  // 200 × (100 − 0 − 10)% = 180; × 50% = 90.
  row('22', { type: 'ADMIN_INCOME', amount: '200', ...adminIncome }),
  row('23', { type: 'EXPENSE', amount: '100', expenseScope: 'PROJECT' }),
  // A manager-settlement expense is charged to earned (design §4.6); never to a project.
  row('25', { type: 'EXPENSE', amount: '40', expenseScope: 'MANAGER_SETTLEMENT' }),
  // PENDING_PAYMENT (linked to a payout request) is still accepted: 100 × 74% = 74; × 50% = 37.
  row('26', { type: 'SENIOR_INCOME', amount: '100', status: 'PENDING_PAYMENT', ...income }),
]

// Counted for the project only: an income with no manager snapshot. 200 × 90% = 180 on P1.
const PROJECT_ONLY_DEC: Row[] = [
  row('27', {
    type: 'ADMIN_INCOME',
    amount: '200',
    ...adminIncome,
    managerId: null,
    managerSharePercent: null,
  }),
]

// December 2026 rows that must change nothing, though each carries MANAGER at 50% on P1.
const CLOSING_ROW = id('33')
// The production shape of a settle-in-place (pending-settlement-tx.util.ts): the IOU row itself
// flips to SENIOR_INCOME with null share snapshots and is both source and closing row.
const FLIPPED_IOU_ROW = id('47')
const EXCLUDED_DEC: Row[] = [
  // Owner decision D1 (2026-12-06): a junior salary counts once accepted, not while PENDING.
  row('24', { type: 'SALARY', amount: '300', status: 'PENDING', receiverId: JUNIOR }),
  // Cash: the senior IOU of income 21, and a payout.
  row('31', { type: 'SENIOR_PENDING_PAYOUT', amount: '260', receiverId: SENIOR }),
  row('32', { type: 'PAYOUT', amount: '100', receiverId: SENIOR }),
  // An IOU settled in place: income-typed with full snapshots, but it closes an obligation.
  row('33', { type: 'SENIOR_INCOME', amount: '500', receiverId: SENIOR, ...income }),
  // A rejected income, and its IOU marked paid: neither counts.
  row('34', { type: 'SENIOR_INCOME', amount: '1000', status: 'REJECTED', ...income }),
  row('35', { type: 'SENIOR_PENDING_PAYOUT', amount: '260', receiverId: SENIOR }),
  row('36', {
    type: 'ADMIN_INCOME',
    amount: '1000',
    ...adminIncome,
    deletedAt: new Date('2026-12-15T00:00:00Z'),
  }),
  // The legacy period: the share snapshots are there, the cutoff still keeps it out.
  row('37', { type: 'ADMIN_INCOME', amount: '1000', periodMonth: '2026-11', ...adminIncome }),
  // An HR salary carries no manager snapshot (PR 5c writes one for a junior only).
  row('38', {
    type: 'SALARY',
    amount: '500',
    receiverId: HR,
    managerId: null,
    managerSharePercent: null,
  }),
  row('39', { type: 'EXPENSE', amount: '70', expenseScope: 'GENERAL' }),
  // A legacy expense without a scope reads as GENERAL, even with a manager snapshot.
  row('40', { type: 'EXPENSE', amount: '80' }),
  // An income without the drop% snapshot (the cutoff gap): out, never read as 0%.
  row('41', { type: 'DROP_INCOME', amount: '100', seniorSharePercent: 0, dropSharePercent: null }),
  row('42', { type: 'SENIOR_INCOME', amount: '100', status: 'PENDING', ...income }),
  row('43', { type: 'DIVIDEND_TO_ADMIN', amount: '100' }),
  // No current writer sets these statuses; a row that holds one is not accepted.
  row('44', { type: 'SENIOR_INCOME', amount: '100', status: 'LOCKED', ...income }),
  row('45', { type: 'SENIOR_INCOME', amount: '100', status: 'PENDING_CASH_CONFIRM', ...income }),
  // A junior salary without a manager snapshot is a profit row of nobody's earned.
  row('46', {
    type: 'SALARY',
    amount: '300',
    receiverId: JUNIOR,
    managerId: null,
    managerSharePercent: null,
  }),
  row('47', {
    type: 'SENIOR_INCOME',
    amount: '260',
    receiverId: SENIOR,
    seniorSharePercent: null,
    dropSharePercent: null,
  }),
]

const COUNTED_OTHER: Row[] = [
  // USDT: 10.000001 × 100% × 33% = 3.30000033, exact.
  row('51', {
    type: 'ADMIN_INCOME',
    amount: '10.000001',
    currency: 'USDT',
    managerSharePercent: 33,
    seniorSharePercent: 0,
    dropSharePercent: 0,
  }),
  // The widest scale `earned` reaches (amount scale 6, two `× 0.01`): EUR 10.000001 × 74% =
  // 7.40000074 company take (8 decimals, the project figure); × 33% = 2.4420002442 (10 decimals).
  row('52', {
    type: 'SENIOR_INCOME',
    amount: '10.000001',
    currency: 'EUR',
    managerSharePercent: 33,
    ...income,
  }),
  // A manager share of 0%: counted, contributes 0 (MANAGER stays 427 in December USD). On P2.
  row('53', {
    type: 'SENIOR_INCOME',
    amount: '1000',
    projectId: P2,
    managerSharePercent: 0,
    ...income,
  }),
  // January 2027, a negative month: −100 − 250 + 37 = −313.
  // A 200 USD salary obligation paid as 8000 UAH counts as the obligation, in USD.
  row('61', {
    type: 'SALARY',
    amount: '8000',
    currency: 'UAH',
    originalAmount: '200',
    originalCurrency: 'USD',
    receiverId: JUNIOR,
    ...JANUARY,
  }),
  row('62', { type: 'EXPENSE', amount: '500', expenseScope: 'PROJECT', ...JANUARY }),
  // 100 × 74% = 74; × 50% = 37. VALIDATED is accepted.
  row('63', { type: 'SENIOR_INCOME', amount: '100', status: 'VALIDATED', ...income, ...JANUARY }),
  // Another manager on another project.
  row('71', { type: 'ADMIN_INCOME', amount: '1000', projectId: P2, managerId: MANAGER_2 }),
]

const ALL_ROWS = [...COUNTED_DEC, ...PROJECT_ONLY_DEC, ...EXCLUDED_DEC, ...COUNTED_OTHER].map((r) =>
  // The fixtures above spell only the snapshots that matter; every other income gets full ones.
  r.type === 'ADMIN_INCOME' && r.seniorSharePercent === undefined ? { ...r, ...adminIncome } : r,
)

describe.skipIf(!hasDatabaseUrl())('Profit layer read (real DB, PR 6)', () => {
  let pool: Pool
  let db: ReturnType<typeof drizzle<typeof schema>>

  async function clear() {
    await db
      .delete(pendingObligations)
      .where(inArray(pendingObligations.creditorUserId, OWN_USER_IDS))
    await db.delete(transactions).where(inArray(transactions.projectId, PROJECT_IDS))
    await db.delete(transactions).where(inArray(transactions.managerId, OWN_USER_IDS))
    await db.delete(transactions).where(inArray(transactions.receiverId, OWN_USER_IDS))
    await db.delete(projects).where(inArray(projects.id, PROJECT_IDS))
    await db.delete(users).where(inArray(users.id, OWN_USER_IDS))
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    try {
      await pool.query('SELECT 1')
    } catch {
      throw new Error('[profit-layer] FAILED — no DB reachable at DATABASE_URL')
    }
    db = drizzle(pool, { schema })
    await clear()

    await db.insert(users).values(
      OWN_USER_IDS.map((userId) => ({
        id: userId,
        email: `pl-${userId.slice(-2)}@test.spec`,
        displayName: `PL ${ROLE_OF[userId]}`,
        role: ROLE_OF[userId],
        googleId: `test-google-${userId}`,
      })),
    )
    const project = (projectId: string, managerId: string): typeof projects.$inferInsert => ({
      id: projectId,
      name: `PL ${projectId.slice(-2)}`,
      companyName: `PL Corp ${projectId.slice(-2)}`,
      domain: 'ai',
      startDate: new Date('2025-01-01'),
      seniorId: SENIOR,
      managerId,
      currency: 'USD',
      rate: 1000,
    })
    await db.insert(projects).values([project(P1, MANAGER), project(P2, MANAGER_2)])
    await db.insert(transactions).values(ALL_ROWS)
    const settled = (source: string, closing: string): typeof pendingObligations.$inferInsert => ({
      creditorUserId: SENIOR,
      debtorType: 'ADMIN',
      sourceTransactionId: source,
      closingTransactionId: closing,
      amount: '260',
      currency: 'USD',
      status: 'PAID',
    })
    // Income 21's senior IOU closed by row 33, and the production shape: row 47 closes itself.
    await db
      .insert(pendingObligations)
      .values([settled(id('21'), CLOSING_ROW), settled(FLIPPED_IOU_ROW, FLIPPED_IOU_ROW)])
  }, 30_000)

  afterAll(async () => {
    if (!pool) return
    await clear()
    await pool.end()
  })

  it('classifies every seeded row in SQL exactly as classifyRow does', async () => {
    const { rows } = await db.execute(sql`
      SELECT t.id, t.type::text AS type, t.expense_scope::text AS expense_scope,
        t.manager_id, ${PROFIT_CLASS_SQL} AS cls
      FROM transactions t LEFT JOIN users r ON r.id = t.receiver_id
      WHERE t.id IN (${sql.join(
        ALL_ROWS.map((r) => sql`${r.id}`),
        sql`, `,
      )})`)
    expect(rows).toHaveLength(ALL_ROWS.length)
    const receiverOf = new Map(ALL_ROWS.map((r) => [r.id, r.receiverId ?? null]))
    for (const r of rows) {
      const receiverId = receiverOf.get(r.id as string) ?? null
      const expected = classifyRow({
        type: r.type as TransactionType,
        expenseScope: r.expense_scope as ExpenseScope | null,
        receiverRole: receiverId === null ? null : ROLE_OF[receiverId]!,
        managerId: r.manager_id as string | null,
        closesObligation: r.id === CLOSING_ROW || r.id === FLIPPED_IOU_ROW,
      })
      expect({ id: r.id, cls: r.cls }).toEqual({ id: r.id, cls: expected })
    }
  })

  it('sums one manager: counted rows only, per period and currency, negative month kept', async () => {
    expect(await readManagerEarned(db, { managerId: MANAGER })).toEqual([
      // Currency sorts in enum order (USDT, USD, EUR, UAH).
      { managerId: MANAGER, periodMonth: '2026-12', currency: 'USDT', earned: '3.30000033' },
      { managerId: MANAGER, periodMonth: '2026-12', currency: 'USD', earned: '427' },
      { managerId: MANAGER, periodMonth: '2026-12', currency: 'EUR', earned: '2.4420002442' },
      { managerId: MANAGER, periodMonth: '2027-01', currency: 'USD', earned: '-313' },
    ])
  })

  it('keeps managers apart', async () => {
    expect(await readManagerEarned(db, { managerId: MANAGER_2 })).toEqual([
      { managerId: MANAGER_2, periodMonth: '2026-12', currency: 'USD', earned: '450' },
    ])
    const all = await readManagerEarned(db, {})
    const own = all.filter((r) => r.managerId === MANAGER || r.managerId === MANAGER_2)
    expect(own).toHaveLength(5)
  })

  it('nets a project: income and project expense only, no salary, no settlement', async () => {
    // December USD: 740 + 180 + 74 + 180 (row 27, no manager) − 100 = 1074.
    expect(await readProjectNetProfit(db, { projectId: P1 })).toEqual([
      { projectId: P1, periodMonth: '2026-12', currency: 'USDT', netProfit: '10.000001' },
      { projectId: P1, periodMonth: '2026-12', currency: 'USD', netProfit: '1074' },
      { projectId: P1, periodMonth: '2026-12', currency: 'EUR', netProfit: '7.40000074' },
      { projectId: P1, periodMonth: '2027-01', currency: 'USD', netProfit: '-426' },
    ])
  })

  // Backlog 509: every other row above is counted, is no profit row, or has no manager on purpose.
  it('lists the rows a missing snapshot leaves out, and only those', async () => {
    const noShare = row('48', { type: 'EXPENSE', amount: '30', expenseScope: 'PROJECT' })
    await db.insert(transactions).values({ ...noShare, managerSharePercent: null })
    try {
      const own = new Set([...ALL_ROWS.map((r) => r.id), noShare.id])
      const rows = (await readUncountedProfitRows(db)).filter((r) => own.has(r.transactionId))
      const common = {
        managerId: MANAGER,
        projectName: `PL ${P1.slice(-2)}`,
        periodMonth: '2026-12',
        currency: 'USD',
      }
      expect(rows).toEqual([
        {
          ...common,
          transactionId: id('41'),
          type: 'DROP_INCOME',
          amount: '100.000000',
          reason: 'NO_SHARES',
        },
        {
          ...common,
          transactionId: id('48'),
          type: 'EXPENSE',
          amount: '30.000000',
          reason: 'NO_MANAGER_SHARE',
        },
      ])
      const december = (await readManagerEarned(db, { managerId: MANAGER })).find(
        (r) => r.periodMonth === '2026-12' && r.currency === 'USD',
      )
      expect(december?.earned).toBe('427')
    } finally {
      await db.delete(transactions).where(inArray(transactions.id, [id('48')]))
    }
  })
})
