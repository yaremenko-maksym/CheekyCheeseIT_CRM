import { describe, expect, it } from 'vitest'

import {
  assertBatchOnOneSideOfCutoff,
  batchManagerSnapshot,
  canWriteBatchCash,
  incomeManagerSnapshot,
} from './cash-manager-snapshot.util'

const M1 = 'manager-1'
const M2 = 'manager-2'

function income(over: Partial<Parameters<typeof batchManagerSnapshot>[0][number]> = {}) {
  return {
    managerId: M1,
    managerSharePercent: 20,
    managerSharePercentSource: 'PROJECT',
    periodMonth: '2026-12',
    ...over,
  }
}

const NONE = { managerId: null, managerSharePercent: null, managerSharePercentSource: null }

describe('incomeManagerSnapshot', () => {
  it('copies exactly the three snapshot columns of the income', () => {
    expect(incomeManagerSnapshot({ ...income(), id: 'x' } as never)).toEqual({
      managerId: M1,
      managerSharePercent: 20,
      managerSharePercentSource: 'PROJECT',
    })
  })
})

describe('batchManagerSnapshot', () => {
  it('an empty batch has no manager', () => {
    expect(batchManagerSnapshot([])).toEqual(NONE)
  })

  it('one manager after the cutoff, one share: the batch carries that snapshot', () => {
    expect(batchManagerSnapshot([income(), income({ periodMonth: '2027-01' })])).toEqual({
      managerId: M1,
      managerSharePercent: 20,
      managerSharePercentSource: 'PROJECT',
    })
  })

  it('one manager, different percents: the manager stays, the share is dropped', () => {
    expect(batchManagerSnapshot([income(), income({ managerSharePercent: 30 })])).toEqual({
      managerId: M1,
      managerSharePercent: null,
      managerSharePercentSource: null,
    })
  })

  it('one manager, same percent but a different source: the share is dropped', () => {
    expect(
      batchManagerSnapshot([income(), income({ managerSharePercentSource: 'USER_DEFAULT' })]),
    ).toEqual({ managerId: M1, managerSharePercent: null, managerSharePercentSource: null })
  })

  it('two managers: no manager', () => {
    expect(batchManagerSnapshot([income(), income({ managerId: M2 })])).toEqual(NONE)
  })

  it('the first income has no manager: no manager', () => {
    expect(batchManagerSnapshot([income({ managerId: null }), income()])).toEqual(NONE)
  })

  it('a later income has no manager: no manager', () => {
    expect(batchManagerSnapshot([income(), income({ managerId: null })])).toEqual(NONE)
  })

  it('an income of the old model (2026-11) gives the batch no manager', () => {
    expect(batchManagerSnapshot([income({ periodMonth: '2026-11' })])).toEqual(NONE)
    expect(batchManagerSnapshot([income(), income({ periodMonth: '2026-11' })])).toEqual(NONE)
  })

  it('the first month after the cutoff (2026-12) keeps the manager', () => {
    expect(batchManagerSnapshot([income({ periodMonth: '2026-12' })]).managerId).toBe(M1)
  })
})

describe('assertBatchOnOneSideOfCutoff (AC 2)', () => {
  it('passes a batch all on or before 2026-11', () => {
    expect(() =>
      assertBatchOnOneSideOfCutoff([{ periodMonth: '2026-10' }, { periodMonth: '2026-11' }]),
    ).not.toThrow()
  })

  it('passes a batch all on or after 2026-12', () => {
    expect(() =>
      assertBatchOnOneSideOfCutoff([{ periodMonth: '2026-12' }, { periodMonth: '2027-02' }]),
    ).not.toThrow()
  })

  it('passes an empty batch', () => {
    expect(() => assertBatchOnOneSideOfCutoff([])).not.toThrow()
  })

  it('refuses 2026-11 together with 2026-12 with 400 FINANCE_PAYOUT_MIXED_CUTOFF_PERIODS', () => {
    let caught: unknown
    try {
      assertBatchOnOneSideOfCutoff([{ periodMonth: '2026-11' }, { periodMonth: '2026-12' }])
    } catch (error) {
      caught = error
    }
    const error = caught as { getStatus: () => number; getResponse: () => { code: string } }
    expect(error.getStatus()).toBe(400)
    expect(error.getResponse().code).toBe('FINANCE_PAYOUT_MIXED_CUTOFF_PERIODS')
  })
})

describe('canWriteBatchCash (AC 3)', () => {
  const admin = { id: 'admin', role: 'ADMIN' }
  const manager = { id: M1, role: 'MANAGER' }

  it('ADMIN always', () => {
    expect(canWriteBatchCash(admin, [{ managerId: M2 }, { managerId: null }])).toBe(true)
    expect(canWriteBatchCash(admin, [])).toBe(true)
  })

  it('MANAGER when every income carries his own snapshot', () => {
    expect(canWriteBatchCash(manager, [{ managerId: M1 }, { managerId: M1 }])).toBe(true)
  })

  it('MANAGER not when one income is another manager’s or has none', () => {
    expect(canWriteBatchCash(manager, [{ managerId: M1 }, { managerId: M2 }])).toBe(false)
    expect(canWriteBatchCash(manager, [{ managerId: M1 }, { managerId: null }])).toBe(false)
  })

  it('MANAGER not for an empty batch', () => {
    expect(canWriteBatchCash(manager, [])).toBe(false)
  })

  it('no other role, even with a matching id', () => {
    for (const role of ['SENIOR', 'JUNIOR', 'HR', 'DROP']) {
      expect(canWriteBatchCash({ id: M1, role }, [{ managerId: M1 }])).toBe(false)
    }
  })
})
