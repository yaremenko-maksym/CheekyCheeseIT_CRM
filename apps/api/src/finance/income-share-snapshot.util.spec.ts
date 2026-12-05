import { beforeEach, describe, expect, it, vi } from 'vitest'

const resolveSeniorShareSnapshot = vi.fn()
vi.mock('./senior-share-snapshot.util', () => ({
  resolveSeniorShareSnapshot: (...args: unknown[]) => resolveSeniorShareSnapshot(...args),
}))

import type { DatabaseService } from '../database/database.service'
import {
  NO_DROP_CUT,
  NO_SENIOR_CUT,
  carriesShareSnapshots,
  currencyClass,
  groupBatchByShareSnapshot,
  isManagerOwnedProject,
  mixesSharesAcrossCurrencies,
  owesSeniorCut,
  resolveDropCutSnapshot,
  resolveSeniorCutSnapshot,
  type SnapshotIncomeRow,
} from './income-share-snapshot.util'

const db = {} as DatabaseService['db']

function row(over: Partial<SnapshotIncomeRow> = {}): SnapshotIncomeRow {
  return {
    amount: '100',
    currency: 'USDT',
    seniorSharePercent: 26,
    seniorSharePercentSource: 'USER_DEFAULT',
    dropSharePercent: 5,
    dropSharePercentSource: 'USER_DEFAULT',
    ...over,
  }
}

describe('isManagerOwnedProject', () => {
  it('is true only when the senior is the project manager', () => {
    expect(isManagerOwnedProject({ seniorId: 'm', managerId: 'm' })).toBe(true)
    expect(isManagerOwnedProject({ seniorId: 's', managerId: 'm' })).toBe(false)
    expect(isManagerOwnedProject({ seniorId: 's', managerId: null })).toBe(false)
    expect(isManagerOwnedProject({ seniorId: null, managerId: null })).toBe(false)
  })
})

describe('carriesShareSnapshots', () => {
  it('starts with the first month after the legacy cutoff', () => {
    expect(carriesShareSnapshots('2026-11')).toBe(false)
    expect(carriesShareSnapshots('2026-10')).toBe(false)
    expect(carriesShareSnapshots('2026-12')).toBe(true)
    expect(carriesShareSnapshots('2027-01')).toBe(true)
  })
})

describe('owesSeniorCut', () => {
  const project = { seniorId: 's', managerId: 'm' }
  it('owes a non-ADMIN senior on a project the manager does not own', () => {
    expect(owesSeniorCut(project, { role: 'SENIOR' })).toBe(true)
  })
  it('never owes an ADMIN partner', () => {
    expect(owesSeniorCut(project, { role: 'ADMIN' })).toBe(false)
  })
  it('never owes on a manager-owned project', () => {
    expect(owesSeniorCut({ seniorId: 'm', managerId: 'm' }, { role: 'MANAGER' })).toBe(false)
  })
})

describe('resolveSeniorCutSnapshot', () => {
  beforeEach(() => resolveSeniorShareSnapshot.mockReset())

  it('resolves the senior share when the company owes the senior', async () => {
    resolveSeniorShareSnapshot.mockResolvedValue({ value: 30, source: 'TEAM' })
    const project = { seniorId: 's', managerId: null, seniorSharePercentOverride: 40 }
    const senior = { id: 's', role: 'SENIOR', seniorSharePercent: 26 }
    await expect(resolveSeniorCutSnapshot(db, project, senior)).resolves.toEqual({
      value: 30,
      source: 'TEAM',
    })
    expect(resolveSeniorShareSnapshot).toHaveBeenCalledWith(db, project, senior)
  })

  it('is 0 on a manager-owned project, whatever override the project carries', async () => {
    const project = { seniorId: 'm', managerId: 'm', seniorSharePercentOverride: 40 }
    await expect(
      resolveSeniorCutSnapshot(db, project, { id: 'm', role: 'MANAGER', seniorSharePercent: 26 }),
    ).resolves.toEqual(NO_SENIOR_CUT)
    expect(resolveSeniorShareSnapshot).not.toHaveBeenCalled()
  })

  it('is 0 for an ADMIN senior', async () => {
    const project = { seniorId: 'a', managerId: null, seniorSharePercentOverride: null }
    await expect(
      resolveSeniorCutSnapshot(db, project, { id: 'a', role: 'ADMIN', seniorSharePercent: 26 }),
    ).resolves.toEqual({ value: 0, source: null })
    expect(resolveSeniorShareSnapshot).not.toHaveBeenCalled()
  })
})

describe('resolveDropCutSnapshot', () => {
  it('resolves the drop share on a project with a drop', () => {
    expect(
      resolveDropCutSnapshot({ dropId: 'd', dropSharePercentOverride: 7 }, { dropSharePercent: 3 }),
    ).toEqual({ value: 7, source: 'PROJECT' })
    expect(
      resolveDropCutSnapshot(
        { dropId: 'd', dropSharePercentOverride: null },
        { dropSharePercent: 3 },
      ),
    ).toEqual({ value: 3, source: 'USER_DEFAULT' })
  })
  it('is 0 on a project without a drop', () => {
    expect(
      resolveDropCutSnapshot(
        { dropId: null, dropSharePercentOverride: 7 },
        { dropSharePercent: 3 },
      ),
    ).toEqual(NO_DROP_CUT)
  })
  it('is 0 when the drop user is missing', () => {
    expect(resolveDropCutSnapshot({ dropId: 'd', dropSharePercentOverride: 7 }, null)).toEqual({
      value: 0,
      source: null,
    })
  })
})

describe('currencyClass', () => {
  it('counts USD and USDT as one currency', () => {
    expect(currencyClass('USD')).toBe('USDT')
    expect(currencyClass('USDT')).toBe('USDT')
    expect(currencyClass('UAH')).toBe('UAH')
  })
})

describe('groupBatchByShareSnapshot', () => {
  it('returns null for an empty batch', () => {
    expect(groupBatchByShareSnapshot(100, [])).toBeNull()
  })

  it('returns null when any income lacks a senior% snapshot (legacy)', () => {
    expect(groupBatchByShareSnapshot(200, [row(), row({ seniorSharePercent: null })])).toBeNull()
  })

  it('returns null when any income lacks a drop% snapshot (legacy)', () => {
    expect(groupBatchByShareSnapshot(200, [row(), row({ dropSharePercent: null })])).toBeNull()
  })

  it('gives a uniform batch the whole gross in one group', () => {
    expect(
      groupBatchByShareSnapshot(250.5, [row({ amount: '100' }), row({ amount: '150.5' })]),
    ).toEqual([
      {
        gross: 250.5,
        senior: { value: 26, source: 'USER_DEFAULT' },
        drop: { value: 5, source: 'USER_DEFAULT' },
      },
    ])
  })

  it('splits a mixed-% batch by the incomes own amounts', () => {
    const groups = groupBatchByShareSnapshot(400, [
      row({ amount: '100', seniorSharePercent: 26 }),
      row({ amount: '300', seniorSharePercent: 30, seniorSharePercentSource: 'PROJECT' }),
    ])
    expect(groups).toEqual([
      {
        gross: 100,
        senior: { value: 26, source: 'USER_DEFAULT' },
        drop: { value: 5, source: 'USER_DEFAULT' },
      },
      {
        gross: 300,
        senior: { value: 30, source: 'PROJECT' },
        drop: { value: 5, source: 'USER_DEFAULT' },
      },
    ])
  })

  it('groups by the source too, and sums the weights of one group', () => {
    const groups = groupBatchByShareSnapshot(60, [
      row({ amount: '10', dropSharePercentSource: 'PROJECT' }),
      row({ amount: '20' }),
      row({ amount: '30', dropSharePercentSource: 'PROJECT' }),
    ])
    expect(groups?.map((g) => [g.gross, g.drop.source])).toEqual([
      [40, 'PROJECT'],
      [20, 'USER_DEFAULT'],
    ])
  })

  it('puts the rounding residual on the last group so the groups sum to the gross', () => {
    const groups = groupBatchByShareSnapshot(100, [
      row({ amount: '1', seniorSharePercent: 10 }),
      row({ amount: '1', seniorSharePercent: 20 }),
      row({ amount: '1', seniorSharePercent: 30 }),
    ])!
    expect(groups.map((g) => g.gross)).toEqual([33.333333, 33.333333, 33.333334])
    const sumScaled = groups.reduce((s, g) => s + Math.round(g.gross * 1_000_000), 0)
    expect(sumScaled).toBe(100_000_000)
  })

  it('splits a gross that differs from the incomes sum (converted request) by proportion', () => {
    const groups = groupBatchByShareSnapshot(50, [
      row({ amount: '1000', currency: 'UAH', seniorSharePercent: 10 }),
      row({ amount: '3000', currency: 'UAH', seniorSharePercent: 20 }),
    ])!
    expect(groups.map((g) => g.gross)).toEqual([12.5, 37.5])
  })

  it('maps an unknown source to null and keeps a 0 snapshot as 0', () => {
    const [g] = groupBatchByShareSnapshot(10, [
      row({
        seniorSharePercent: 0,
        seniorSharePercentSource: null,
        dropSharePercentSource: 'TEAM',
      }),
    ])!
    expect(g).toEqual({
      gross: 10,
      senior: { value: 0, source: null },
      drop: { value: 5, source: null },
    })
  })

  it('gives every group 0 when all incomes are 0 (no division by zero)', () => {
    const groups = groupBatchByShareSnapshot(0, [
      row({ amount: '0', seniorSharePercent: 10 }),
      row({ amount: '0', seniorSharePercent: 20 }),
    ])!
    expect(groups.map((g) => g.gross)).toEqual([0, 0])
  })
})

describe('groupBatchByShareSnapshot — senior sources', () => {
  it.each(['PROJECT', 'TEAM', 'USER_DEFAULT'] as const)('keeps the senior source %s', (source) => {
    const [g] = groupBatchByShareSnapshot(10, [row({ seniorSharePercentSource: source })])!
    expect(g!.senior).toEqual({ value: 26, source })
  })
  it('maps an unknown senior source to null', () => {
    const [g] = groupBatchByShareSnapshot(10, [row({ seniorSharePercentSource: 'BOGUS' })])!
    expect(g!.senior).toEqual({ value: 26, source: null })
  })
})

describe('mixesSharesAcrossCurrencies', () => {
  it('is false for one share pair across currencies', () => {
    expect(mixesSharesAcrossCurrencies([row(), row({ currency: 'UAH' })])).toBe(false)
  })
  it('is false for mixed shares in one currency (USD counts as USDT)', () => {
    expect(
      mixesSharesAcrossCurrencies([row(), row({ currency: 'USD', seniorSharePercent: 30 })]),
    ).toBe(false)
  })
  it('is true for mixed senior shares across currencies', () => {
    expect(
      mixesSharesAcrossCurrencies([row(), row({ currency: 'UAH', seniorSharePercent: 30 })]),
    ).toBe(true)
  })
  it('is true for mixed drop shares across currencies', () => {
    expect(
      mixesSharesAcrossCurrencies([row(), row({ currency: 'EUR', dropSharePercent: 7 })]),
    ).toBe(true)
  })
  it('ignores an income with a drop% but no senior% snapshot', () => {
    expect(
      mixesSharesAcrossCurrencies([
        row(),
        row({ currency: 'UAH', seniorSharePercent: null, dropSharePercent: 9 }),
      ]),
    ).toBe(false)
  })
  it('ignores legacy incomes without snapshots', () => {
    expect(
      mixesSharesAcrossCurrencies([
        row(),
        row({ currency: 'UAH', seniorSharePercent: null, dropSharePercent: null }),
      ]),
    ).toBe(false)
    expect(
      mixesSharesAcrossCurrencies([
        row(),
        row({ currency: 'UAH', seniorSharePercent: 30, dropSharePercent: null }),
      ]),
    ).toBe(false)
  })
})
