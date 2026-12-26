/**
 * Manager-role plan PR 5b (AC 2, AC 4, owner decision 2026-12-03): the drop-project payout sizes
 * each cut from the incomes' own senior% / drop% snapshots when every income carries them, and
 * keeps the legacy sizing (live senior share, first income's drop%) for a batch with a legacy
 * income. A manager-owned project's incomes carry senior% 0, so the snapshot path books no senior
 * IOU for them; the legacy path books none on a manager-owned project either (spec §4.7).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MONEY_SCALE, roundShareAmount } from '@crm/shared'
import type { SessionUser } from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import type { DrizzleTx } from '../database/types'
import { bookAdminObligations } from './admin-obligations.util'
import { applyDropProjectPayout, type PaidIncomeTx } from './payout-settlement-drop.util'
import { resolveSeniorShareSnapshot } from './senior-share-snapshot.util'

vi.mock('./admin-obligations.util', () => ({
  bookAdminObligations: vi.fn(async () => ({
    seniorAmount: null,
    dropAmount: null,
    retainedAmount: 0,
  })),
}))
vi.mock('./senior-share-snapshot.util', () => ({
  resolveSeniorShareSnapshot: vi.fn(async () => ({ value: 40, source: 'TEAM' })),
}))

function income(over: Partial<PaidIncomeTx> = {}): PaidIncomeTx {
  return {
    id: 'inc-1',
    projectId: 'proj-1',
    type: 'DROP_INCOME',
    amount: '1000.01',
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

function dbtx(project: Record<string, unknown> = {}, seniorRole = 'SENIOR'): DrizzleTx {
  const users = [
    // Live shares differ from every snapshot below: a snapshot path never reads them.
    { id: 'drop-1', dropSharePercent: 3 },
    { id: 'senior-1', role: seniorRole, seniorSharePercent: 40 },
  ]
  let reads = 0
  return {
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
          ...project,
        })),
      },
      // The branch reads the drop first, then the senior.
      users: { findFirst: vi.fn(async () => users[reads++]) },
    },
  } as unknown as DrizzleTx
}

async function pay(
  incomes: PaidIncomeTx[],
  incomeAmount: string,
  tx: DrizzleTx = dbtx(),
): Promise<Array<Parameters<typeof bookAdminObligations>[1]>> {
  await applyDropProjectPayout(
    tx,
    {} as DatabaseService['db'],
    { incomeAmount, payableAmount: '0', seniorId: null },
    incomes,
    { id: 'admin-1' } as SessionUser,
    'req-1',
    undefined,
  )
  return vi.mocked(bookAdminObligations).mock.calls.map((c) => c[1])
}

const scaled = (n: number) => Math.round(n * MONEY_SCALE)

afterEach(() => vi.clearAllMocks())

describe('applyDropProjectPayout — cuts sized from the income snapshots (AC 4)', () => {
  it('a share changed after the declaration does not re-price the income', async () => {
    // Live senior share is 40 (TEAM) and the drop's default is 3; the income says 26 / 10.
    const [call, ...rest] = await pay([income()], '1000.01')
    expect(rest).toEqual([])
    expect(call).toMatchObject({
      incomeAmount: 1000.01,
      payoutRequestId: 'req-1',
      periodMonth: '2026-12',
      notePrefix: 'Drop payout',
      senior: {
        id: 'senior-1',
        role: 'SENIOR',
        shareSnapshot: { value: 26, source: 'USER_DEFAULT' },
      },
      drop: { id: 'drop-1', shareSnapshot: { value: 10, source: 'PROJECT' } },
    })
    // The snapshot path does no live senior-share read (it is needed only on the legacy path).
    expect(resolveSeniorShareSnapshot).not.toHaveBeenCalled()
    // SO-1 round 3: no payer here, so no payer IOU: the batch shortfall is nil (dust), no cap.
    expect(call!.payerKeptAmount).toBeNull()
  })

  it('SO-3: a multi-group batch spends one kept budget across its groups, never more than was kept', async () => {
    vi.mocked(bookAdminObligations)
      .mockResolvedValueOnce({ seniorAmount: 78, dropAmount: 30, retainedAmount: 30 })
      .mockResolvedValueOnce({ seniorAmount: 210, dropAmount: 70, retainedAmount: 70.000001 })
      .mockResolvedValueOnce({ seniorAmount: 0, dropAmount: 0, retainedAmount: 0 })
    const batch = [
      income({ id: 'a', amount: '300' }),
      income({
        id: 'b',
        amount: '700',
        seniorSharePercent: 30,
        seniorSharePercentSource: 'PROJECT',
      }),
      income({ id: 'c', amount: '0', seniorSharePercent: 31, seniorSharePercentSource: 'PROJECT' }),
    ]
    await applyDropProjectPayout(
      dbtx(),
      {} as DatabaseService['db'],
      // The drop paid: it kept 99.99 of its 100 IOU (payable 900.01), one cent short: not dust.
      { incomeAmount: '1000', payableAmount: '900.01', seniorId: 'drop-1' },
      batch,
      { id: 'admin-1' } as SessionUser,
      'req-1',
      undefined,
    )
    const calls = vi.mocked(bookAdminObligations).mock.calls.map((c) => c[1])
    // 99.99 for the first group; 69.99 left after it retained 30; 0 (never negative) after the
    // second retained more than was left. Every split is exact (the tolerance was applied once).
    expect(calls.map((c) => [c.payerId, c.payerKeptAmount, c.payerKeptExact])).toEqual([
      ['drop-1', 99.99, true],
      ['drop-1', 69.99, true],
      ['drop-1', 0, true],
    ])
  })

  it('SO-1 round 3: a batch whose payer IOU total is within one cent of what was kept: no cap on any group', async () => {
    const batch = [
      income({ id: 'a', amount: '300' }),
      income({ id: 'b', amount: '700', dropSharePercent: 20 }),
    ]
    // Drop IOUs 30 + 140 = 170; the drop kept 169.990001 (payable 830.009999): 0.009999 short.
    await applyDropProjectPayout(
      dbtx(),
      {} as DatabaseService['db'],
      { incomeAmount: '1000', payableAmount: '830.009999', seniorId: 'drop-1' },
      batch,
      { id: 'admin-1' } as SessionUser,
      'req-1',
      undefined,
    )
    const calls = vi.mocked(bookAdminObligations).mock.calls.map((c) => c[1])
    expect(calls.map((c) => c.payerKeptAmount)).toEqual([null, null])
    vi.mocked(bookAdminObligations).mockClear()
    // Exactly one cent short is not dust: the budget is spent.
    await applyDropProjectPayout(
      dbtx(),
      {} as DatabaseService['db'],
      { incomeAmount: '1000', payableAmount: '830.01', seniorId: 'drop-1' },
      batch,
      { id: 'admin-1' } as SessionUser,
      'req-1',
      undefined,
    )
    expect(vi.mocked(bookAdminObligations).mock.calls[0]?.[1].payerKeptAmount).toBe(169.99)
  })

  it('AC 2: the company keeps gross × (1 − senior% − drop%) = gross − the IOUs, money-exact', async () => {
    const [call] = await pay([income()], '1000.01')
    const gross = call!.incomeAmount
    const ious =
      roundShareAmount(gross, call!.senior!.shareSnapshot.value) +
      roundShareAmount(gross, call!.drop!.shareSnapshot.value)
    expect(scaled(gross) - scaled(ious)).toBe(scaled(gross * (1 - 0.26 - 0.1)))
    expect(scaled(gross) - scaled(ious)).toBe(640_006_400)
  })

  it('a mixed-% batch books one IOU pair per snapshot group, split by the incomes own amounts', async () => {
    const calls = await pay(
      [
        income({ id: 'a', amount: '300' }),
        income({
          id: 'b',
          amount: '700',
          seniorSharePercent: 30,
          seniorSharePercentSource: 'PROJECT',
        }),
      ],
      '1000',
    )
    expect(
      calls.map((c) => [c.incomeAmount, c.senior?.shareSnapshot, c.drop?.shareSnapshot]),
    ).toEqual([
      [300, { value: 26, source: 'USER_DEFAULT' }, { value: 10, source: 'PROJECT' }],
      [700, { value: 30, source: 'PROJECT' }, { value: 10, source: 'PROJECT' }],
    ])
    // The groups never book more or less than the request's gross.
    expect(calls.reduce((s, c) => s + scaled(c.incomeAmount), 0)).toBe(scaled(1000))
  })

  it('a 0% snapshot with a source books the $0 IOUs, as the legacy path does (CR-H-1)', async () => {
    const [call] = await pay(
      [
        income({
          seniorSharePercent: 0,
          seniorSharePercentSource: 'PROJECT',
          dropSharePercent: 0,
          dropSharePercentSource: 'PROJECT',
        }),
      ],
      '50',
    )
    expect(call).toMatchObject({
      incomeAmount: 50,
      senior: { id: 'senior-1', shareSnapshot: { value: 0, source: 'PROJECT' } },
      drop: { id: 'drop-1', shareSnapshot: { value: 0, source: 'PROJECT' } },
    })
  })

  it('a 0 snapshot without a source (no cut) books no IOU for that cut', async () => {
    const [call] = await pay(
      [
        income({
          seniorSharePercent: 0,
          seniorSharePercentSource: null,
          dropSharePercent: 0,
          dropSharePercentSource: null,
        }),
      ],
      '50',
    )
    expect(call).toMatchObject({ incomeAmount: 50, senior: null, drop: null })
  })

  it('a positive snapshot without a source is booked as USER_DEFAULT', async () => {
    const [call] = await pay(
      [income({ seniorSharePercentSource: null, dropSharePercentSource: null })],
      '50',
    )
    expect(call!.senior!.shareSnapshot).toEqual({ value: 26, source: 'USER_DEFAULT' })
    expect(call!.drop!.shareSnapshot).toEqual({ value: 10, source: 'USER_DEFAULT' })
  })

  it('an ADMIN senior gets no IOU even when the snapshot says otherwise', async () => {
    const [call] = await pay([income()], '50', dbtx({}, 'ADMIN'))
    expect(call!.senior).toBeNull()
    expect(call!.drop).not.toBeNull()
  })

  it('refuses a mixed-% batch across currencies and books nothing', async () => {
    await expect(
      pay(
        [income({ id: 'a' }), income({ id: 'b', currency: 'EUR', seniorSharePercent: 30 })],
        '100',
      ),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_PAYOUT_MIXED_SHARE_CURRENCIES' } })
    expect(bookAdminObligations).not.toHaveBeenCalled()
  })

  it('keeps the senior% + drop% > 100 guard per group', async () => {
    await expect(pay([income({ seniorSharePercent: 95 })], '50')).rejects.toThrow()
    expect(bookAdminObligations).not.toHaveBeenCalled()
  })
})

describe('applyDropProjectPayout — legacy batch keeps the legacy sizing', () => {
  it('one income without a snapshot sends the whole batch through the live senior share', async () => {
    const calls = await pay(
      [income(), income({ id: 'old', seniorSharePercent: null, seniorSharePercentSource: null })],
      '2000',
    )
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      incomeAmount: 2000,
      senior: { shareSnapshot: { value: 40, source: 'TEAM' } },
      drop: { shareSnapshot: { value: 10, source: 'PROJECT' } },
    })
    expect(resolveSeniorShareSnapshot).toHaveBeenCalled()
  })

  it('a mixed-currency batch with a legacy income is not refused: it is never grouped', async () => {
    const calls = await pay(
      [
        income({ id: 'a' }),
        income({ id: 'b', currency: 'EUR', seniorSharePercent: 30 }),
        income({ id: 'old', seniorSharePercent: null, seniorSharePercentSource: null }),
      ],
      '300',
    )
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ incomeAmount: 300 })
  })
})

describe('applyDropProjectPayout — manager-owned project (owner decision 2026-12-03)', () => {
  const managerOwned = () => dbtx({ seniorId: 'senior-1', managerId: 'senior-1' }, 'MANAGER')

  it('snapshot path: the 0 / null senior snapshot its incomes carry books no senior IOU', async () => {
    const [call] = await pay(
      [income({ seniorSharePercent: 0, seniorSharePercentSource: null })],
      '100',
      managerOwned(),
    )
    expect(call!.senior).toBeNull()
    expect(call!.drop).toMatchObject({ shareSnapshot: { value: 10, source: 'PROJECT' } })
  })

  it('snapshot path: sizes from the row snapshot only, never the live manager-owned state', async () => {
    // An income stamped before the project turned manager-owned keeps the cut it was declared with.
    const [call] = await pay([income()], '100', managerOwned())
    expect(call!.senior).toEqual({
      id: 'senior-1',
      role: 'MANAGER',
      shareSnapshot: { value: 26, source: 'USER_DEFAULT' },
    })
  })

  it('legacy path: a manager-owned project books no senior IOU (senior% always 0)', async () => {
    const calls = await pay(
      [income({ seniorSharePercent: null, seniorSharePercentSource: null })],
      '100',
      managerOwned(),
    )
    expect(calls).toHaveLength(1)
    expect(calls[0]!.senior).toBeNull()
    expect(calls[0]!.drop).toMatchObject({
      id: 'drop-1',
      shareSnapshot: { value: 10, source: 'PROJECT' },
    })
  })

  it('a mixed legacy + snapshot batch on a manager-owned project books no senior IOU', async () => {
    // The first income carries a 26% senior snapshot: the null comes from the project, not the rows.
    const calls = await pay(
      [income(), income({ id: 'old', seniorSharePercent: null, seniorSharePercentSource: null })],
      '2000',
      managerOwned(),
    )
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      incomeAmount: 2000,
      senior: null,
      drop: { id: 'drop-1', shareSnapshot: { value: 10, source: 'PROJECT' } },
    })
  })

  it('legacy path: a project whose manager is not its senior keeps the live senior share', async () => {
    const [call] = await pay(
      [income({ seniorSharePercent: null, seniorSharePercentSource: null })],
      '100',
      dbtx({ seniorId: 'senior-1', managerId: 'manager-9' }),
    )
    expect(call!.senior).toEqual({
      id: 'senior-1',
      role: 'SENIOR',
      shareSnapshot: { value: 40, source: 'TEAM' },
    })
  })
})
