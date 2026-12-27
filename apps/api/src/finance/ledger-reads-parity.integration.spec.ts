import { randomUUID } from 'node:crypto'
import { isNull } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool, type PoolClient } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FinanceSummaryDto, SessionUser } from '@crm/shared'

import type { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import {
  pendingObligations,
  projects,
  transactions,
  transactionStatusEnum,
  transactionTypeEnum,
  users,
} from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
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
 * Backlog 368: the balance, summary and list reads leave most of the ledger in the database. The
 * summary and the balances are checked against small ledgers with totals computed by hand; the
 * list filters in SQL against the same filters in TypeScript over a large random ledger.
 * Everything happens inside one transaction that is rolled back, so other specs neither change the
 * ledger between two reads nor see these rows.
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

const rate = (usdUah: string, eurUah: string, stale = false): ExchangeRateResult => ({
  usdUah,
  usdtUah: usdUah,
  eurUah,
  date: '20261225',
  stale,
})
/** No row of the fixed ledger is priced at the live rate. */
const live = rate('10', '30')
const DAY_RATES = new Map([
  ['20261116', rate('40', '44')], // 1 EUR = 1.1 USD
  ['20261117', rate('50', '60')], // 1 EUR = 1.2 USD
  ['20261118', rate('40', '40', true)],
])
const nbu = {
  getRates: async () => live,
  getRatesForDays: async () => DAY_RATES,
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
const SENIORS = [person('SENIOR'), person('SENIOR')] as const
const DROPS = [person('DROP'), person('DROP')] as const
const JUNIOR = person('JUNIOR')
const HR = person('HR')
const PEOPLE = [ADMIN, FORMER_PARTNER, MANAGER, ...SENIORS, ...DROPS, JUNIOR, HR]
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

type NewRow = typeof transactions.$inferInsert

/** A row of the random ledger the list filters are checked on. */
function ledgerRow(i: number): NewRow {
  // Every type meets every status; the rest is random.
  const type = transactionTypeEnum.enumValues[i % transactionTypeEnum.enumValues.length]!
  const status = random() < 0.4 ? ('PAID' as const) : pick(transactionStatusEnum.enumValues)
  const senderId = pick([null, ...PEOPLE.map((p) => p.id)])
  const receiverId = pick([null, ...PEOPLE.map((p) => p.id)].filter((id) => !id || id !== senderId))
  const txDate = new Date(Date.UTC(2026, Math.floor(random() * 12), 1 + Math.floor(random() * 28)))
  const salaryMonth =
    type === 'SALARY' && random() < 0.8 ? pick(['2026-05', '2026-11', '2026-12']) : null
  return {
    id: randomUUID(),
    type,
    status,
    amount: '10',
    currency: 'USD',
    senderId,
    receiverId,
    // The credited user is the receiver on most rows, another one or nobody on the rest.
    recipientId: random() < 0.6 ? receiverId : pick([null, ...PEOPLE.map((p) => p.id)]),
    projectId: pick([null, PROJECT_ID]),
    managerId: pick([null, MANAGER.id, FORMER_PARTNER.id]),
    salaryMonth,
    txDate,
    periodMonth: periodMonthAtInsert({ type, salaryMonth, txDate }),
    createdBy: ADMIN.id,
    createdAt: new Date(txDate.getTime() + Math.floor(random() * 5e8)),
    deletedAt: random() < 0.15 ? new Date('2026-12-20T00:00:00Z') : null,
  }
}

describe.skipIf(!hasDatabaseUrl())('ledger reads in SQL', () => {
  let pool: Pool
  let client: PoolClient
  let service: DatabaseService
  let balances: BalanceService
  let summary: SummaryService

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env['DATABASE_URL'], max: 1 })
    client = await pool.connect()
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ')
    const db = drizzle(client, { schema })
    service = { db } as unknown as DatabaseService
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
      seniorId: SENIORS[0].id,
    })
  }, 120_000)

  afterAll(async () => {
    await client?.query('ROLLBACK')
    client?.release()
    await pool?.end()
  })

  describe('the transaction list', () => {
    const ledger = Array.from({ length: ROWS }, (_, i) => ledgerRow(i))

    beforeAll(async () => {
      for (let from = 0; from < ROWS; from += 500) {
        await service.db.insert(transactions).values(ledger.slice(from, from + 500))
      }
    }, 120_000)

    it('the seeded ledger holds every type with every status', () => {
      const pairs = new Set(
        ledger.filter((tx) => !tx.deletedAt).map((tx) => `${tx.type} ${tx.status}`),
      )
      expect(pairs.size).toBe(
        transactionTypeEnum.enumValues.length * transactionStatusEnum.enumValues.length,
      )
    })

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
      ['a senior', { seniorId: SENIORS[0].id.toUpperCase() }],
      ['a senior id that is no uuid', { seniorId: 'not-a-uuid' }],
      ['a party', { partyUserId: DROPS[0].id }],
      ['three filters', { type: 'SALARY', status: 'PAID', partyUserId: SENIORS[1].id }],
    ]

    /** The list with no filter in SQL: the TypeScript filters over every row. */
    function listFilteredInMemory(who: SessionUser, filters: TransactionListFilters) {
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
          expect(now, name).toEqual(await listFilteredInMemory(session(who), filters))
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
      await listTransactionsForViewer(counting, session(JUNIOR))
      expect(read.at(-1)).toBeLessThan(ROWS / 4)
    })
  })

  describe('a ledger of its own', () => {
    // Temporary relations hide the real ones from this connection until the savepoint ends.
    beforeEach(async () => {
      await client.query('SAVEPOINT own_ledger')
      for (const table of ['transactions', 'pending_obligations']) {
        await client.query(`CREATE TEMP TABLE ${table} (LIKE public.${table} INCLUDING DEFAULTS)`)
      }
      await client.query(
        'CREATE TEMP VIEW non_deleted_transactions AS SELECT * FROM transactions WHERE deleted_at IS NULL',
      )
    })
    afterEach(async () => {
      await client.query('ROLLBACK TO SAVEPOINT own_ledger')
    })

    /** A PAID USD row of 10 November 2026, unless `tx` says otherwise. */
    const row = (tx: Partial<NewRow> & Pick<NewRow, 'type' | 'amount'>) => {
      const full = {
        id: randomUUID(),
        status: 'PAID' as const,
        currency: 'USD' as const,
        txDate: new Date('2026-11-10T00:00:00Z'),
        createdBy: ADMIN.id,
        ...tx,
      }
      return { ...full, periodMonth: periodMonthAtInsert(full) }
    }

    // viewers[0] is the ADMIN, so this is the full summary and not the one of a MANAGER.
    const viewers = PEOPLE.map((who) => session(who))
    const readSummary = async () => {
      const { adminBalances, dropBalances, ...totals } = (await summary.getSummary(
        viewers[0]!,
      )) as FinanceSummaryDto
      // The database can hold other partners and drops; their balances are 0 on this ledger.
      const mine = new Map(
        [...adminBalances, ...dropBalances].map((line) => [line.userId, line] as const),
      )
      return { totals, of: (who: { id: string }) => mine.get(who.id) }
    }
    const totalEarned = async (who: { id: string }) =>
      (await balances.getTotalEarned(who.id)).totalEarned

    it('a fixed ledger: every total, month, balance and count, computed by hand', async () => {
      const day = (iso: string) => ({ txDate: new Date(iso) })
      const toAdmin = { type: 'ADMIN_INCOME', receiverId: ADMIN.id } as const
      const salary = { type: 'SALARY', currency: 'USDT', senderId: ADMIN.id } as const
      const november = { ...salary, receiverId: JUNIOR.id, salaryMonth: '2026-11' }
      const closing = row({ type: 'SENIOR_INCOME', amount: '500', receiverId: SENIORS[0].id })
      const eur = [
        row({ ...toAdmin, amount: '10', currency: 'EUR', ...day('2026-11-16T00:00:00Z') }), // 11 USD
        row({ ...toAdmin, amount: '10', currency: 'EUR', ...day('2026-11-17T00:00:00Z') }), // 12 USD
      ]
      const own = [
        ...eur,
        row({ ...toAdmin, amount: '100.000001' }),
        row({ ...toAdmin, amount: '200.000002' }),
        // Two people on one row: the balance goes by the recipient, the holding by the receiver.
        // No write path sets a recipient on ADMIN_INCOME; the reader supports it.
        row({ ...toAdmin, amount: '50', receiverId: FORMER_PARTNER.id, recipientId: ADMIN.id }),
        // Unpaid, but the admin balance has no status rule. Both writers insert ADMIN_INCOME as PAID.
        row({ ...toAdmin, amount: '6', status: 'PENDING' }),
        // Income, but not in the hands of the partner.
        row({ ...toAdmin, amount: '4', fundingSource: 'COMPANY_ACCOUNT' }),
        // The period after the last legacy one: income, but not in the legacy holding.
        row({ ...toAdmin, amount: '7', ...day('2026-12-01T00:00:00Z') }),
        row({
          type: 'SENIOR_INCOME',
          amount: '1000',
          receiverId: SENIORS[0].id,
          seniorSharePercent: 26,
        }),
        // Alike but for the obligation it closes, so it is no income of the company.
        closing,
        // Only a sender: the senior himself. Both writers of SENIOR_INCOME set the receiver.
        row({ type: 'SENIOR_INCOME', amount: '70', senderId: SENIORS[1].id }),
        row({ type: 'DROP_INCOME', amount: '300', senderId: ADMIN.id, recipientId: DROPS[1].id }),
        // 10 USD at the stale rate of its day.
        row({
          type: 'EXPENSE',
          amount: '400',
          currency: 'UAH',
          senderId: ADMIN.id,
          ...day('2026-11-18T00:00:00Z'),
        }),
        // Alike but for its day, whose rate makes it 10 USD too.
        row({
          type: 'EXPENSE',
          amount: '500',
          currency: 'UAH',
          senderId: ADMIN.id,
          ...day('2026-11-17T00:00:00Z'),
        }),
        // One salary period, paid in two months of UTC; the third row is already December in Kyiv.
        row({ ...november, amount: '20' }),
        row({ ...november, amount: '30', receiverId: HR.id }),
        row({ ...november, amount: '3', ...day('2026-11-30T23:30:00Z') }),
        row({ ...november, amount: '2', ...day('2026-12-01T00:00:00Z') }),
        row({ ...november, amount: '40', ...day('2026-12-05T00:00:00Z') }),
        row({ type: 'DIVIDEND_TO_ADMIN', amount: '15', recipientId: ADMIN.id }),
        row({ type: 'PAYOUT_ADMIN', amount: '35', receiverId: FORMER_PARTNER.id }),
        row({ type: 'PAYOUT_CONFIRMED', amount: '25', receiverId: FORMER_PARTNER.id }),
        row({ type: 'PAYOUT_DROP', amount: '60', senderId: ADMIN.id, receiverId: DROPS[0].id }),
        row({ type: 'PAYOUT_DROP', amount: '20', senderId: DROPS[0].id }),
        ...(['PENDING', 'PENDING', 'VALIDATED'] as const).map((status) =>
          row({ type: 'DROP_INCOME', amount: '1', status, receiverId: DROPS[0].id }),
        ),
        // No figure reads these two.
        row({ ...november, amount: '8888', status: 'PENDING' }),
        row({ ...toAdmin, amount: '9999', deletedAt: new Date('2026-12-20T00:00:00Z') }),
      ]
      await service.db.insert(transactions).values(own)
      await service.db.insert(pendingObligations).values({
        creditorUserId: SENIORS[0].id,
        debtorType: 'COMPANY',
        sourceTransactionId: randomUUID(),
        closingTransactionId: closing.id,
        amount: '500',
      })

      const { totals, of } = await readSummary()
      expect(totals).toEqual({
        // 11 + 12 + 300.000003 + 50 + 4 + 7 + 1000 + 70 + 300
        totalIncome: 1754.000003,
        totalExpenses: 20,
        totalSalaries: 95,
        netBalance: expect.closeTo(1639.000003, 6),
        stale: true,
        monthly: [
          {
            month: '2026-11',
            income: 1747.000003,
            expenses: 20,
            salaries: 53,
            profit: 1674.000003,
            stale: true,
          },
          { month: '2026-12', income: 7, expenses: 0, salaries: 42, profit: -35, stale: false },
        ],
      })
      // In: 11 + 12 + 300.000003. Out: expenses 20, salaries 95, drop income 300, drop payout 60.
      expect(of(ADMIN)).toMatchObject({ balance: -151.999997, stale: true })
      expect(of(FORMER_PARTNER)).toMatchObject({ balance: 110, stale: false })
      expect(of(DROPS[0])).toMatchObject({ balance: 40, pendingCount: 3, stale: false })
      expect(of(DROPS[1])).toMatchObject({ balance: 0, pendingCount: 0, stale: false })

      // The rows behind it: alike USD rows as one with their exact sum, EUR rows one by one.
      const read = await readSummaryLedger(service.db)
      expect(read.filter((tx) => tx.type === 'ADMIN_INCOME' && tx.count > 1)).toEqual([
        expect.objectContaining({ id: '', currency: 'USD', amount: '300.000003', count: 2 }),
      ])
      const inEur = read.filter((tx) => tx.currency === 'EUR')
      expect(inEur.map((tx) => [tx.id, tx.count]).sort()).toEqual(
        eur.map((tx) => [tx.id, 1]).sort(),
      )

      expect(await balances.getAdminBalance(ADMIN.id)).toEqual({
        balance: 381.000003,
        currency: 'USD',
        // 11 + 12 + 300.000003 + 7, the 50 as the recipient, and the unpaid 6
        breakdown: { income: 386.000003, dividends: 15, expenses: 20 },
        stale: true,
      })
      expect(await balances.getSeniorBalance(SENIORS[0].id)).toMatchObject({
        balance: 760, // 26% of 1000, and the 500 whole
        breakdown: { platform_income: 760 },
        stale: false,
      })
      const earned = await Promise.all(PEOPLE.map(totalEarned))
      expect(earned).toEqual([
        15, // ADMIN: the dividend
        35, // FORMER_PARTNER
        0, // MANAGER
        760, // SENIORS[0]: 26% of 1000, and the 500 whole
        70, // SENIORS[1], as the sender
        40, // DROPS[0]: 60 in, 20 out
        300, // DROPS[1], as the recipient
        65, // JUNIOR: 20 + 3 + 2 + 40
        30, // HR
      ])

      const listed = await listTransactionsForViewer(service.db, viewers[0]!)
      const liveIds = own.filter((tx) => !tx.deletedAt).map((tx) => tx.id)
      expect(listed.map((tx) => tx.id).sort()).toEqual(liveIds.sort())
    })

    it('empty: zeros, and an empty list', async () => {
      const { totals, of } = await readSummary()
      expect(totals).toEqual({
        totalIncome: 0,
        totalExpenses: 0,
        totalSalaries: 0,
        netBalance: 0,
        stale: false,
        monthly: [],
      })
      expect(of(ADMIN)).toMatchObject({ balance: 0, stale: false })
      expect(of(DROPS[0])).toMatchObject({ balance: 0, pendingCount: 0, stale: false })
      for (const who of viewers) {
        expect((await balances.getAdminBalance(who.id)).balance).toBe(0)
        expect((await balances.getSeniorBalance(who.id)).balance).toBe(0)
        expect(await totalEarned(who)).toBe(0)
        expect(await listTransactionsForViewer(service.db, who)).toEqual([])
      }
    })

    // The column is NOT NULL today; the guard in `transactionBusinessMonth` must still name the row.
    it('rows without a date: never folded, and getSummary fails with the id of one', async () => {
      const own = [row({ type: 'EXPENSE', amount: '1' }), row({ type: 'EXPENSE', amount: '2' })]
      const ids = own.map((tx) => tx.id)
      await client.query('ALTER TABLE transactions ALTER COLUMN tx_date DROP NOT NULL')
      await service.db.insert(transactions).values(own)
      expect((await readSummaryLedger(service.db)).map((tx) => tx.count)).toEqual([2])

      await client.query('UPDATE transactions SET tx_date = NULL')
      const alone = await readSummaryLedger(service.db)
      expect(alone.map((tx) => tx.id).sort()).toEqual([...ids].sort())
      await expect(summary.getSummary(viewers[0]!)).rejects.toThrow(
        new RegExp(`transaction (${ids.join('|')}) has a NULL tx_date$`),
      )
    })

    // `ck_transactions_sender_ne_receiver` refuses such a row today, so only this table can hold it.
    it('self-transfers: each row is read once, on both sides of its person', async () => {
      const self = (who: { id: string }) => ({ senderId: who.id, receiverId: who.id })
      await service.db
        .insert(transactions)
        .values([
          row({ type: 'ADMIN_INCOME', amount: '5', ...self(ADMIN) }),
          row({ type: 'PAYOUT_DROP', amount: '10', ...self(DROPS[0]) }),
          row({ type: 'SALARY', amount: '9', ...self(JUNIOR) }),
        ])
      const { totals, of } = await readSummary()
      expect(totals).toMatchObject({ totalIncome: 5, totalSalaries: 9 })
      expect(of(ADMIN)).toMatchObject({ balance: 0 })
      expect(of(DROPS[0])).toMatchObject({ balance: 0 })
      expect((await balances.getAdminBalance(ADMIN.id)).balance).toBe(5)
      expect(await totalEarned(DROPS[0])).toBe(0)
      expect(await totalEarned(JUNIOR)).toBe(9)
      expect(await listTransactionsForViewer(service.db, viewers[0]!)).toHaveLength(3)
      expect(await listTransactionsForViewer(service.db, session(JUNIOR))).toHaveLength(1)
    })
  })
})
