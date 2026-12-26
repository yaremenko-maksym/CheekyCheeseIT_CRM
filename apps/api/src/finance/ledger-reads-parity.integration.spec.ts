import { randomUUID } from 'node:crypto'
import { isNull } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool, type PoolClient } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FinanceSummaryDto, SessionUser } from '@crm/shared'

import type { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import {
  currencyEnum,
  pendingObligations,
  projects,
  transactions,
  transactionStatusEnum,
  transactionTypeEnum,
  users,
} from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import { LedgerReadsBefore368 } from './__test-helpers__/ledger-reads-before-368'
import { BalanceService } from './balance.service'
import type { ExchangeRateResult, NbuCurrencyService } from './nbu-currency.service'
import { periodMonthAtInsert } from './period-month.util'
import { readSummaryLedger } from './summary-ledger'
import { SummaryService } from './summary.service'
import {
  listTransactionsForViewer,
  type TransactionListFilters,
} from './transaction-list-read.util'

/**
 * Backlog 368: the balance, summary and list reads leave most of the ledger in the database. This
 * spec runs the reads as they were before (`LedgerReadsBefore368`) and as they are now on one
 * seeded ledger and compares every number. Everything happens inside one transaction that is
 * rolled back, so other specs neither change the ledger between two reads nor see these rows.
 */

const ROWS = 3000

/** A small deterministic generator (mulberry32): a failure repeats with the same ledger. */
let seed = 368
function random(): number {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!

// Around each month edge: the last and first hours in UTC and in Kyiv, summer and winter time.
const MONTH_EDGES = [
  '2026-05-31T20:59:59.999Z',
  '2026-05-31T21:00:00.000Z',
  '2026-05-31T23:59:59.999Z',
  '2026-06-01T00:00:00.000Z',
  '2026-11-30T00:00:00.000Z',
  '2026-11-30T21:59:59.999Z',
  '2026-11-30T22:00:00.000Z',
  '2026-11-30T23:59:59.999Z',
  '2026-12-01T00:00:00.000Z',
].map((iso) => new Date(iso))

const live: ExchangeRateResult = {
  usdUah: '41.2345',
  usdtUah: '41.2345',
  eurUah: '47.8912',
  date: '20261225',
  stale: false,
}
/** Another rate for each day; every fifth day is a stale stand-in. */
const nbu = {
  getRates: async () => live,
  getRatesForDays: async (days: readonly string[]) =>
    new Map(
      days.map((date) => {
        const n = Number(date) % 97
        const usdUah = (40 + n / 31).toFixed(4)
        return [
          date,
          { usdUah, usdtUah: usdUah, eurUah: (46 + n / 29).toFixed(4), date, stale: n % 5 === 0 },
        ]
      }),
    ),
} as unknown as NbuCurrencyService

const person = (role: SessionUser['role'], adminUntil: string | null = null) => ({
  id: randomUUID(),
  email: `parity-${randomUUID()}@test.spec`,
  displayName: `Parity ${role}`,
  role,
  adminUntil,
})
const ADMIN = person('ADMIN')
const FORMER_PARTNER = person('MANAGER', '2026-12-01')
const MANAGER = person('MANAGER')
const SENIORS = [person('SENIOR'), person('SENIOR')]
const DROPS = [person('DROP'), person('DROP')]
const PEOPLE = [
  ADMIN,
  FORMER_PARTNER,
  MANAGER,
  ...SENIORS,
  ...DROPS,
  person('JUNIOR'),
  person('HR'),
]
const PROJECT_ID = randomUUID()

const session = (who: (typeof PEOPLE)[number]): SessionUser => ({
  id: who.id,
  email: who.email,
  displayName: who.displayName,
  avatarUrl: null,
  role: who.role,
  seniorSharePercent: 26,
  legalFullName: null,
  locale: 'uk',
})

function ledgerRow(i: number): typeof transactions.$inferInsert {
  // Every type meets every status and every currency; the rest is random.
  const type = transactionTypeEnum.enumValues[i % transactionTypeEnum.enumValues.length]!
  const status = random() < 0.4 ? ('PAID' as const) : pick(transactionStatusEnum.enumValues)
  const senderId = pick([null, ...PEOPLE.map((p) => p.id)])
  const receiverId = pick([null, ...PEOPLE.map((p) => p.id)].filter((id) => !id || id !== senderId))
  const txDate =
    random() < 0.3
      ? pick(MONTH_EDGES)
      : new Date(Date.UTC(2026, Math.floor(random() * 12), 1 + Math.floor(random() * 28)))
  const salaryMonth =
    type === 'SALARY' && random() < 0.8 ? pick(['2026-05', '2026-11', '2026-12']) : null
  const settled = random() < 0.2
  return {
    id: randomUUID(),
    type,
    status,
    amount: pick([
      () => (random() * 9000).toFixed(6),
      () => (random() * 9000).toFixed(2),
      () => '0.000001',
      () => '1234567.891234',
    ])(),
    currency: pick(currencyEnum.enumValues),
    senderId,
    receiverId,
    // The credited user is the receiver on most rows, another one or nobody on the rest.
    recipientId: random() < 0.6 ? receiverId : pick([null, ...PEOPLE.map((p) => p.id)]),
    fundingSource: pick([null, null, 'COMPANY_ACCOUNT' as const, 'ADMIN_PERSONAL' as const]),
    seniorSharePercent: pick([null, 26, 33, 40]),
    projectId: pick([null, PROJECT_ID]),
    managerId: pick([null, MANAGER.id, FORMER_PARTNER.id]),
    ...(settled && {
      settledAmount: (random() * 100).toFixed(6),
      settledCurrency: 'USDT' as const,
    }),
    salaryMonth,
    txDate,
    periodMonth: periodMonthAtInsert({ type, salaryMonth, txDate }),
    createdBy: ADMIN.id,
    createdAt: new Date(txDate.getTime() + Math.floor(random() * 5e8)),
    deletedAt: random() < 0.15 ? new Date('2026-12-20T00:00:00Z') : null,
  }
}

describe.skipIf(!hasDatabaseUrl())('ledger reads in SQL match the in-memory reads', () => {
  let pool: Pool
  let client: PoolClient
  let service: DatabaseService
  let before: LedgerReadsBefore368
  let balances: BalanceService
  let summary: SummaryService
  const ledger = Array.from({ length: ROWS }, (_, i) => ledgerRow(i))

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env['DATABASE_URL'], max: 1 })
    client = await pool.connect()
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ')
    const db = drizzle(client, { schema })
    service = { db } as unknown as DatabaseService
    before = new LedgerReadsBefore368(service, nbu)
    balances = new BalanceService(service, nbu)
    summary = new SummaryService(service, nbu)

    await db.insert(users).values(PEOPLE)
    await db.insert(projects).values({
      id: PROJECT_ID,
      name: 'Parity project',
      companyName: 'Parity company',
      domain: 'AI',
      techStack: '',
      startDate: new Date('2026-01-01T00:00:00Z'),
      rate: 1,
      seniorId: SENIORS[0]!.id,
    })
    for (let from = 0; from < ROWS; from += 500) {
      await db.insert(transactions).values(ledger.slice(from, from + 500))
    }
    // Half of the senior incomes close an obligation, so they are no income of the company.
    const incomes = ledger.filter((tx) => tx.type === 'SENIOR_INCOME')
    await db.insert(pendingObligations).values(
      incomes.map((tx, i) => ({
        creditorUserId: SENIORS[0]!.id,
        debtorType: 'COMPANY' as const,
        sourceTransactionId: tx.id!,
        closingTransactionId: i % 2 === 0 ? tx.id! : null,
        amount: '1',
      })),
    )
  }, 120_000)

  afterAll(async () => {
    await client?.query('ROLLBACK')
    client?.release()
    await pool?.end()
  })

  it('the seeded ledger holds every type with every status, in every currency', () => {
    const live = ledger.filter((tx) => !tx.deletedAt)
    const pairs = new Set(live.map((tx) => `${tx.type} ${tx.status}`))
    const priced = new Set(live.map((tx) => `${tx.type} ${tx.currency}`))
    const types = transactionTypeEnum.enumValues.length
    expect(pairs.size).toBe(types * transactionStatusEnum.enumValues.length)
    expect(priced.size).toBe(types * currencyEnum.enumValues.length)
  })

  it('getSummary: every total, balance, count, month and stale mark', async () => {
    const now = await summary.getSummary(session(ADMIN))
    const then = await before.getSummary()
    expect(now).toEqual(then)
    // The compared answer is not an empty one.
    expect(then.monthly.length).toBeGreaterThanOrEqual(12)
    expect(then.totalIncome).toBeGreaterThan(0)
    expect(then.adminBalances.map((a) => a.userId)).toEqual(
      expect.arrayContaining([ADMIN.id, FORMER_PARTNER.id]),
    )
    expect(then.dropBalances.some((d) => d.balance !== 0 && d.pendingCount > 1)).toBe(true)
  })

  it('getSummary reads the USD and USDT rows folded, the others one by one', async () => {
    const rows = await readSummaryLedger(service.db)
    const folded = rows.filter((tx) => tx.currency === 'USD' || tx.currency === 'USDT')
    const single = rows.filter((tx) => tx.currency !== 'USD' && tx.currency !== 'USDT')
    expect(Math.max(...folded.map((tx) => tx.count))).toBeGreaterThan(1)
    expect(new Set(single.map((tx) => tx.count))).toEqual(new Set([1]))
  })

  it.each(PEOPLE.map((who) => [who.displayName, who] as const))(
    'balances and total earned of %s, in each currency',
    async (_, who) => {
      for (const currency of currencyEnum.enumValues) {
        expect(await balances.getAdminBalance(who.id, currency)).toEqual(
          await before.getAdminBalance(who.id, currency),
        )
        expect(await balances.getSeniorBalance(who.id, currency)).toEqual(
          await before.getSeniorBalance(who.id, currency),
        )
        const earned = await before.getTotalEarned(who.id, currency)
        expect(await balances.getTotalEarned(who.id, currency)).toEqual(earned)
        expect(who === MANAGER || earned.totalEarned !== 0).toBe(true)
      }
    },
  )

  describe('the transaction list', () => {
    const FILTERS: Array<[string, TransactionListFilters]> = [
      ['no filter', {}],
      ['deleted rows', { includeDeleted: true }],
      ['a type', { type: 'SALARY' }],
      ['a type that does not exist', { type: 'NO_SUCH_TYPE' }],
      ['a status', { status: 'PAID' }],
      ['a status that does not exist', { status: 'NO_SUCH_STATUS' }],
      ['a month', { month: '2026-05' }],
      ['a month a MANAGER reads', { month: '2026-12' }],
      ['a project', { projectId: PROJECT_ID.toUpperCase() }],
      ['a project id that is no uuid', { projectId: 'not-a-uuid' }],
      ['a senior', { seniorId: SENIORS[0]!.id.toUpperCase() }],
      ['a senior id that is no uuid', { seniorId: 'not-a-uuid' }],
      ['a party', { partyUserId: DROPS[0]!.id }],
      ['three filters', { type: 'SALARY', status: 'PAID', partyUserId: SENIORS[1]!.id }],
    ]

    /** The list before 368: the same filters over every row the old WHERE let through. */
    function listBefore(who: SessionUser, filters: TransactionListFilters) {
      const all = {
        query: {
          transactions: {
            findMany: (config: Record<string, unknown>) =>
              service.db.query.transactions.findMany({
                ...config,
                where:
                  who.role === 'ADMIN' && filters.includeDeleted
                    ? undefined
                    : isNull(transactions.deletedAt),
              }),
          },
        },
      }
      return listTransactionsForViewer(all as unknown as DatabaseService['db'], who, filters)
    }

    const viewers = PEOPLE.filter((who) => who.role !== 'MANAGER')
    it.each(viewers.map((who) => [who.displayName, who] as const))(
      'answers %s the same rows in the same order for each filter',
      async (_, who) => {
        for (const [name, filters] of FILTERS) {
          const now = await listTransactionsForViewer(service.db, session(who), filters)
          expect(now, name).toEqual(await listBefore(session(who), filters))
        }
      },
      60_000,
    )

    // His rows come from his own scope, so the reference is his whole list, narrowed here.
    it.each([
      ['a MANAGER', MANAGER],
      ['a former partner', FORMER_PARTNER],
    ])('answers %s his whole list, narrowed by each filter', async (_, who) => {
      const read = (filters: TransactionListFilters) =>
        listTransactionsForViewer(service.db, session(who), filters)
      const whole = await read({})
      const parts: string[] = []
      for (const [name, filters] of FILTERS.filter(([, f]) => !f.partyUserId)) {
        const { type, status, month, projectId } = filters
        const expected = whole.filter(
          (tx) =>
            (!type || tx.type === type) &&
            (!status || tx.status === status) &&
            (!month || tx.salaryMonth === month) &&
            (!projectId || tx.projectId === projectId.toLowerCase()),
        )
        expect(await read(filters), name).toEqual(expected)
        if (expected.length > 0 && expected.length < whole.length) parts.push(name)
      }
      // These four leave a part of it, not all or nothing.
      expect(parts).toEqual(
        expect.arrayContaining(['a type', 'a status', 'a month a MANAGER reads', 'a project']),
      )
    })

    it('reads only the rows it answers with', async () => {
      const read: number[] = []
      const counting = {
        query: {
          transactions: {
            findMany: async (
              config: Parameters<typeof service.db.query.transactions.findMany>[0],
            ) => {
              const rows = await service.db.query.transactions.findMany(config)
              read.push(rows.length)
              return rows
            },
          },
        },
      } as unknown as DatabaseService['db']
      for (const [name, filters] of FILTERS) {
        const answered = await listTransactionsForViewer(counting, session(ADMIN), filters)
        expect(read.at(-1), name).toBe(answered.length)
      }
      const junior = PEOPLE.find((who) => who.role === 'JUNIOR')!
      await listTransactionsForViewer(counting, session(junior))
      expect(read.at(-1)).toBeLessThan(ROWS / 4)
    })
  })

  describe('a ledger of its own', () => {
    // Temporary relations hide the real ones from this connection until the savepoint ends.
    beforeEach(async () => {
      await client.query('SAVEPOINT own_ledger')
      await client.query(
        'CREATE TEMP TABLE transactions (LIKE public.transactions INCLUDING DEFAULTS)',
      )
      await client.query(
        'CREATE TEMP VIEW non_deleted_transactions AS SELECT * FROM transactions WHERE deleted_at IS NULL',
      )
    })
    afterEach(async () => {
      await client.query('ROLLBACK TO SAVEPOINT own_ledger')
    })

    const viewers = PEOPLE.map((who) => session(who))
    const compareReads = async () => {
      // viewers[0] is the ADMIN, so this is the full summary and not the one of a MANAGER.
      const now = (await summary.getSummary(viewers[0]!)) as FinanceSummaryDto
      expect(now).toEqual(await before.getSummary())
      for (const who of PEOPLE) {
        expect(await balances.getAdminBalance(who.id, 'USD')).toEqual(
          await before.getAdminBalance(who.id, 'USD'),
        )
        expect(await balances.getSeniorBalance(who.id, 'USD')).toEqual(
          await before.getSeniorBalance(who.id, 'USD'),
        )
        expect(await balances.getTotalEarned(who.id, 'USD')).toEqual(
          await before.getTotalEarned(who.id, 'USD'),
        )
      }
      return now
    }

    it('empty: the same zeros, and an empty list', async () => {
      const now = await compareReads()
      expect(now).toMatchObject({ totalIncome: 0, monthly: [] })
      expect(now.adminBalances.map((a) => a.userId)).toContain(ADMIN.id)
      for (const who of viewers) {
        expect(await listTransactionsForViewer(service.db, who)).toEqual([])
      }
    })

    // The column is NOT NULL today; the guard in `transactionBusinessMonth` must still name the row.
    it('rows without a date: never folded, and getSummary fails with the id of one', async () => {
      const paid = ledger.find((tx) => tx.currency === 'USD' && tx.status === 'PAID')!
      const ids = [randomUUID(), randomUUID()]
      await client.query('ALTER TABLE transactions ALTER COLUMN tx_date DROP NOT NULL')
      await service.db
        .insert(transactions)
        .values(ids.map((id) => ({ ...paid, id, deletedAt: null })))
      expect((await readSummaryLedger(service.db)).map((tx) => tx.count)).toEqual([2])

      await client.query('UPDATE transactions SET tx_date = NULL')
      const alone = await readSummaryLedger(service.db)
      expect(alone.map((tx) => tx.id).sort()).toEqual([...ids].sort())
      await expect(summary.getSummary(viewers[0]!)).rejects.toThrow(
        new RegExp(`transaction (${ids.join('|')}) has a NULL tx_date$`),
      )
    })

    // `ck_transactions_sender_ne_receiver` refuses such a row today, so only this table can hold it.
    it('self-transfers only: the same balances, and one list row for each', async () => {
      const own = ledger
        .filter((tx) => tx.senderId && !tx.deletedAt)
        .slice(0, 400)
        .map((tx) => ({ ...tx, receiverId: tx.senderId }))
      await service.db.insert(transactions).values(own)
      const now = await compareReads()
      expect(now.monthly.length).toBeGreaterThan(0)
      const listed = await listTransactionsForViewer(service.db, viewers[0]!)
      expect(listed.map((tx) => tx.id).sort()).toEqual(own.map((tx) => tx.id).sort())
      const junior = viewers.find((who) => who.role === 'JUNIOR')!
      const his = await listTransactionsForViewer(service.db, junior)
      expect(his).toHaveLength(own.filter((tx) => tx.senderId === junior.id).length)
    })
  })
})
