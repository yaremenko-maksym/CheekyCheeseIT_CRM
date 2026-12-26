/**
 * Unit tests for TransactionsService.getSeniorSummary — RBAC guard + the pure
 * aggregation math (senior-share computation).
 *
 * The KPI math here is deterministic JS over rows the service reads via the
 * Drizzle relational-query API (`db.query.<entity>.findMany/findFirst`), so it
 * is honestly unit-testable with a hand-rolled stub that returns canned rows —
 * no Postgres needed. The end-to-end self-scoping / 403 guarantees against a
 * REAL request + real RBAC guards live in `senior-summary.integration.spec.ts`
 * (real Fastify + JwtAuthGuard + RolesGuard + real crm_qa).
 *
 * What stays here (DB-independent, fast):
 *   - RBAC (AC2): JUNIOR / HR / DROP → ForbiddenException, thrown
 *     BEFORE any DB access; SENIOR / ADMIN → resolve.
 *   - Senior-share math (AC1): seniorShareIncome = Σ amount * sharePercent/100
 *     over PAID SENIOR_INCOME, split total vs this-month by txDate ?? createdAt.
 *   - pendingPayouts = Σ payableAmount of own PENDING payout_requests.
 *   - activeProjects share% resolution (project override wins; else user default).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { seniorSummarySchema, type SessionUser } from '@crm/shared'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { FinanceSummaryController } from './transactions.controller'
import { visibleProjects } from '../database/schema'

function user(role: SessionUser['role'], id = `${role.toLowerCase()}-1`): SessionUser {
  return {
    id,
    role,
    displayName: `Test ${role}`,
    email: `${id}@test.com`,
    avatarUrl: null,
    avatarDocumentId: null,
    seniorSharePercent: 26,
  }
}

type AnyRow = Record<string, unknown>

interface StubData {
  projects?: AnyRow[]
  selfUser?: AnyRow | undefined
  paidIncome?: AnyRow[]
  payoutRequests?: AnyRow[]
  teamMembers?: AnyRow[]
}

/**
 * Minimal DatabaseService stub for the relational-query path used by
 * getSeniorSummary. Each `query.<entity>` exposes findMany/findFirst returning
 * the canned rows. `teamMembers.findMany` feeds findActiveTeamsForUser (we keep
 * it empty so the share resolver falls through to project-override / default).
 */
function makeService(data: StubData = {}): TransactionsService {
  const dbStub = {
    db: {
      query: {
        users: { findFirst: () => Promise.resolve(data.selfUser) },
        transactions: {
          findMany: () => Promise.resolve(data.paidIncome ?? []),
        },
        payoutRequests: { findMany: () => Promise.resolve(data.payoutRequests ?? []) },
        teamMembers: { findMany: () => Promise.resolve(data.teamMembers ?? []) },
      },
      // task-project-draft-status: the "active own projects" read goes through
      // the `visibleProjects` VIEW, not the relational-query API.
      select: () => ({
        from: (table: unknown) => {
          if (table === visibleProjects) {
            return { where: () => ({ orderBy: () => Promise.resolve(data.projects ?? []) }) }
          }
          throw new Error('getSeniorSummary reads only visibleProjects through select()')
        },
      }),
    },
  }
  return makeTransactionsService({ db: dbStub as never })
}

// The service reads "this month" from the real clock on the KYIV business clock
// (`kyivDayOf(new Date())`). A real clock made this spec red for the last 2-3 UTC
// hours of every month (Kyiv already in the next month), so the clock is pinned
// to a mid-month instant where the UTC and Kyiv months agree, and the fixtures
// below derive from it. The month-boundary behaviour is pinned separately.
const now = new Date('2026-06-15T12:00:00.000Z')
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
})
afterAll(() => {
  vi.useRealTimers()
})

const thisMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 15))
const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15))
const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 15))

describe('getSeniorSummary — RBAC guard (AC2)', () => {
  const forbiddenRoles: SessionUser['role'][] = ['JUNIOR', 'HR', 'DROP']

  for (const role of forbiddenRoles) {
    it(`throws ForbiddenException for ${role} (before any DB access)`, async () => {
      // Stub whose query access throws — proves the guard fires BEFORE any read.
      const throwingDb = {
        db: {
          query: {
            projects: {
              findMany: () => {
                throw new Error('DB must not be queried for forbidden roles')
              },
            },
          },
        },
      }
      const svc = makeTransactionsService({ db: throwingDb as never })
      await expect(svc.getSeniorSummary(user(role))).rejects.toMatchObject({
        response: { code: 'FINANCE_SENIOR_SUMMARY_FORBIDDEN', statusCode: 403 },
      })
    })
  }

  it('resolves for SENIOR', async () => {
    const svc = makeService({ selfUser: { seniorSharePercent: 26 } })
    await expect(svc.getSeniorSummary(user('SENIOR'))).resolves.toBeDefined()
  })

  it('resolves for ADMIN', async () => {
    const svc = makeService({ selfUser: { seniorSharePercent: 26 } })
    await expect(svc.getSeniorSummary(user('ADMIN'))).resolves.toBeDefined()
  })
})

describe('getSeniorSummary — empty state maps to zero KPI', () => {
  it('returns zeroed shape when the senior has nothing', async () => {
    const svc = makeService({ selfUser: { seniorSharePercent: 26 } })
    const r = await svc.getSeniorSummary(user('SENIOR'))
    // task-senior-stats-block: earningsStats is part of the shape now. With no
    // income the history is an all-zero 8-month run and progress is 0/0.
    expect(r.activeProjects).toEqual({ count: 0, items: [] })
    expect(r.seniorShareIncome).toEqual({ total: 0, thisMonth: 0, currency: 'USD' })
    expect(r.pendingPayouts).toEqual({ count: 0, amount: 0 })
    expect(r.earningsStats.lastMonthIncome).toBe(0)
    expect(r.earningsStats.monthlyHistory).toHaveLength(8)
    expect(r.earningsStats.monthlyHistory.every((p) => p.amount === 0)).toBe(true)
    expect(r.earningsStats.companyIncomeProgress).toEqual({ received: 0, total: 0 })
  })
})

// task-senior-stats-block — pure month-math + arrival-progress unit coverage.
describe('getSeniorSummary — earningsStats month math (AC4)', () => {
  const monthKey = (d: Date): string =>
    `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
  const thisKey = monthKey(now)
  const lastKey = monthKey(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)))

  it('lastMonthIncome sums ONLY shares dated in the previous calendar month', async () => {
    const svc = makeService({
      selfUser: { seniorSharePercent: 26 },
      paidIncome: [
        // this month: 1000 * 0.40 = 400 → NOT in lastMonth
        {
          amount: '1000',
          seniorSharePercent: 40,
          txDate: thisMonth,
          createdAt: thisMonth,
          projectId: 'p1',
        },
        // last month: 500 * 0.30 = 150 → lastMonthIncome
        {
          amount: '500',
          seniorSharePercent: 30,
          txDate: lastMonth,
          createdAt: lastMonth,
          projectId: 'p2',
        },
      ],
    })
    const r = await svc.getSeniorSummary(user('SENIOR'))
    expect(r.earningsStats.lastMonthIncome).toBeCloseTo(150, 6)
  })

  it('monthlyHistory is an 8-month contiguous run, newest=this, prev=last', async () => {
    const svc = makeService({
      selfUser: { seniorSharePercent: 26 },
      paidIncome: [
        {
          amount: '1000',
          seniorSharePercent: 40,
          txDate: thisMonth,
          createdAt: thisMonth,
          projectId: 'p1',
        },
        {
          amount: '500',
          seniorSharePercent: 30,
          txDate: lastMonth,
          createdAt: lastMonth,
          projectId: 'p2',
        },
      ],
    })
    const r = await svc.getSeniorSummary(user('SENIOR'))
    const hist = r.earningsStats.monthlyHistory
    expect(hist).toHaveLength(8)
    expect(hist[hist.length - 1]!.month).toBe(thisKey)
    expect(hist[hist.length - 1]!.amount).toBeCloseTo(400, 6)
    expect(hist[hist.length - 2]!.month).toBe(lastKey)
    expect(hist[hist.length - 2]!.amount).toBeCloseTo(150, 6)
    // strictly increasing month keys (no gaps / no dupes)
    for (let i = 1; i < hist.length; i++) {
      expect(hist[i]!.month > hist[i - 1]!.month).toBe(true)
    }
  })

  it('companyIncomeProgress: received counts ONLY active projects with income THIS month', async () => {
    const svc = makeService({
      selfUser: { seniorSharePercent: 26 },
      projects: [
        { id: 'p1', name: 'A', companyName: 'Acme', seniorSharePercentOverride: null },
        { id: 'p2', name: 'B', companyName: 'Globex', seniorSharePercentOverride: null },
        { id: 'p3', name: 'C', companyName: 'Initech', seniorSharePercentOverride: null },
      ],
      paidIncome: [
        // p1 got income THIS month → counts
        {
          amount: '100',
          seniorSharePercent: 26,
          txDate: thisMonth,
          createdAt: thisMonth,
          projectId: 'p1',
        },
        // p2 only got income LAST month → does NOT count toward received
        {
          amount: '100',
          seniorSharePercent: 26,
          txDate: lastMonth,
          createdAt: lastMonth,
          projectId: 'p2',
        },
        // p3 has no income at all
      ],
    })
    const r = await svc.getSeniorSummary(user('SENIOR'))
    expect(r.earningsStats.companyIncomeProgress.total).toBe(3)
    expect(r.earningsStats.companyIncomeProgress.received).toBe(1)
  })

  it('future-dated income does not leak into this-month income or company arrival progress', async () => {
    const svc = makeService({
      selfUser: { seniorSharePercent: 26 },
      projects: [
        { id: 'p-current', name: 'Current', companyName: 'Acme', seniorSharePercentOverride: null },
        { id: 'p-future', name: 'Future', companyName: 'Globex', seniorSharePercentOverride: null },
      ],
      paidIncome: [
        {
          amount: '100',
          seniorSharePercent: 25,
          txDate: thisMonth,
          createdAt: thisMonth,
          projectId: 'p-current',
        },
        {
          amount: '400',
          seniorSharePercent: 25,
          txDate: nextMonth,
          createdAt: nextMonth,
          projectId: 'p-future',
        },
      ],
    })

    const r = await svc.getSeniorSummary(user('SENIOR'))
    expect(r.seniorShareIncome.total).toBeCloseTo(125, 6)
    expect(r.seniorShareIncome.thisMonth).toBeCloseTo(25, 6)
    expect(r.earningsStats.companyIncomeProgress).toEqual({ received: 1, total: 2 })
  })

  it('uses half-open month boundaries for current and previous income', async () => {
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
    const nextMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
    const lastMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
    const beforeLastMonth = new Date(lastMonthStart.getTime() - 1)

    const svc = makeService({
      selfUser: { seniorSharePercent: 100 },
      paidIncome: [
        { amount: '10', seniorSharePercent: 100, txDate: monthStart, createdAt: monthStart },
        {
          amount: '20',
          seniorSharePercent: 100,
          txDate: nextMonthStart,
          createdAt: nextMonthStart,
        },
        {
          amount: '30',
          seniorSharePercent: 100,
          txDate: lastMonthStart,
          createdAt: lastMonthStart,
        },
        {
          amount: '40',
          seniorSharePercent: 100,
          txDate: beforeLastMonth,
          createdAt: beforeLastMonth,
        },
      ],
    })

    const r = await svc.getSeniorSummary(user('SENIOR'))
    expect(r.seniorShareIncome.total).toBeCloseTo(100, 6)
    expect(r.seniorShareIncome.thisMonth).toBeCloseTo(10, 6)
    expect(r.earningsStats.lastMonthIncome).toBeCloseTo(30, 6)
  })

  describe('at the month boundary (last UTC day 23:30 = Kyiv 1st 01:30)', () => {
    afterEach(() => {
      vi.setSystemTime(now)
    })

    it('"this month" is the Kyiv month, not the UTC month', async () => {
      // 2026-11-30T23:30Z is 2026-12-01 01:30 in Kyiv (EET, UTC+2).
      vi.setSystemTime(new Date('2026-11-30T23:30:00.000Z'))
      const dec1 = new Date('2026-12-01T00:00:00.000Z')
      const nov15 = new Date('2026-11-15T00:00:00.000Z')
      const oct15 = new Date('2026-10-15T00:00:00.000Z')
      const svc = makeService({
        selfUser: { seniorSharePercent: 100 },
        paidIncome: [
          { amount: '10', seniorSharePercent: 100, txDate: dec1, createdAt: dec1 },
          { amount: '20', seniorSharePercent: 100, txDate: nov15, createdAt: nov15 },
          { amount: '40', seniorSharePercent: 100, txDate: oct15, createdAt: oct15 },
        ],
      })

      const r = await svc.getSeniorSummary(user('SENIOR'))
      expect(r.seniorShareIncome.total).toBeCloseTo(70, 6)
      expect(r.seniorShareIncome.thisMonth).toBeCloseTo(10, 6)
      expect(r.earningsStats.lastMonthIncome).toBeCloseTo(20, 6)
      const hist = r.earningsStats.monthlyHistory
      expect(hist[hist.length - 1]!.month).toBe('2026-12')
      expect(hist[hist.length - 2]!.month).toBe('2026-11')
    })

    it('"this month" is the Kyiv month in summer time too (UTC+3)', async () => {
      // 2026-06-30T21:30Z is 2026-07-01 00:30 in Kyiv (EEST, UTC+3).
      vi.setSystemTime(new Date('2026-06-30T21:30:00.000Z'))
      const jul1 = new Date('2026-07-01T00:00:00.000Z')
      const jun15 = new Date('2026-06-15T00:00:00.000Z')
      const may15 = new Date('2026-05-15T00:00:00.000Z')
      const svc = makeService({
        selfUser: { seniorSharePercent: 100 },
        paidIncome: [
          { amount: '10', seniorSharePercent: 100, txDate: jul1, createdAt: jul1 },
          { amount: '20', seniorSharePercent: 100, txDate: jun15, createdAt: jun15 },
          { amount: '40', seniorSharePercent: 100, txDate: may15, createdAt: may15 },
        ],
      })

      const r = await svc.getSeniorSummary(user('SENIOR'))
      expect(r.seniorShareIncome.total).toBeCloseTo(70, 6)
      expect(r.seniorShareIncome.thisMonth).toBeCloseTo(10, 6)
      expect(r.earningsStats.lastMonthIncome).toBeCloseTo(20, 6)
      const hist = r.earningsStats.monthlyHistory
      expect(hist[hist.length - 1]!.month).toBe('2026-07')
      expect(hist[hist.length - 2]!.month).toBe('2026-06')
    })
  })

  it('received never exceeds total: income on a now-archived/non-active project is ignored', async () => {
    const svc = makeService({
      selfUser: { seniorSharePercent: 26 },
      // Only p1 is an active project, but income exists on a stale id `p-old`.
      projects: [{ id: 'p1', name: 'A', companyName: 'Acme', seniorSharePercentOverride: null }],
      paidIncome: [
        {
          amount: '100',
          seniorSharePercent: 26,
          txDate: thisMonth,
          createdAt: thisMonth,
          projectId: 'p1',
        },
        {
          amount: '100',
          seniorSharePercent: 26,
          txDate: thisMonth,
          createdAt: thisMonth,
          projectId: 'p-old',
        },
      ],
    })
    const r = await svc.getSeniorSummary(user('SENIOR'))
    expect(r.earningsStats.companyIncomeProgress.total).toBe(1)
    expect(r.earningsStats.companyIncomeProgress.received).toBe(1)
    expect(r.earningsStats.companyIncomeProgress.received).toBeLessThanOrEqual(
      r.earningsStats.companyIncomeProgress.total,
    )
  })

  it('multiple incomes from the SAME project this month count the project ONCE', async () => {
    const svc = makeService({
      selfUser: { seniorSharePercent: 26 },
      projects: [
        { id: 'p1', name: 'A', companyName: 'Acme', seniorSharePercentOverride: null },
        { id: 'p2', name: 'B', companyName: 'Globex', seniorSharePercentOverride: null },
      ],
      paidIncome: [
        {
          amount: '100',
          seniorSharePercent: 26,
          txDate: thisMonth,
          createdAt: thisMonth,
          projectId: 'p1',
        },
        {
          amount: '200',
          seniorSharePercent: 26,
          txDate: thisMonth,
          createdAt: thisMonth,
          projectId: 'p1',
        },
      ],
    })
    const r = await svc.getSeniorSummary(user('SENIOR'))
    expect(r.earningsStats.companyIncomeProgress.received).toBe(1)
    expect(r.earningsStats.companyIncomeProgress.total).toBe(2)
  })
})

describe('getSeniorSummary — senior-share income math (AC1)', () => {
  it('sums amount * seniorSharePercent/100 over PAID SENIOR_INCOME (total + this month)', async () => {
    const svc = makeService({
      selfUser: { seniorSharePercent: 26 },
      paidIncome: [
        // share snapshot 30% this month: 1000 * 0.30 = 300
        { amount: '1000', seniorSharePercent: 30, txDate: thisMonth, createdAt: thisMonth },
        // share snapshot 25% last month: 800 * 0.25 = 200 (total only)
        { amount: '800', seniorSharePercent: 25, txDate: lastMonth, createdAt: lastMonth },
        // null snapshot → falls back to user default 26%: 500 * 0.26 = 130 this month
        { amount: '500', seniorSharePercent: null, txDate: thisMonth, createdAt: thisMonth },
      ],
    })
    const r = await svc.getSeniorSummary(user('SENIOR'))
    // total = 300 + 200 + 130 = 630
    expect(r.seniorShareIncome.total).toBeCloseTo(630, 6)
    // this month = 300 + 130 = 430
    expect(r.seniorShareIncome.thisMonth).toBeCloseTo(430, 6)
    expect(r.seniorShareIncome.currency).toBe('USD')
  })

  it('refuses a NULL txDate instead of using createdAt for the month (backlog 338)', async () => {
    const svc = makeService({
      selfUser: { seniorSharePercent: 50 },
      paidIncome: [
        {
          id: 'inc-undated',
          amount: '200',
          seniorSharePercent: 50,
          txDate: null,
          createdAt: thisMonth,
        },
      ],
    })
    await expect(svc.getSeniorSummary(user('SENIOR'))).rejects.toThrow(
      'transactionBusinessMonth: transaction inc-undated has a NULL tx_date',
    )
  })

  it('ignores non-finite amounts defensively', async () => {
    const svc = makeService({
      selfUser: { seniorSharePercent: 26 },
      paidIncome: [{ amount: 'not-a-number', seniorSharePercent: 26, createdAt: thisMonth }],
    })
    const r = await svc.getSeniorSummary(user('SENIOR'))
    expect(r.seniorShareIncome.total).toBe(0)
  })
})

describe('getSeniorSummary — pendingPayouts (AC1)', () => {
  it('counts own PENDING payout_requests and sums payableAmount', async () => {
    const svc = makeService({
      selfUser: { seniorSharePercent: 26 },
      payoutRequests: [
        { payableAmount: '740' },
        { payableAmount: '260.5' },
        { payableAmount: 'bogus' }, // non-finite → skipped from sum but still counted as a row
      ],
    })
    const r = await svc.getSeniorSummary(user('SENIOR'))
    expect(r.pendingPayouts.count).toBe(3)
    expect(r.pendingPayouts.amount).toBeCloseTo(1000.5, 6)
  })
})

describe('getSeniorSummary — activeProjects share% resolution (AC1)', () => {
  it('project override wins; else falls back to user default', async () => {
    const svc = makeService({
      selfUser: { seniorSharePercent: 26 },
      projects: [
        { id: 'p1', name: 'Proj One', companyName: 'Acme', seniorSharePercentOverride: 40 },
        { id: 'p2', name: 'Proj Two', companyName: 'Globex', seniorSharePercentOverride: null },
      ],
    })
    const r = await svc.getSeniorSummary(user('SENIOR'))
    expect(r.activeProjects.count).toBe(2)
    expect(r.activeProjects.items[0]).toEqual({
      id: 'p1',
      name: 'Proj One',
      companyName: 'Acme',
      sharePercent: 40,
    })
    expect(r.activeProjects.items[1]!.sharePercent).toBe(26)
  })

  it('his team’s share comes before his own default, an archived team’s does not', async () => {
    const share = async (archivedAt: Date | null) => {
      const svc = makeService({
        selfUser: { seniorSharePercent: 26 },
        teamMembers: [{ team: { id: 't1', seniorSharePercentOverride: 33, archivedAt } }],
        projects: [
          { id: 'p1', name: 'Proj One', companyName: 'Acme', seniorSharePercentOverride: 40 },
          { id: 'p2', name: 'Proj Two', companyName: 'Globex', seniorSharePercentOverride: null },
        ],
      })
      const { activeProjects } = await svc.getSeniorSummary(user('SENIOR'))
      return activeProjects.items.map((p: { sharePercent: number }) => p.sharePercent)
    }
    expect(await share(null)).toEqual([40, 33])
    expect(await share(new Date())).toEqual([40, 26])
  })

  // The income of such a project is stamped 0 (`resolveSeniorCut`), so the card says 0 too.
  it('an ADMIN who is the senior of a project gets no senior cut', async () => {
    const svc = makeService({
      selfUser: { seniorSharePercent: 26 },
      projects: [
        { id: 'p1', name: 'Proj One', companyName: 'Acme', seniorSharePercentOverride: 40 },
        { id: 'p2', name: 'Proj Two', companyName: 'Globex', seniorSharePercentOverride: null },
      ],
    })
    const r = await svc.getSeniorSummary(user('ADMIN'))
    expect(r.activeProjects.items).toMatchObject([{ sharePercent: 0 }, { sharePercent: 0 }])
  })
})

describe('GET /finance/senior-summary — keys a tab opened before the release still requires', () => {
  it('sends both dead salary keys and a body the current client accepts', async () => {
    const controller = new FinanceSummaryController(
      makeService({ selfUser: { seniorSharePercent: 26 } }),
      {} as never,
    )

    const body = await controller.getSeniorSummary(user('SENIOR'))

    expect(body).toMatchObject({
      mySalaryStatus: null,
      mySalaryState: { state: 'NOT_CONFIGURED' },
    })
    expect(Object.keys(seniorSummarySchema.parse(body)).sort()).toEqual([
      'activeProjects',
      'earningsStats',
      'pendingPayouts',
      'seniorShareIncome',
    ])
  })
})
