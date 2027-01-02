import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  compareNames,
  formatDate,
  decimalsToTellApart,
  formatMoney,
  formatMonthLabel,
  formatNumber,
  formatRelativeTime,
  formatTransferAmount,
} from './format'

describe('format', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it('formats the same date differently per locale', () => {
    const d = new Date(Date.UTC(2026, 8, 19))
    expect(formatDate(d, 'uk')).toBe(
      new Intl.DateTimeFormat('uk-UA', { timeZone: 'UTC' }).format(d),
    )
    expect(formatDate(d, 'en')).toBe(
      new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC' }).format(d),
    )
  })
  it('accepts an ISO string the same way it accepts a Date', () => {
    const iso = '2026-09-19T00:00:00.000Z'
    expect(formatDate(iso, 'uk')).toBe(formatDate(new Date(iso), 'uk'))
    expect(formatDate(iso, 'uk')).toBe(
      new Intl.DateTimeFormat('uk-UA', { timeZone: 'UTC' }).format(new Date(iso)),
    )
  })
  it('the long style spells out the month, unlike the short default', () => {
    const d = new Date(Date.UTC(2026, 8, 19))
    const long = formatDate(d, 'en', 'long')
    expect(long).toBe(
      new Intl.DateTimeFormat('en-GB', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      }).format(d),
    )
    expect(long).not.toBe(formatDate(d, 'en'))
  })
  it("the month style is a short month name with no day/year, unlike 'short'/'long'", () => {
    const d = new Date(Date.UTC(2026, 0, 1))
    const month = formatDate(d, 'uk', 'month')
    expect(month).toBe(
      new Intl.DateTimeFormat('uk-UA', { month: 'short', timeZone: 'UTC' }).format(d),
    )
    expect(month).not.toBe(formatDate(d, 'uk'))
    expect(month).not.toBe(formatDate(d, 'uk', 'long'))
  })
  it('the dayMonthYear style is the picker field: two-digit day, short month, year, local day (QA-LOW-1)', () => {
    const d = new Date(2026, 10, 28) // local 28 Nov 2026, as the picker holds it
    expect(formatDate(d, 'uk', 'dayMonthYear')).toBe('28 лист. 2026 р.')
    expect(formatDate(d, 'en', 'dayMonthYear')).toBe('28 Nov 2026')
    expect(formatDate(new Date(2026, 2, 5), 'en', 'dayMonthYear')).toBe('05 Mar 2026')
    expect(formatDate(new Date(2026, 10, 30, 23, 59), 'en', 'dayMonthYear')).toBe('30 Nov 2026')
  })

  it('the dayMonth style is the day and a short month, no year, on the UTC day (PR #1337)', () => {
    expect(formatDate('2026-11-01', 'uk', 'dayMonth')).toBe('1 лист.')
    expect(formatDate('2026-11-01', 'en', 'dayMonth')).toBe('1 Nov')
    // a bare day is UTC midnight: a late-UTC instant still reads as the 1st, not the 2nd
    expect(formatDate('2026-11-01T23:30:00Z', 'en', 'dayMonth')).toBe('1 Nov')
  })
  it("the monthYear style is a full month name + year with no day, unlike 'long'", () => {
    const d = new Date(Date.UTC(2026, 4, 19))
    const monthYear = formatDate(d, 'uk', 'monthYear')
    expect(monthYear).toBe(
      new Intl.DateTimeFormat('uk-UA', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
        d,
      ),
    )
    expect(monthYear).not.toBe(formatDate(d, 'uk', 'long'))
    expect(monthYear).not.toBe(formatDate(d, 'uk', 'month'))
  })
  it("formatDate 'dateTime' keeps the reader's local clock (no UTC shift)", () => {
    const d = new Date(2026, 8, 24, 14, 5) // local 24 Sep 2026 14:05
    expect(formatDate(d, 'en', 'dateTime')).toMatch(/24 September.*14:05/)
    expect(formatDate(d, 'uk', 'dateTime')).toMatch(/24 вересня.*14:05/)
  })
  it('the dateTime style does NOT pin timeZone to UTC, unlike every other style', () => {
    // Mirrors the "is pinned to UTC" spy below, but proves the opposite for
    // this one style: `formatResetTime` reads a moment against the
    // reader's OWN clock (task-i18n-stage3b-pr3 Step 4 / format.ts
    // Admission #8) — a `timeZone: 'UTC'` here would silently shift the
    // displayed hour away from what the reader's device clock shows.
    const RealDateTimeFormat = Intl.DateTimeFormat
    const spy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (
      this: unknown,
      ...args: ConstructorParameters<typeof Intl.DateTimeFormat>
    ) {
      return Reflect.construct(RealDateTimeFormat, args)
    })
    const d = new Date(2026, 8, 19, 23, 30)
    formatDate(d, 'en', 'dateTime')
    expect(spy).toHaveBeenCalledWith('en-GB', expect.not.objectContaining({ timeZone: 'UTC' }))
  })
  it('is pinned to UTC regardless of the host timezone', () => {
    // Mutating `process.env.TZ` at runtime and expecting `Intl` to pick up
    // the new zone is not portable: on the Linux CI runner (host TZ already
    // `UTC`, ICU zone data cached) the two comparison strings came out
    // equal and the test stayed green for the wrong reason — see the
    // `Mutation Gate (@crm/shared)` dry-run failure this test replaces.
    // Spying on the `Intl.DateTimeFormat` constructor instead proves
    // `formatDate` always passes `timeZone: 'UTC'` through on the actual
    // call, independent of whatever zone the host happens to be in.
    // `vi.spyOn`'s default call-through does not preserve the internal
    // slots a native `Intl.DateTimeFormat` instance needs (calling it via
    // the spy's wrapper loses `new.target`), so `.format()` on the result
    // throws. Forwarding to the real constructor explicitly via
    // `Reflect.construct` keeps the instance functional while still
    // recording every call the spy sees.
    const RealDateTimeFormat = Intl.DateTimeFormat
    const spy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(
      // Must be a `function`, not an arrow — vitest's mock requires a real
      // constructor shape to support being invoked with `new`.
      function (this: unknown, ...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
        return Reflect.construct(RealDateTimeFormat, args)
      },
    )
    const d = new Date(Date.UTC(2026, 8, 19, 23, 30))
    formatDate(d, 'en')
    expect(spy).toHaveBeenCalledWith('en-GB', expect.objectContaining({ timeZone: 'UTC' }))
  })
  it("the shortYY style is 2-digit day/month/year and does NOT pin timeZone to UTC, unlike 'short'", () => {
    // task-i18n-stage3d-pr4 — replaces finance's own `fmtDate` (no
    // `timeZone` override — reads the host/reader's LOCAL zone, unlike
    // every other style here which pins 'UTC'). Same spy technique as the
    // 'dateTime' test above: proves the constructor call itself omits
    // `timeZone`, not just that two runs happened to agree.
    const RealDateTimeFormat = Intl.DateTimeFormat
    const spy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (
      this: unknown,
      ...args: ConstructorParameters<typeof Intl.DateTimeFormat>
    ) {
      return Reflect.construct(RealDateTimeFormat, args)
    })
    const d = new Date(2026, 6, 31) // local 31 Jul 2026
    const shortYY = formatDate(d, 'uk', 'shortYY')
    expect(shortYY).toBe(
      new Intl.DateTimeFormat('uk-UA', {
        day: '2-digit',
        month: '2-digit',
        year: '2-digit',
      }).format(d),
    )
    expect(spy).toHaveBeenCalledWith('uk-UA', expect.not.objectContaining({ timeZone: 'UTC' }))
    expect(shortYY).not.toBe(formatDate(d, 'uk'))
  })
  it('formatMonthLabel renders a full month name + year from a YYYY-MM key', () => {
    expect(formatMonthLabel('2026-07', 'uk')).toBe(
      new Intl.DateTimeFormat('uk-UA', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
        new Date(Date.UTC(2026, 6, 1)),
      ),
    )
    expect(formatMonthLabel('2026-07', 'en')).toBe(
      new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
        new Date(Date.UTC(2026, 6, 1)),
      ),
    )
  })
  it('formatMonthLabel names the right month in ANY host timezone (behaviour, not an implementation pin)', () => {
    // CR-867-M-4: this used to spy on `Date.UTC`. The TZ matrix in
    // vitest.config.mts (host TZ, Europe/Kyiv, America/Los_Angeles) now exercises
    // the real behaviour instead.
    expect(formatMonthLabel('2026-08', 'uk')).toBe('серпень 2026 р.')
    expect(formatMonthLabel('2026-08', 'en')).toBe('August 2026')
    expect(formatMonthLabel('2026-01', 'en')).toBe('January 2026')
    expect(formatMonthLabel('2026-12', 'en')).toBe('December 2026')
  })
  it('the shortYYUtc style shows a UTC-midnight business date as that same calendar day in any host timezone', () => {
    expect(formatDate(new Date(Date.UTC(2026, 6, 31)), 'en', 'shortYYUtc')).toBe('31/07/26')
    expect(formatDate('2026-01-01T00:00:00.000Z', 'en', 'shortYYUtc')).toBe('01/01/26')
    expect(formatDate(new Date(Date.UTC(2026, 6, 31)), 'uk', 'shortYYUtc')).toBe('31.07.26')
  })
  it("the shortYY style (instants) keeps the reader's local day", () => {
    expect(formatDate(new Date(2026, 6, 31, 12, 0), 'en', 'shortYY')).toBe('31/07/26')
  })
  it("the shortYYYY style (instants) keeps the reader's local day, with a four-digit year", () => {
    // the last minute of a local day stays that day in every host timezone
    expect(formatDate(new Date(2026, 10, 25, 23, 59, 59, 999), 'en', 'shortYYYY')).toBe(
      '25/11/2026',
    )
    expect(formatDate(new Date(2026, 2, 5, 0, 0), 'uk', 'shortYYYY')).toBe('05.03.2026')
  })
  it('formatMonthLabel falls back to an em dash for missing input, and to the raw key when unparseable', () => {
    expect(formatMonthLabel(null, 'uk')).toBe('—')
    expect(formatMonthLabel(undefined, 'uk')).toBe('—')
    expect(formatMonthLabel('not-a-month', 'uk')).toBe('not-a-month')
  })
  it('formatMonthLabel falls back to the raw key when EITHER half is falsy, not only when BOTH are (proves `||`, not `&&`)', () => {
    // '2026-00': year parses to a truthy 2026, month to a falsy 0 — the
    // ORIGINAL `!year || !month` is true (one falsy half is enough) and
    // returns the raw key. A `&&`-mutated guard would be false here (only
    // ONE half is falsy) and fall through to `formatDate`, producing a
    // real (wrong) date string instead of the raw key.
    expect(formatMonthLabel('2026-00', 'uk')).toBe('2026-00')
    // '0000-05': the reverse split — year falsy (Number('0000') === 0),
    // month truthy.
    expect(formatMonthLabel('0000-05', 'uk')).toBe('0000-05')
  })
  it("the dateTimeWithYear style is day/short-month/year/time and does NOT pin timeZone to UTC, unlike 'short'", () => {
    // task-i18n-stage3d-pr4 — replaces `invoice-detail-dialog.tsx`'s own
    // `fmtDateTime` (date-fns `format`, local time, no timeZone conversion).
    const RealDateTimeFormat = Intl.DateTimeFormat
    const spy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (
      this: unknown,
      ...args: ConstructorParameters<typeof Intl.DateTimeFormat>
    ) {
      return Reflect.construct(RealDateTimeFormat, args)
    })
    const d = new Date(2026, 6, 31, 14, 5) // local 31 Jul 2026 14:05
    const result = formatDate(d, 'uk', 'dateTimeWithYear')
    expect(result).toBe(
      new Intl.DateTimeFormat('uk-UA', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }).format(d),
    )
    expect(spy).toHaveBeenCalledWith('uk-UA', expect.not.objectContaining({ timeZone: 'UTC' }))
    expect(result).not.toBe(formatDate(d, 'uk'))
  })
  it('formats money with the currency code, two decimals', () => {
    // Two literal exceptions per task-i18n-stage2-task1-2.md override #4 — every
    // other assertion in this file compares against `Intl` of the same runtime,
    // not a hand-typed literal (uk-UA's grouping separator is U+00A0, not a
    // plain space, so a literal here would be an encoding trap, not a spec).
    //
    // fix-round 1 (COPY-L-3): the amount/currency join is ALSO U+00A0, not a
    // regular space — asserted explicitly below so a regression back to a
    // plain space is caught here, not only by a `\s` normalizer that would
    // hide it.
    expect(formatMoney('1234.5', 'USDT', 'en')).toBe('1,234.50 USDT')
    const ukBody = new Intl.NumberFormat('uk-UA', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(1234.5)
    expect(formatMoney(1234.5, 'UAH', 'uk')).toBe(`${ukBody} UAH`)
  })

  it('joins the amount and currency with a non-breaking space (COPY-L-3)', () => {
    expect(formatMoney(1234.5, 'USDT', 'en')).toContain(' ')
    expect(formatMoney(1234.5, 'USDT', 'en')).not.toMatch(/\d USDT/)
  })
  it('shows an amount that is not a number as it came, never NaN (backlog 192)', () => {
    expect(formatMoney('abc', 'USDT', 'uk')).toBe('abc USDT')
    expect(formatMoney('', 'USDT', 'en')).toBe(' USDT')
    expect(formatMoney('  ', 'USDT', 'en')).toBe('   USDT')
    expect(formatMoney(Number.NaN, 'UAH', 'en')).toBe('NaN UAH')
    expect(formatMoney(Number.POSITIVE_INFINITY, 'UAH', 'en')).toBe('Infinity UAH')
  })
  it('does not take a number out of text that only starts with one (CR-L-3)', () => {
    expect(formatMoney('12abc', 'USDT', 'en')).toBe('12abc USDT')
    expect(formatMoney('1,234.56', 'USD', 'en')).toBe('1,234.56 USD')
    expect(formatMoney(null as unknown as string, 'USD', 'en')).toBe('null USD')
  })
  it('compareNames orders Ukrainian letters correctly', () => {
    const sorted = ['Яків', 'Ірина', 'Євген', 'Андрій'].sort(compareNames('uk'))
    expect(sorted).toEqual(['Андрій', 'Євген', 'Ірина', 'Яків'])
  })
  it('compareNames is base-sensitivity — case does not affect ordering', () => {
    // `Intl.Collator` sensitivity: 'base' ranks case variants as equal (0);
    // the locale-aware default sensitivity does not — this is what actually
    // exercises that option rather than just the letter ordering above.
    expect(compareNames('uk')('Андрій', 'андрій')).toBe(0)
  })
  it('formatNumber uses locale separators', () => {
    expect(formatNumber(1000000, 'en')).toBe('1,000,000')
  })
  // task-i18n-stage3a (Task 2) — pins the optional `options` param added for
  // `format-bytes.ts`'s fixed one-decimal display; the two-argument call
  // above stays byte-identical (options === undefined).
  it('formatNumber passes through Intl.NumberFormatOptions when given', () => {
    expect(formatNumber(1, 'en', { minimumFractionDigits: 1, maximumFractionDigits: 1 })).toBe(
      '1.0',
    )
    expect(formatNumber(2.2, 'uk', { minimumFractionDigits: 1, maximumFractionDigits: 1 })).toBe(
      '2,2',
    )
  })

  describe('formatRelativeTime', () => {
    it('renders "X minutes ago" per locale', () => {
      const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000)
      expect(formatRelativeTime(fiveMinAgo, 'en')).toBe('5 minutes ago')
    })
    it('accepts an ISO string the same way it accepts a Date', () => {
      const tenSecAgo = new Date(Date.now() - 10 * 1000)
      expect(formatRelativeTime(tenSecAgo.toISOString(), 'en')).toBe(
        formatRelativeTime(tenSecAgo, 'en'),
      )
    })
    it('picks the largest whole unit — an hour-old timestamp reports hours, not minutes', () => {
      const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000)
      expect(formatRelativeTime(twoHoursAgo, 'en')).toBe('2 hours ago')
    })
    it('a future value reports "in X" rather than "X ago"', () => {
      const inTenMin = new Date(Date.now() + 10 * 60 * 1000)
      expect(formatRelativeTime(inTenMin, 'en')).toBe('in 10 minutes')
    })
    it('under a second reports "now"', () => {
      expect(formatRelativeTime(new Date(), 'en')).toBe('now')
    })
    it('formats per uk locale', () => {
      const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000)
      expect(formatRelativeTime(fiveMinAgo, 'uk')).toBe(
        new Intl.RelativeTimeFormat('uk-UA', { numeric: 'auto' }).format(-5, 'minute'),
      )
    })

    // CI-2/CR-H-2 (fix-round 2, @crm/shared mutation gate): the unit-picking
    // loop's array literal (`units`), its numeric boundaries
    // (31536000/2592000/86400/3600/60/1), and the `abs >= secondsPerUnit`
    // comparison were exercised only in the middle of each range (5 min, 2h)
    // — never at the EXACT boundary where a mutated `>=`→`>` or a mutated
    // numeric literal would first become observable. Each pair below pins
    // one boundary from both sides: `at - 1` must still resolve to the
    // PREVIOUS (smaller) unit, `at` must resolve to the unit itself.
    const rtfEn = new Intl.RelativeTimeFormat('en-GB', { numeric: 'auto' })
    const agoMs = (seconds: number) => new Date(Date.now() - seconds * 1000)

    it('day boundary (86400s): 86399s ago is still hours, 86400s ago is a day', () => {
      expect(formatRelativeTime(agoMs(86399), 'en')).toBe(rtfEn.format(-24, 'hour'))
      expect(formatRelativeTime(agoMs(86400), 'en')).toBe(rtfEn.format(-1, 'day'))
    })

    it('month boundary (2592000s): 2591999s ago is still days, 2592000s ago is a month', () => {
      expect(formatRelativeTime(agoMs(2591999), 'en')).toBe(rtfEn.format(-30, 'day'))
      expect(formatRelativeTime(agoMs(2592000), 'en')).toBe(rtfEn.format(-1, 'month'))
    })

    it('year boundary (31536000s): 31535999s ago is still months, 31536000s ago is a year', () => {
      expect(formatRelativeTime(agoMs(31535999), 'en')).toBe(rtfEn.format(-12, 'month'))
      expect(formatRelativeTime(agoMs(31536000), 'en')).toBe(rtfEn.format(-1, 'year'))
    })

    it('hour boundary (3600s): 3599s ago is still minutes, 3600s ago is an hour', () => {
      expect(formatRelativeTime(agoMs(3599), 'en')).toBe(rtfEn.format(-60, 'minute'))
      expect(formatRelativeTime(agoMs(3600), 'en')).toBe(rtfEn.format(-1, 'hour'))
    })

    it('minute boundary (60s): 59s ago is still seconds, 60s ago is a minute', () => {
      expect(formatRelativeTime(agoMs(59), 'en')).toBe(rtfEn.format(-59, 'second'))
      expect(formatRelativeTime(agoMs(60), 'en')).toBe(rtfEn.format(-1, 'minute'))
    })

    it('a future value crosses the same day/month/year boundaries the same way', () => {
      const inMs = (seconds: number) => new Date(Date.now() + seconds * 1000)
      expect(formatRelativeTime(inMs(86400), 'en')).toBe(rtfEn.format(1, 'day'))
      expect(formatRelativeTime(inMs(2592000), 'en')).toBe(rtfEn.format(1, 'month'))
      expect(formatRelativeTime(inMs(31536000), 'en')).toBe(rtfEn.format(1, 'year'))
    })
  })
})

describe('decimalsToTellApart', () => {
  it.each([
    [100, 100.5, 2],
    [100.001, 100.004, 3],
    // Rounded to two decimals these differ by a cent that is not there.
    [40.004999, 40.005, 6],
    [40.005, 40.004999, 6],
    [100, 100.004, 3],
    // One text for both, and still a cent between them.
    [100.0051, 100.0149, 3],
    [0.1, 0.3, 2],
    [100, 100.000001, 6],
    [100, 100.0000001, 6],
    [100, 100, 2],
  ])('%s and %s need %i', (a, b, decimals) => {
    expect(decimalsToTellApart(a, b)).toBe(decimals)
    expect(formatMoney(a, 'USD', 'en', decimals)).toBe(`${a.toFixed(decimals)}\u00a0USD`)
  })
})

describe('formatTransferAmount', () => {
  it.each([
    ['uk', '123.456789', '123,456789 USDT'],
    ['uk', '100.000000', '100,00 USDT'],
    ['uk', '123456789012.345678', '123 456 789 012,345678 USDT'],
    ['en', '1234.500000', '1,234.50 USDT'],
    ['en', '0.100100', '0.1001 USDT'],
    ['en', '740', '740.00 USDT'],
  ] as const)('%s: %s is shown with all its decimals', (locale, amount, shown) => {
    expect(formatTransferAmount(amount, 'USDT', locale)).toBe(shown.replaceAll(' ', '\u00a0'))
  })
})
