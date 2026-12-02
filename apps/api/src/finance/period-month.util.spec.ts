import { describe, expect, it } from 'vitest'
import {
  LEGACY_LAST_PERIOD_MONTH,
  kyivPeriodMonth,
  latestIncomePeriodMonth,
  periodMonthAtInsert,
  periodMonthEditPatch,
  storedPeriodMonth,
  withPeriodMonth,
} from './period-month.util'

describe('kyivPeriodMonth', () => {
  it('2026-11-30 23:30 Kyiv (21:30Z) is 2026-11', () => {
    expect(kyivPeriodMonth(new Date('2026-11-30T21:30:00Z'))).toBe('2026-11')
  })

  it('2026-12-01 00:30 Kyiv (2026-11-30T22:30Z) is 2026-12, though the UTC month is still 11', () => {
    expect(kyivPeriodMonth(new Date('2026-11-30T22:30:00Z'))).toBe('2026-12')
  })

  it('a business day stored at UTC midnight keeps its own month', () => {
    expect(kyivPeriodMonth(new Date('2026-12-01T00:00:00Z'))).toBe('2026-12')
    expect(kyivPeriodMonth(new Date('2026-11-30T00:00:00Z'))).toBe('2026-11')
  })

  it('summer offset (UTC+3): 2026-06-30T21:30Z is 2026-07 in Kyiv', () => {
    expect(kyivPeriodMonth(new Date('2026-06-30T21:30:00Z'))).toBe('2026-07')
  })
})

describe('periodMonthAtInsert', () => {
  it('SALARY takes its salaryMonth, not the txDate month', () => {
    expect(
      periodMonthAtInsert({
        type: 'SALARY',
        salaryMonth: '2026-11',
        txDate: new Date('2026-12-05T00:00:00Z'),
      }),
    ).toBe('2026-11')
  })

  it('SALARY without a salaryMonth falls back to the Kyiv txDate month', () => {
    expect(
      periodMonthAtInsert({
        type: 'SALARY',
        salaryMonth: null,
        txDate: new Date('2026-11-30T22:30:00Z'),
      }),
    ).toBe('2026-12')
  })

  it('any other type takes the Kyiv txDate month and ignores salaryMonth', () => {
    expect(
      periodMonthAtInsert({
        type: 'EXPENSE',
        salaryMonth: '2026-10',
        txDate: new Date('2026-11-30T21:30:00Z'),
      }),
    ).toBe('2026-11')
    expect(
      periodMonthAtInsert({ type: 'SENIOR_INCOME', txDate: new Date('2026-11-30T22:30:00Z') }),
    ).toBe('2026-12')
  })
})

describe('withPeriodMonth', () => {
  it('keeps every value and adds the insert period', () => {
    const row = { type: 'EXPENSE', amount: '5', txDate: new Date('2026-11-30T22:30:00Z') }
    expect(withPeriodMonth(row)).toEqual({ ...row, periodMonth: '2026-12' })
    expect(
      withPeriodMonth({
        type: 'SALARY',
        salaryMonth: '2026-11',
        txDate: new Date('2026-12-05T00:00:00Z'),
      }).periodMonth,
    ).toBe('2026-11')
  })
})

describe('latestIncomePeriodMonth', () => {
  const fallback = { periodMonth: null, txDate: new Date('2027-01-10T00:00:00Z') }

  it('returns the latest stored period of the batch incomes', () => {
    expect(
      latestIncomePeriodMonth(
        [
          { periodMonth: '2026-10', txDate: new Date('2026-12-20T00:00:00Z') },
          { periodMonth: '2026-11', txDate: new Date('2026-09-01T00:00:00Z') },
          { periodMonth: '2026-09', txDate: new Date('2026-09-01T00:00:00Z') },
        ],
        fallback,
      ),
    ).toBe('2026-11')
  })

  it('an income without a stored period (old-image row) counts by its Kyiv txDate month', () => {
    expect(
      latestIncomePeriodMonth(
        [
          { periodMonth: '2026-10', txDate: new Date('2026-10-01T00:00:00Z') },
          { periodMonth: null, txDate: new Date('2026-11-30T22:30:00Z') },
        ],
        fallback,
      ),
    ).toBe('2026-12')
  })

  it('an empty batch takes the fallback row period, or its Kyiv txDate month', () => {
    expect(latestIncomePeriodMonth([], fallback)).toBe('2027-01')
    expect(
      latestIncomePeriodMonth([], {
        periodMonth: '2026-08',
        txDate: new Date('2027-01-10T00:00:00Z'),
      }),
    ).toBe('2026-08')
  })
})

describe('storedPeriodMonth', () => {
  it('a stored period wins over the txDate month', () => {
    expect(
      storedPeriodMonth({ periodMonth: '2026-11', txDate: new Date('2026-12-03T00:00:00Z') }),
    ).toBe('2026-11')
  })

  it('an old-image row without a period counts by its Kyiv txDate month', () => {
    expect(storedPeriodMonth({ periodMonth: null, txDate: new Date('2026-11-30T22:30:00Z') })).toBe(
      '2026-12',
    )
  })
})

describe('periodMonthEditPatch (ADMIN edit, the cutoff rule)', () => {
  const novIou = {
    type: 'SENIOR_INCOME',
    salaryMonth: null,
    txDate: new Date('2026-12-04T00:00:00Z'),
  }

  it('the cutoff constant is 2026-11', () => {
    expect(LEGACY_LAST_PERIOD_MONTH).toBe('2026-11')
  })

  it('no date or salary month change: nothing to write', () => {
    expect(periodMonthEditPatch(novIou, {})).toEqual({})
  })

  it('a txDate edit on the same side of the cutoff keeps the period (a settled November IOU)', () => {
    expect(periodMonthEditPatch(novIou, { txDate: new Date('2026-12-20T00:00:00Z') })).toEqual({})
    expect(
      periodMonthEditPatch(
        { type: 'EXPENSE', salaryMonth: null, txDate: new Date('2026-10-04T00:00:00Z') },
        { txDate: new Date('2026-11-30T21:30:00Z') },
      ),
    ).toEqual({})
  })

  it('a txDate edit from November into December re-stamps the new month', () => {
    expect(
      periodMonthEditPatch(
        { type: 'EXPENSE', salaryMonth: null, txDate: new Date('2026-11-30T00:00:00Z') },
        { txDate: new Date('2026-11-30T22:30:00Z') },
      ),
    ).toEqual({ periodMonth: '2026-12' })
  })

  it('a txDate edit from December back into November re-stamps the new month', () => {
    expect(periodMonthEditPatch(novIou, { txDate: new Date('2026-11-20T00:00:00Z') })).toEqual({
      periodMonth: '2026-11',
    })
  })

  it('SALARY follows salaryMonth: a cross-cutoff salaryMonth edit re-stamps, a txDate edit does not', () => {
    const salary = {
      type: 'SALARY',
      salaryMonth: '2026-11',
      txDate: new Date('2026-12-05T00:00:00Z'),
    }
    expect(periodMonthEditPatch(salary, { salaryMonth: '2026-12' })).toEqual({
      periodMonth: '2026-12',
    })
    expect(periodMonthEditPatch(salary, { salaryMonth: '2026-10' })).toEqual({})
    expect(periodMonthEditPatch(salary, { txDate: new Date('2026-11-01T00:00:00Z') })).toEqual({})
  })
})
