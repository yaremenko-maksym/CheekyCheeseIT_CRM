/**
 * Manager-role plan PR 9a (AC 4): `getTotalEarned` for a MANAGER. A former admin partner
 * (`adminUntil` set) keeps the admin earnings of the legacy periods (`periodMonth <= '2026-11'`,
 * the ADMIN branch's types); after the cutoff he is paid by `MANAGER_PAYOUT`. Nothing is counted
 * twice across the cutoff, and a December admin row never counts for him.
 */
import { describe, expect, it } from 'vitest'
import { BalanceService } from './balance.service'

const ME = 'manager-1'
const OTHER = 'someone-else'

let seq = 0
function tx(over: Record<string, unknown>) {
  seq += 1
  return {
    id: `tx-${seq}`,
    type: 'PAYOUT_ADMIN',
    status: 'PAID',
    amount: '100',
    currency: 'USD',
    senderId: null,
    receiverId: ME,
    recipientId: null,
    projectId: null,
    seniorSharePercent: null,
    fundingSource: null,
    periodMonth: '2026-11',
    txDate: new Date('2026-11-10T00:00:00Z'),
    ...over,
  }
}

function svc(rows: unknown[], user: { role: string; adminUntil: string | null }) {
  const drizzleClient = {
    query: {
      users: { findFirst: async () => ({ id: ME, displayName: 'M', ...user }) },
    },
    select: () => ({ from: () => ({ where: async () => rows }) }),
  }
  const nbu = {
    getRates: async () => ({ usdUah: '40', usdtUah: '40', eurUah: '44', date: 'live' }),
  }
  return new BalanceService({ db: drizzleClient } as never, nbu as never)
}

const FORMER_ADMIN = { role: 'MANAGER', adminUntil: '2026-11-30' }
const HIRED_MANAGER = { role: 'MANAGER', adminUntil: null }

describe('BalanceService.getTotalEarned — MANAGER (AC 4)', () => {
  it.each(['PAYOUT_ADMIN', 'DIVIDEND_TO_ADMIN', 'ADMIN_INCOME_CASH', 'ADMIN_INCOME_CRYPTO'])(
    'a former admin keeps a legacy-period %s paid to him',
    async (type) => {
      const r = await svc([tx({ type })], FORMER_ADMIN).getTotalEarned(ME)
      expect(r.role).toBe('MANAGER')
      expect(r.totalEarned).toBe(100)
      expect(r.breakdown).toEqual({ admin_income: 100 })
    },
  )

  it("an admin-type row of a period after '2026-11' is not his admin income", async () => {
    const r = await svc([tx({ periodMonth: '2026-12' })], FORMER_ADMIN).getTotalEarned(ME)
    expect(r.totalEarned).toBe(0)
  })

  it('a manager hired after the cutoff has no admin income, even on a legacy row', async () => {
    const r = await svc([tx({})], HIRED_MANAGER).getTotalEarned(ME)
    expect(r.totalEarned).toBe(0)
  })

  it('counts a MANAGER_PAYOUT paid to him after the cutoff', async () => {
    const r = await svc(
      [tx({ type: 'MANAGER_PAYOUT', periodMonth: '2026-12', amount: '40' })],
      HIRED_MANAGER,
    ).getTotalEarned(ME)
    expect(r.breakdown).toEqual({ manager_payout: 40 })
    expect(r.totalEarned).toBe(40)
  })

  it('sums both sides of the cutoff once each, and skips rows that are not his', async () => {
    const rows = [
      tx({ amount: '100' }),
      tx({ type: 'MANAGER_PAYOUT', periodMonth: '2026-12', amount: '40' }),
      tx({ type: 'MANAGER_PAYOUT', periodMonth: '2026-11', amount: '7' }),
      tx({ receiverId: OTHER, amount: '1000' }),
      tx({ type: 'MANAGER_PAYOUT', periodMonth: '2027-01', receiverId: OTHER, amount: '1000' }),
      tx({ status: 'PENDING', amount: '1000' }),
      tx({ type: 'SALARY', amount: '1000' }),
    ]
    const r = await svc(rows, FORMER_ADMIN).getTotalEarned(ME)
    expect(r.breakdown).toEqual({ admin_income: 100, manager_payout: 40 })
    expect(r.totalEarned).toBe(140)
  })

  it('reads the recipient as recipientId ?? receiverId', async () => {
    const rows = [
      tx({ receiverId: OTHER, recipientId: ME, amount: '5' }),
      tx({
        type: 'MANAGER_PAYOUT',
        periodMonth: '2026-12',
        receiverId: OTHER,
        recipientId: ME,
        amount: '3',
      }),
    ]
    const r = await svc(rows, FORMER_ADMIN).getTotalEarned(ME)
    expect(r.totalEarned).toBe(8)
  })

  it('an ADMIN still counts admin income of every period', async () => {
    const r = await svc([tx({ periodMonth: '2026-12' })], {
      role: 'ADMIN',
      adminUntil: null,
    }).getTotalEarned(ME)
    expect(r.breakdown).toEqual({ admin_income: 100 })
  })

  it('an ADMIN does not count a MANAGER_PAYOUT', async () => {
    const r = await svc([tx({ type: 'MANAGER_PAYOUT', periodMonth: '2026-12' })], {
      role: 'ADMIN',
      adminUntil: null,
    }).getTotalEarned(ME)
    expect(r.totalEarned).toBe(0)
  })
})
