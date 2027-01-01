import type { Locale } from './locales'

const INTL_TAG: Record<Locale, string> = { uk: 'uk-UA', en: 'en-GB' }

/**
 * task-i18n-stage3a (Task 1) — added two styles alongside the pre-existing
 * 'short'/'long':
 *  - 'month': `EarningsSparkline.tsx`'s hand-rolled Russian `MONTH_ABBR`
 *    array (a `YYYY-MM` key → one of 12 literal RU strings) needed a
 *    locale-aware SHORT month name with NO day/year.
 *  - 'monthYear': `EarningsStatsBlock.tsx`'s hand-rolled Russian
 *    `RU_MONTHS`/`ruMonthYear` needed a locale-aware FULL month name + year
 *    with NO day — a monthly aggregate label ("Травень 2026"), not a
 *    specific date; 'long' would misleadingly imply day-level precision.
 * Neither pre-existing style fits either need. Additive only: existing
 * callers that omit `style` or pass 'long' see byte-identical behavior.
 *
 * task-i18n-stage3b-pr3 (Step 4) — added 'dateTime': `ResumeStatusPanel`'s
 * quota-reset time is a MOMENT the reader checks against their own clock
 * (day, month by name, hour, minute), not a calendar date — unlike every
 * other style above, it deliberately has NO `timeZone: 'UTC'`: the reader
 * needs their LOCAL time, the way the same moment reads on their own
 * device's clock, not the UTC instant.
 *
 * task-i18n-stage3d-pr4 — added 'shortYY': finance's own `fmtDate` (deleted
 * from `finance/constants.ts` this PR, once every caller moved here) used
 * `day/month/year: '2-digit'` with NO `timeZone` override, i.e. the
 * browser/Node LOCAL timezone — deliberately different from every other
 * style above, which all pin `'UTC'`. Adding `timeZone: 'UTC'` here would
 * change the rendered day for any reader not in UTC, a silent regression no
 * caller asked for. The /finance pages no longer use it: their dates carry a
 * four-digit year ('short' in UTC, 'shortYYYY' for a local instant).
 *
 * task-i18n-stage3d-pr4 — also added 'dateTimeWithYear': `invoice-detail-
 * dialog.tsx`'s own `fmtDateTime` (date-fns `format(d, 'd MMM yyyy, HH:mm',
 * { locale: ru })`, deleted this PR) needed the YEAR that plain 'dateTime'
 * omits — a signature timestamp can be read months later, unlike the
 * quota-reset moment 'dateTime' was built for. Same LOCAL-time family as
 * 'dateTime' (no `timeZone` override) for the same reason: a signature
 * timestamp is a moment the reader checks against their own clock.
 *
 * PR #1337 (SPEC-L-1) — added 'dayMonth': day + short month, no year, UTC.
 * QA-LOW-1 — added 'dayMonthYear': the date picker's field, in the reader's local day.
 */
export function formatDate(
  value: Date | string,
  locale: Locale,
  style:
    | 'short'
    | 'long'
    | 'month'
    | 'monthYear'
    | 'dateTime'
    | 'shortYY'
    | 'shortYYUtc'
    | 'shortYYYY'
    | 'dateTimeWithYear'
    | 'dayMonth'
    | 'dayMonthYear' = 'short',
): string {
  // `new Date(x)` accepts a `Date` exactly as well as a date string — a
  // Date passed through its own constructor keeps the same instant
  // (verified: `new Date(d).getTime() === d.getTime()` for every `d`) — so
  // there is no separate "already a Date" branch to write; a ternary here
  // would only ever be a no-op copy-constructor call on one side.
  const d = new Date(value)
  const STYLE_OPTS: Record<
    | 'short'
    | 'long'
    | 'month'
    | 'monthYear'
    | 'dateTime'
    | 'shortYY'
    | 'shortYYUtc'
    | 'shortYYYY'
    | 'dateTimeWithYear'
    | 'dayMonth'
    | 'dayMonthYear',
    Intl.DateTimeFormatOptions
  > = {
    short: { timeZone: 'UTC' },
    long: { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' },
    month: { month: 'short', timeZone: 'UTC' },
    monthYear: { month: 'long', year: 'numeric', timeZone: 'UTC' },
    dateTime: { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' },
    shortYY: { day: '2-digit', month: '2-digit', year: '2-digit' },
    // Date-only business fields (UTC-midnight encoded): the shortYY shape pinned to
    // UTC, so the stored day is the day shown in every reader timezone.
    shortYYUtc: { day: '2-digit', month: '2-digit', year: '2-digit', timeZone: 'UTC' },
    // A numeric date with a four-digit year (05.03.2026 / 05/03/2026) in the reader's LOCAL day: an
    // instant that ends a local day (a triage grant's expiry) reads as that day, never the next one in UTC.
    // Stryker disable next-line ObjectLiteral: `{}` falls back to Intl's defaults, which for uk-UA and en-GB (the only two tags INTL_TAG maps) render the same 05.03.2026 / 05/03/2026 today; the explicit options pin that shape against an ICU default change, which no test on today's ICU can observe (CR-L-2)
    shortYYYY: { day: '2-digit', month: '2-digit', year: 'numeric' },
    dateTimeWithYear: {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    },
    // A date-only day with a short month and no year (1 лист. / 1 Nov): a senior's «Вільно з {d}»
    // (vacancy-queue design §5.2). UTC, so a stored bare day reads as written in every timezone.
    dayMonth: { day: 'numeric', month: 'short', timeZone: 'UTC' },
    // The date picker's field (28 лист. 2026 р. / 28 Nov 2026), QA-LOW-1: the same short month as
    // `dayMonth`. LOCAL, because the picker holds its day as a local midnight.
    dayMonthYear: { day: '2-digit', month: 'short', year: 'numeric' },
  }
  return new Intl.DateTimeFormat(INTL_TAG[locale], STYLE_OPTS[style]).format(d)
}

/**
 * task-i18n-stage3d-pr4 — replaces finance's own `fmtMonth` (deleted from
 * `finance/constants.ts` this PR): a `YYYY-MM` compliance-report key
 * rendered as a full month name + year ("Липень 2026" / "July 2026"), no
 * day. `null`/`undefined`/unparseable input returns the SAME fallback
 * `fmtMonth` did (`'—'` for missing, the raw string for unparseable) so
 * every existing caller's rendered text is unchanged, only the locale
 * becomes caller-supplied instead of hardcoded `ru-RU`.
 */
export function formatMonthLabel(ym: string | null | undefined, locale: Locale): string {
  if (!ym) return '—'
  const [year, month] = ym.split('-').map(Number)
  if (!year || !month) return ym
  // `monthYear` formats in UTC. Constructing local midnight can land on the
  // previous UTC day (and month) for users east of Greenwich.
  return formatDate(new Date(Date.UTC(year, month - 1, 1)), locale, 'monthYear')
}

/**
 * task-i18n-stage3a (Task 2) — added an optional third `options` param
 * (`Intl.NumberFormatOptions`, e.g. `{ minimumFractionDigits: 1 }`):
 * `format-bytes.ts` needs a fixed one-decimal display ("1.0 KB", not "1 KB")
 * that `Intl.NumberFormat`'s own locale defaults don't provide. Additive
 * only (optional, defaults to `undefined` = byte-identical to the
 * zero-argument call every existing caller already makes).
 */
export function formatNumber(
  n: number,
  locale: Locale,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(INTL_TAG[locale], options).format(n)
}

/**
 * Money is always `<amount> <CODE>` — USDT has no Intl currency, so the code
 * is appended uniformly.
 *
 * fix-round 1 (COPY-L-3, task-i18n-stage3a Task 2): the amount and the
 * currency code are joined by U+00A0 (non-breaking space), not a regular
 * space — a regular space is a legal line-break point, and "1 500,00" /
 * "USDT" splitting across two lines at 320px is exactly the orphan this
 * exists to prevent (same reasoning as `format-bytes.ts`'s number/unit
 * join, apps/web's own copy of the amount side of this problem).
 *
 * An amount that is not a number is shown as it came, with its currency,
 * never as `NaN`.
 */
export function formatMoney(
  amount: number | string,
  currency: 'USDT' | 'USD' | 'EUR' | 'UAH',
  locale: Locale,
  decimals = 2,
): string {
  // `Number`, not `parseFloat`: '12abc' is not 12. But a blank string is not an amount, and
  // `Number('')` is 0.
  const raw = String(amount).trim()
  const n = raw === '' ? Number.NaN : Number(raw)
  if (!Number.isFinite(n)) return `${amount} ${currency}`
  const body = new Intl.NumberFormat(INTL_TAG[locale], {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(n)
  return `${body} ${currency}`
}

/**
 * The amount a person has to transfer themselves, with every decimal it has: at least two, at most
 * the six that are stored. `Intl` reads the decimal text itself, so no digit is lost in a float; the
 * types of ES2022 do not know that it can.
 */
export function formatTransferAmount(amount: string, currency: 'USDT', locale: Locale): string {
  const body = new Intl.NumberFormat(INTL_TAG[locale], {
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  }).format(amount as unknown as number)
  return `${body}\u00a0${currency}`
}

/** How many decimals two different amounts, and their difference, need to show: two, or up to the six stored. */
export function decimalsToTellApart(a: number, b: number): number {
  let decimals = 2
  // Stryker disable next-line StringLiteral: both texts are of one locale, any locale will do.
  const text = (n: number) => formatNumber(n, 'en', { maximumFractionDigits: decimals })
  const difference = Math.abs(a - b)
  // 40.004999 and 40.005 read as 40.00 and 40.01: a cent that is not there.
  while (decimals < 6 && a !== b && (text(a) === text(b) || text(difference) === text(0)))
    decimals++
  return decimals
}

export function compareNames(locale: Locale): (a: string, b: string) => number {
  const collator = new Intl.Collator(INTL_TAG[locale], { sensitivity: 'base' })
  return (a, b) => collator.compare(a, b)
}

/**
 * task-i18n-stage3a (Task 1), Step 3 — replaces `date-fns`'s
 * `formatDistanceToNow` + `date-fns/locale/ru` (notifications-bell.tsx):
 * `Intl.RelativeTimeFormat` covers the same "X minutes ago" need with the
 * locale determined by the caller, no extra bundle weight. Picks the
 * largest whole unit that fits (year > month > day > hour > minute); a
 * value under a minute falls through to the `second` return after the loop
 * (`diffSeconds` is already the rounded seconds value, `Math.round(x / 1)`
 * would be a no-op), matching `numeric: 'auto'`'s "now" wording for the
 * abs===0 case.
 *
 * CI-2/CR-H-2 (fix-round 2, @crm/shared mutation gate): an earlier version
 * kept `['second', 1]` as a 6th `units` entry and used
 * `if (abs >= secondsPerUnit || unit === 'second')` to force a match on the
 * last iteration regardless of `abs`. That disjunct produced FOUR distinct
 * mutants sharing one line/mutator pair (whole-condition-true,
 * whole-condition-false, left-operand-false, right-operand-false) — only
 * the last of those four is equivalent, but Stryker's `// Stryker disable
 * next-line <mutator>` suppresses every mutant of that mutator ON THAT LINE,
 * not one specific AST node, so silencing the equivalent one would have
 * ALSO silenced the other three, which are real bugs (verified against the
 * raw JSON report, not assumed). Dropping the `second` entry and the
 * disjunct removes the equivalent-mutant trap by construction instead of
 * suppressing around it — the fallthrough `second` handling now lives on
 * its own line, reachable exactly when `abs < 60`, nothing to suppress.
 */
export function formatRelativeTime(value: Date | string, locale: Locale): string {
  // `new Date(x)` accepts a `Date` exactly as well as a date string (same
  // no-op-copy-constructor reasoning as `formatDate`'s own `d` above) — no
  // separate "already a Date" ternary to write.
  const d = new Date(value)
  const diffSeconds = Math.round((d.getTime() - Date.now()) / 1000)
  const rtf = new Intl.RelativeTimeFormat(INTL_TAG[locale], { numeric: 'auto' })
  const abs = Math.abs(diffSeconds)
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ['year', 31536000],
    ['month', 2592000],
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
  ]
  for (const [unit, secondsPerUnit] of units) {
    if (abs >= secondsPerUnit) {
      return rtf.format(Math.round(diffSeconds / secondsPerUnit), unit)
    }
  }
  return rtf.format(diffSeconds, 'second')
}
