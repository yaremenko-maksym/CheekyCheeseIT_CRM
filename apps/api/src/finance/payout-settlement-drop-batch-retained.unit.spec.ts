/**
 * SO-1 round 3 (PR #1594): the one-cent dust tolerance of the retained payer IOU is applied once
 * per payout batch, never per snapshot group, so what is left open is exactly total IOU − kept
 * and never depends on the group order. Runs the REAL bookAdminObligations / splitPayerIou on a
 * stub transaction and sums what was booked.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MONEY_SCALE } from '@crm/shared'
import type { SessionUser } from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import type { DrizzleTx } from '../database/types'
import { applyDropProjectPayout, type PaidIncomeTx } from './payout-settlement-drop.util'

// S2 (L-B, licensed breakage): bookAdminObligations now books to the sole ADMIN via resolveSoleAdmin.
vi.mock('./sole-admin', () => ({
  resolveSoleAdmin: vi.fn(async () => ({ id: 'sole-admin-1', walletUsdtErc20: null })),
}))

vi.mock('./senior-share-snapshot.util', () => ({
  resolveSeniorShareSnapshot: vi.fn(async () => ({ value: 26, source: 'TEAM' })),
}))

afterEach(() => vi.clearAllMocks())

function income(over: Partial<PaidIncomeTx>): PaidIncomeTx {
  return {
    id: 'inc',
    projectId: 'proj-1',
    type: 'DROP_INCOME',
    amount: '0',
    currency: 'USDT',
    seniorSharePercent: 26,
    seniorSharePercentSource: 'USER_DEFAULT',
    dropSharePercent: 10,
    dropSharePercentSource: 'PROJECT',
    periodMonth: '2026-12',
    managerId: null,
    managerSharePercent: null,
    managerSharePercentSource: null,
    ...over,
  }
}

/** A transaction that answers the cascade's reads and records every insert. */
function stubTx() {
  const inserted: Array<Record<string, unknown>> = []
  const users = [
    { id: 'drop-1', dropSharePercent: 40 },
    { id: 'senior-1', role: 'SENIOR', seniorSharePercent: 26 },
  ]
  let reads = 0
  let n = 0
  const tx = {
    query: {
      projects: {
        findFirst: vi.fn(async () => ({
          id: 'proj-1',
          dropId: 'drop-1',
          seniorId: 'senior-1',
          managerId: null,
          companyName: 'Acme',
          seniorSharePercentOverride: null,
          dropSharePercentOverride: null,
        })),
      },
      users: { findFirst: vi.fn(async () => users[reads++]) },
    },
    insert: vi.fn(() => ({
      values: vi.fn((v: Record<string, unknown>) => {
        inserted.push(v)
        const row = { id: `row${++n}` }
        return { returning: () => Promise.resolve([row]) }
      }),
    })),
  } as unknown as DrizzleTx
  return { tx, inserted }
}

/** Pays the batch as the drop (it kept income − payable) and sums the drop IOU rows booked. */
async function payAsDrop(incomes: PaidIncomeTx[], incomeAmount: string, payableAmount: string) {
  const { tx, inserted } = stubTx()
  await applyDropProjectPayout(
    tx,
    {} as DatabaseService['db'],
    { incomeAmount, payableAmount, seniorId: 'drop-1' },
    incomes,
    { id: 'admin-1' } as SessionUser,
    'req-1',
    undefined,
  )
  const dropRows = inserted.filter((v) => v['type'] === 'DROP_PENDING_PAYOUT')
  const sum = (status: string) =>
    dropRows
      .filter((v) => v['status'] === status)
      .reduce((s, v) => s + Math.round(Number(v['amount']) * MONEY_SCALE), 0) / MONEY_SCALE
  return {
    retained: sum('PAID'),
    open: sum('PENDING_PAYMENT'),
    openRows: dropRows.filter((v) => v['status'] === 'PENDING_PAYMENT').length,
    retainedRows: dropRows.filter((v) => v['fundingSource'] === 'RETAINED').length,
    // The senior is not the payer: its IOU is never retained, whatever the drop kept.
    seniorRetainedRows: inserted.filter(
      (v) => v['type'] === 'SENIOR_PENDING_PAYOUT' && v['fundingSource'] === 'RETAINED',
    ).length,
  }
}

const bothOrders = (a: PaidIncomeTx, b: PaidIncomeTx) => [
  [a, b],
  [b, a],
]

describe('applyDropProjectPayout — the dust tolerance once per batch (SO-1 round 3)', () => {
  // Drop IOU 100 (1000 at 10%) and 0.005 (0.01 at 50%): total 100.005.
  const big = income({ id: 'a', amount: '1000' })
  const tiny = income({ id: 'b', amount: '0.01', dropSharePercent: 50 })

  it('kept 99.995 of 100.005 (exactly one cent short): 0.01 open in either group order', async () => {
    for (const batch of bothOrders(big, tiny)) {
      const r = await payAsDrop(batch, '1000.01', '900.015')
      expect(r).toMatchObject({ retained: 99.995, open: 0.01 })
    }
  })

  it('kept 99.995 of 100.004 (under one cent short): every group retained whole, nothing open', async () => {
    const tinier = income({ id: 'b', amount: '0.008', dropSharePercent: 50 })
    for (const batch of bothOrders(big, tinier)) {
      const r = await payAsDrop(batch, '1000.008', '900.013')
      expect(r).toEqual({
        retained: 100.004,
        open: 0,
        openRows: 0,
        retainedRows: 2,
        seniorRetainedRows: 0,
      })
    }
  })

  it('a real shortfall across groups: open == total IOU − kept exactly, in either order', async () => {
    // Drop IOU 100 + 50 = 150; the drop kept 99.995 (payable 1000.005): 50.005 open.
    const half = income({ id: 'b', amount: '100', dropSharePercent: 50 })
    for (const batch of bothOrders(big, half)) {
      const r = await payAsDrop(batch, '1100', '1000.005')
      expect(r).toMatchObject({ retained: 99.995, open: 50.005, seniorRetainedRows: 0 })
      // Each group keeps its retained marker row (the open remainder needs its sibling).
      expect(r.retainedRows).toBe(2)
    }
  })

  it('legacy batch, drop share raised 26 -> 40 on $1000: 260 retained, 140 open', async () => {
    const legacy = income({
      id: 'a',
      amount: '1000',
      seniorSharePercent: null,
      dropSharePercent: null,
    })
    const r = await payAsDrop([legacy], '1000', '740')
    expect(r).toEqual({
      retained: 260,
      open: 140,
      openRows: 1,
      retainedRows: 1,
      seniorRetainedRows: 0,
    })
  })
})
