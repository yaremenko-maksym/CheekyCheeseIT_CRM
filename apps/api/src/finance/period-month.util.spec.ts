import { describe, expect, it } from 'vitest'
import {
  LEGACY_LAST_PERIOD_MONTH,
  kyivPeriodMonth,
  latestIncomePeriodMonth,
  periodMonthAtInsert,
  periodMonthEditPatch,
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
    const row = { type: 'EXPENSE' as const, amount: '5', txDate: new Date('2026-11-30T22:30:00Z') }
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
  it('returns the latest stored period of the batch incomes', () => {
    expect(
      latestIncomePeriodMonth([
        { periodMonth: '2026-10' },
        { periodMonth: '2026-11' },
        { periodMonth: '2026-09' },
      ]),
    ).toBe('2026-11')
  })

  it('an empty batch has no period: the caller decides', () => {
    expect(latestIncomePeriodMonth([])).toBeUndefined()
  })

  it('a single income is its own latest, whatever its position', () => {
    expect(latestIncomePeriodMonth([{ periodMonth: '2026-08' }])).toBe('2026-08')
    expect(latestIncomePeriodMonth([{ periodMonth: '2026-11' }, { periodMonth: '2026-10' }])).toBe(
      '2026-11',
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

  it('SO-7: a November IOU settled in December (stored 2026-11, December date) stays 2026-11 under either date edit', () => {
    const stored = { periodMonth: '2026-11' }
    // ADMIN moves the date back into November: the edit crosses the cutoff by the row's own
    // date, and the written period is the one it already holds.
    expect({
      ...stored,
      ...periodMonthEditPatch(novIou, { txDate: new Date('2026-11-25T00:00:00Z') }),
    }).toEqual({ periodMonth: '2026-11' })
    // ADMIN moves it within December: nothing is written, the stored period stays.
    expect({
      ...stored,
      ...periodMonthEditPatch(novIou, { txDate: new Date('2026-12-30T00:00:00Z') }),
    }).toEqual({ periodMonth: '2026-11' })
  })
})
