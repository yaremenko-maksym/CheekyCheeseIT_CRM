/**
 * PR 1572 review round 2, S2-5: the IOU period fallback of the drop-project branch. The
 * branch always has an income (its project comes from one), so `latestIncomePeriodMonth`
 * never returns undefined through the service; the fallback is reached only by stubbing it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import type { DrizzleTx } from '../database/types'
import { bookCompanyObligations } from './company-obligations.util'
import { latestIncomePeriodMonth } from './period-month.util'
import { applyDropProjectPayout, type PaidIncomeTx } from './payout-settlement-drop.util'

vi.mock('./company-obligations.util', () => ({ bookCompanyObligations: vi.fn() }))
vi.mock('./senior-share-snapshot.util', () => ({
  resolveSeniorShareSnapshot: vi.fn(async () => ({ value: 26, source: 'USER_DEFAULT' })),
}))
vi.mock('./period-month.util', async (importOriginal) => {
  const original = await importOriginal<typeof import('./period-month.util')>()
  return { ...original, latestIncomePeriodMonth: vi.fn(original.latestIncomePeriodMonth) }
})

const income: PaidIncomeTx = {
  id: 'inc-1',
  projectId: 'proj-1',
  type: 'DROP_INCOME',
  amount: '1000',
  currency: 'USDT',
  seniorSharePercent: null,
  seniorSharePercentSource: null,
  dropSharePercent: 10,
  dropSharePercentSource: 'PROJECT',
  periodMonth: '2026-10',
  managerId: null,
  managerSharePercent: null,
  managerSharePercentSource: null,
}

function dbtx(): DrizzleTx {
  const users: Record<string, unknown> = {
    'drop-1': { id: 'drop-1', dropSharePercent: 7 },
    'senior-1': { id: 'senior-1', role: 'SENIOR', seniorSharePercent: 26 },
  }
  let userReads = 0
  return {
    query: {
      projects: {
        findFirst: vi.fn(async () => ({
          id: 'proj-1',
          dropId: 'drop-1',
          seniorId: 'senior-1',
          companyName: 'Acme',
          seniorSharePercentOverride: null,
          dropSharePercentOverride: null,
        })),
      },
      // The branch reads the drop first, then the senior.
      users: { findFirst: vi.fn(async () => users[userReads++ === 0 ? 'drop-1' : 'senior-1']) },
    },
  } as unknown as DrizzleTx
}

async function run(
  paymentTxDate: Date | undefined,
  payableAmount = '900',
): Promise<string | undefined> {
  await applyDropProjectPayout(
    dbtx(),
    {} as DatabaseService['db'],
    { incomeAmount: '1000', payableAmount, seniorId: 'drop-1' },
    [income],
    { id: 'admin-1' } as SessionUser,
    'req-1',
    paymentTxDate,
  )
  return vi.mocked(bookCompanyObligations).mock.calls[0]?.[1].periodMonth
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  // Kyiv: 2026-12-10, a month neither date below falls in.
  vi.setSystemTime(new Date('2026-12-10T12:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('applyDropProjectPayout — IOU period', () => {
  it("the batch's latest income period, not the payment date", async () => {
    expect(await run(new Date('2026-11-05T00:00:00Z'))).toBe('2026-10')
  })

  it('no batch period: the Kyiv month of the payment date, never the clock', async () => {
    vi.mocked(latestIncomePeriodMonth).mockReturnValueOnce(undefined)
    // 2026-11-30 23:30 in Kyiv (UTC+2): still November.
    expect(await run(new Date('2026-11-30T21:30:00Z'))).toBe('2026-11')
  })

  it('no batch period and no payment date: the Kyiv month the IOU is booked in', async () => {
    vi.mocked(latestIncomePeriodMonth).mockReturnValueOnce(undefined)
    expect(await run(undefined)).toBe('2026-12')
  })
})

// Manager-role plan PR 7a (design §4.4a): the IOUs carry the batch's manager snapshot.
describe('applyDropProjectPayout — manager snapshot', () => {
  async function managerOf(incomes: PaidIncomeTx[]) {
    await applyDropProjectPayout(
      dbtx(),
      {} as DatabaseService['db'],
      { incomeAmount: '1000', payableAmount: '900', seniorId: 'drop-1' },
      incomes,
      { id: 'admin-1' } as SessionUser,
      'req-1',
      undefined,
    )
    return vi.mocked(bookCompanyObligations).mock.calls[0]?.[1].manager
  }
  const mine = { managerId: 'mgr-1', managerSharePercent: 20, managerSharePercentSource: 'PROJECT' }

  it('every income after the cutoff names one manager: the IOUs copy it', async () => {
    expect(await managerOf([{ ...income, ...mine, periodMonth: '2026-12' }])).toEqual(mine)
  })

  it('a batch of the old model (2026-11): the IOUs carry no manager', async () => {
    expect(await managerOf([{ ...income, ...mine, periodMonth: '2026-11' }])).toEqual({
      managerId: null,
      managerSharePercent: null,
      managerSharePercentSource: null,
    })
  })
})

describe('applyDropProjectPayout — retained share (owner decision 2026-12-05)', () => {
  it("books with the payout request's payer, so an IOU to the payer is booked retained", async () => {
    await run(undefined)
    expect(vi.mocked(bookCompanyObligations).mock.calls[0]?.[1].payerId).toBe('drop-1')
  })

  it('legacy sizing passes what the payer kept: income minus payable, in minor units (SR-H-1)', async () => {
    await run(undefined)
    expect(vi.mocked(bookCompanyObligations).mock.calls[0]?.[1].payerKeptAmount).toBe(100)
    vi.mocked(bookCompanyObligations).mockClear()
    await run(undefined, '899.999999')
    expect(vi.mocked(bookCompanyObligations).mock.calls[0]?.[1].payerKeptAmount).toBe(100.000001)
  })
})
