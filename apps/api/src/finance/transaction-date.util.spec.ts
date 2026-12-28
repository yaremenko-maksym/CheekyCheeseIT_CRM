import { HttpException, HttpStatus } from '@nestjs/common'
import {
  kyivDayOf,
  MAX_TRANSACTION_BUSINESS_YEAR,
  MIN_TRANSACTION_BUSINESS_YEAR,
} from '@crm/shared'
import { describe, expect, it } from 'vitest'
import { kyivPeriodMonth } from './period-month.util'
import {
  formatTransactionBusinessDate,
  parseTransactionBusinessDate,
  resolveTransactionDate,
  sourceBusinessDay,
  transactionBusinessMonth,
} from './transaction-date.util'

/**
 * Returns what `act` threw, or `undefined` when it returned normally — so the
 * assertions stay unconditional (`vitest/no-conditional-expect`) while still
 * inspecting the thrown value's status and code.
 */
function captureThrown(act: () => unknown): unknown {
  try {
    act()
    return undefined
  } catch (err) {
    return err
  }
}

describe('formatTransactionBusinessDate', () => {
  it('uses the UTC calendar date consistently', () => {
    expect(formatTransactionBusinessDate(new Date('2026-07-14T23:30:00.000Z'))).toBe('2026-07-14')
  })
})

describe('transactionBusinessMonth', () => {
  it('reads a date-only (UTC-midnight) txDate by its own UTC month', () => {
    const txDate = new Date('2026-08-01T00:00:00.000Z')
    expect(transactionBusinessMonth({ id: 'tx-1', txDate })).toBe('2026-08')
  })

  it('files a row written at 22:30Z on a month end under the Kyiv business month', () => {
    // The writer persists the Kyiv day (2026-08-01 01:30 Kyiv) as UTC midnight.
    const txDate = resolveTransactionDate(undefined, new Date('2026-07-31T22:30:00.000Z'))
    expect(transactionBusinessMonth({ id: 'tx-1', txDate })).toBe('2026-08')
  })

  it('throws on a NULL txDate (backlog 338: no createdAt fallback), naming the row', () => {
    expect(() => transactionBusinessMonth({ id: 'tx-9', txDate: null })).toThrow(
      'transactionBusinessMonth: transaction tx-9 has a NULL tx_date',
    )
  })
})

describe('resolveTransactionDate', () => {
  it('keeps the exact current instant when no custom date is supplied', () => {
    const now = new Date('2026-10-05T18:12:34.567Z')
    expect(resolveTransactionDate(undefined, now)).toBe(now)
    expect(resolveTransactionDate(null, now)).toBe(now)
  })

  it('keeps the exact current instant when the selected date is the current UTC day', () => {
    const now = new Date('2026-10-05T18:12:34.567Z')
    expect(resolveTransactionDate('2026-10-05', now)).toBe(now)
  })

  it('preserves a selected calendar day when Kyiv has already crossed midnight but UTC has not', () => {
    // A date-only value is an accounting calendar key, encoded at UTC midnight.
    // Returning `now` here would silently turn the selected 15th back into a
    // timestamp whose UTC date is the 14th.
    const now = new Date('2026-07-14T21:30:00.000Z')
    expect(resolveTransactionDate('2026-07-15', now).toISOString()).toBe('2026-07-15T00:00:00.000Z')
  })

  // SR-809-L-1 / CR-809-M-2: the omitted date is the KYIV business day. Between
  // 21:00 UTC and midnight UTC (Kyiv already on the next day) a bare `now` has a
  // UTC date one day BEHIND the business day, and the date-only UTC rendering
  // (and the UTC month) would show the wrong day. Store the Kyiv day at UTC
  // midnight instead — the same encoding an explicit date gets.
  it('resolves an omitted date to the Kyiv business day when Kyiv is already a day ahead of UTC', () => {
    const now = new Date('2026-07-14T21:30:00.000Z') // Kyiv 2026-07-15 00:30
    expect(resolveTransactionDate(undefined, now).toISOString()).toBe('2026-07-15T00:00:00.000Z')
    expect(resolveTransactionDate(null, now).toISOString()).toBe('2026-07-15T00:00:00.000Z')
  })

  it('resolves an omitted date on the Kyiv 1st to the new month, not the previous UTC month', () => {
    const now = new Date('2026-07-31T22:30:00.000Z') // Kyiv 2026-08-01 01:30
    expect(resolveTransactionDate(undefined, now).toISOString()).toBe('2026-08-01T00:00:00.000Z')
  })

  it('stores a historical calendar date at UTC midnight', () => {
    const now = new Date('2026-10-05T18:12:34.567Z')
    const resolved = resolveTransactionDate('2026-10-04', now)
    expect(resolved.toISOString()).toBe('2026-10-04T00:00:00.000Z')
  })

  it('parses an explicitly selected business day at UTC midnight even when it is today', () => {
    expect(parseTransactionBusinessDate('2026-10-05').toISOString()).toBe(
      '2026-10-05T00:00:00.000Z',
    )
  })

  // SR-809-L-2: this used to throw a bare `RangeError`, which Nest renders as a
  // 500. A malformed date is the caller's mistake, so it must surface as a 400
  // with a translatable code like every other finance rejection. The throw is
  // defense-in-depth — the Zod boundary normally rejects first — so the code is
  // only observable to a caller that bypassed validation.
  it('rejects a non-existent calendar date as a 400, not a 500, instead of silently recording now', () => {
    const now = new Date('2026-10-05T18:12:34.567Z')
    const thrown = [
      () => resolveTransactionDate('2026-02-31', now),
      () => parseTransactionBusinessDate('2026-02-31'),
    ].map(captureThrown)

    expect(thrown.map((err) => err instanceof HttpException)).toEqual([true, true])
    expect(thrown.map((err) => (err as HttpException).getStatus())).toEqual([
      HttpStatus.BAD_REQUEST,
      HttpStatus.BAD_REQUEST,
    ])
    expect(
      thrown.map((err) => ((err as HttpException).getResponse() as { code: string }).code),
    ).toEqual(['FINANCE_TX_DATE_INVALID', 'FINANCE_TX_DATE_INVALID'])
  })

  it('rejects a year outside the storable window as a 400', () => {
    expect(() => parseTransactionBusinessDate('0000-01-01')).toThrow(HttpException)
    expect(() => parseTransactionBusinessDate('9999-12-31')).toThrow(HttpException)
  })

  // Both window edges are INCLUSIVE, and both are asserted here rather than only
  // on the shared Zod schema: this is the API's own second enforcement point, and
  // a `>=`/`<=` slip at either edge would silently reject a legal business day.
  it('accepts both inclusive edges of the storable year window', () => {
    expect(
      parseTransactionBusinessDate(`${MIN_TRANSACTION_BUSINESS_YEAR}-01-01`).toISOString(),
    ).toBe(`${MIN_TRANSACTION_BUSINESS_YEAR}-01-01T00:00:00.000Z`)
    expect(
      parseTransactionBusinessDate(`${MAX_TRANSACTION_BUSINESS_YEAR}-12-31`).toISOString(),
    ).toBe(`${MAX_TRANSACTION_BUSINESS_YEAR}-12-31T00:00:00.000Z`)
  })

  it('rejects the first year beyond each edge', () => {
    expect(() =>
      parseTransactionBusinessDate(`${MIN_TRANSACTION_BUSINESS_YEAR - 1}-12-31`),
    ).toThrow(HttpException)
    expect(() =>
      parseTransactionBusinessDate(`${MAX_TRANSACTION_BUSINESS_YEAR + 1}-01-01`),
    ).toThrow(HttpException)
  })

  // `txDate` has readers on both clocks: `period_month` takes its Kyiv month, reports and
  // invoices its UTC one. After Kyiv midnight the UTC day is still yesterday, so `now` is
  // yesterday for the second group only and must not be stored for a chosen yesterday.
  it.each([
    ['an ordinary night', '2026-07-14T21:30:00.000Z', '2026-07-14'],
    ['the first minute after Kyiv midnight', '2026-07-14T21:00:00.000Z', '2026-07-14'],
    ['the last minute before UTC midnight', '2026-07-14T23:59:59.999Z', '2026-07-14'],
    ['a month end', '2026-07-31T22:30:00.000Z', '2026-07-31'],
    ['a year end', '2026-12-31T22:30:00.000Z', '2026-12-31'],
    ['the night before the clocks go forward', '2026-03-28T22:30:00.000Z', '2026-03-28'],
    ['the night after the clocks go forward', '2026-03-29T21:30:00.000Z', '2026-03-29'],
    ['the night before the clocks go back', '2026-10-24T21:30:00.000Z', '2026-10-24'],
    ['the night after the clocks go back', '2026-10-25T22:30:00.000Z', '2026-10-25'],
  ])('stores a chosen yesterday as that day on both clocks: %s', (_name, now, yesterday) => {
    const stored = resolveTransactionDate(yesterday, new Date(now))
    expect(stored.toISOString()).toBe(`${yesterday}T00:00:00.000Z`)
    expect(kyivDayOf(stored)).toBe(yesterday)
  })

  it('files a chosen 31 December under December for both month readers', () => {
    const txDate = resolveTransactionDate('2026-12-31', new Date('2026-12-31T22:30:00.000Z'))
    expect(kyivPeriodMonth(txDate)).toBe('2026-12')
    expect(transactionBusinessMonth({ id: 'tx-1', txDate })).toBe('2026-12')
  })

  it.each([
    ['summer, the last minute before Kyiv midnight', '2026-07-14T20:59:59.999Z', '2026-07-14'],
    ['summer, the first minute of the UTC day', '2026-07-15T00:00:00.000Z', '2026-07-15'],
    ['winter, the last minute before Kyiv midnight', '2026-12-31T21:59:59.999Z', '2026-12-31'],
    ['the evening the clocks went forward', '2026-03-29T20:59:59.999Z', '2026-03-29'],
    ['the evening the clocks went back', '2026-10-25T21:59:59.999Z', '2026-10-25'],
  ])('keeps the time of day of a same-day entry: %s', (_name, instant, today) => {
    const now = new Date(instant)
    expect(resolveTransactionDate(today, now)).toBe(now)
    expect(resolveTransactionDate(undefined, now)).toBe(now)
  })

  it('gives every chosen day its own day on both clocks, at any hour around the edges', () => {
    const HOUR = 3_600_000
    const edges = ['2026-03-29', '2026-07-31', '2026-10-25', '2026-12-31']
    const wrong: string[] = []
    let checked = 0
    for (const edge of edges) {
      const start = Date.parse(`${edge}T00:00:00.000Z`)
      for (let hour = -24; hour <= 48; hour += 0.5) {
        const now = new Date(start + hour * HOUR)
        for (const shift of [-24, 0, 24, 48]) {
          const chosen = new Date(start + shift * HOUR).toISOString().slice(0, 10)
          const stored = resolveTransactionDate(chosen, now)
          checked += 1
          if (stored.toISOString().slice(0, 10) !== chosen || kyivDayOf(stored) !== chosen) {
            wrong.push(`${chosen} at ${now.toISOString()} -> ${stored.toISOString()}`)
          }
        }
      }
    }
    expect(checked).toBe(2320)
    expect(wrong).toEqual([])
  })

  it('keeps future-date policy outside the timestamp resolver', () => {
    const now = new Date('2026-10-05T18:12:34.567Z')
    expect(resolveTransactionDate('2026-10-06', now).toISOString()).toBe('2026-10-06T00:00:00.000Z')
  })
})

describe('sourceBusinessDay (backlog 338)', () => {
  it('a non-null txDate is its own UTC day; a NULL txDate is the Kyiv day of createdAt', () => {
    const late = new Date('2026-10-20T21:30:00.000Z')
    expect(
      sourceBusinessDay({ txDate: new Date('2026-10-20T00:00:00.000Z'), createdAt: late }),
    ).toBe('2026-10-20')
    expect(sourceBusinessDay({ txDate: null, createdAt: late })).toBe('2026-10-21')
    expect(
      sourceBusinessDay({ txDate: null, createdAt: new Date('2026-10-20T05:00:00.000Z') }),
    ).toBe('2026-10-20')
  })

  it('fails loud on an invalid date instead of returning an empty floor', () => {
    expect(() => sourceBusinessDay({ txDate: null, createdAt: new Date(Number.NaN) })).toThrow(
      'sourceBusinessDay: the source row carries an invalid date',
    )
  })
})
