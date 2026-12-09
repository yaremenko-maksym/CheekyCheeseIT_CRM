import { msg } from '@lingui/core/macro'
import { i18n } from '@lingui/core'
import {
  DEFAULT_LOCALE,
  formatMonthLabel,
  formatNumber,
  type Locale,
  type PartnerAccountDto,
} from '@crm/shared'

/** The first month of the partner-account era (`docs/design/partner-accounts.md` §12 #20, #29, #30). */
export const PARTNER_CUTOFF_MONTH = '2026-12'
/** The last month that feeds the earlier (legacy) balance (§12 #37, #38). */
export const LEGACY_LAST_MONTH = '2026-11'

/**
 * The cutoff month inside "since / up to / from {month}" (§12 #20, #29, #30). uk needs the genitive
 * («до грудня 2026», not «до грудень 2026 р.»); Intl gives the genitive only next to a day, so the
 * day is formatted and dropped.
 */
export function cutoffMonthLabel(locale: Locale = activeLocale()): string {
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
    .formatToParts(new Date(`${PARTNER_CUTOFF_MONTH}-01T00:00:00Z`))
    .filter((p) => p.type === 'month' || p.type === 'year')
    .map((p) => p.value)
    .join(' ')
}

const MINUS = '−'

/** Same singleton read `finance/constants.ts` uses for a plain (non-component) function. */
export function activeLocale(): Locale {
  return (i18n.locale as Locale) ?? DEFAULT_LOCALE
}

/** Negative once rounded to cents: `-0.004` is not negative (it prints `$0.00`), `-0.005` is. */
export function isNegativeAmount(value: number): boolean {
  return Math.round(-value * 100) > 0
}

/**
 * The one string form of a partner-account figure (§3.4): `$` + locale grouping + two decimals,
 * U+2212 minus before the `$`, never `−$0.00`, `≈ ` when approximate, the Unknown label for null.
 */
export function formatPartnerAmount(
  value: number | null,
  opts: { approximate?: boolean } = {},
): string {
  if (value === null) return i18n._(msg`Невідомо`)
  const sign = isNegativeAmount(value) ? MINUS : ''
  const digits = formatNumber(Math.round(Math.abs(value) * 100) / 100, activeLocale(), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return `${opts.approximate ? '≈ ' : ''}${sign}$${digits}`
}

export interface PartnerStatus {
  negative: boolean
  stale: boolean
  unknown: boolean
}

/**
 * §3.2: unknown wins over negative — an unknown balance is never shown as "not negative".
 * `negative` follows the displayed cents, not the server flag, so a `-0.004` balance (`$0.00`)
 * never gets a red badge next to a non-negative figure.
 */
export function partnerStatus(account: PartnerAccountDto): PartnerStatus {
  const { balance } = account
  if (account.legacyError !== undefined || account.legacy === null || balance === null) {
    return { negative: false, stale: account.stale, unknown: true }
  }
  return { negative: isNegativeAmount(balance), stale: account.stale, unknown: false }
}

/** §3.1: active managers first, archived last; API order kept inside each group. */
export function sortAccounts(accounts: readonly PartnerAccountDto[]): PartnerAccountDto[] {
  return [...accounts.filter((a) => !a.archived), ...accounts.filter((a) => a.archived)]
}

export type DrilldownGrouping = 'project' | 'period'

export interface DrilldownGroup {
  key: string
  label: string
  earned: number
}

/** §4.2 item 3: by project (earned desc) or by period (newest first). */
export function groupDrilldown(
  rows: PartnerAccountDto['drilldown'],
  by: DrilldownGrouping,
): DrilldownGroup[] {
  const groups = new Map<string, DrilldownGroup>()
  for (const row of rows) {
    const key = by === 'project' ? (row.projectId ?? 'none') : row.periodMonth
    const label =
      by === 'project'
        ? (row.projectName ?? i18n._(msg`Без проєкту`))
        : formatMonthLabel(row.periodMonth, activeLocale())
    const prev = groups.get(key)
    groups.set(key, { key, label, earned: (prev?.earned ?? 0) + row.earned })
  }
  const list = [...groups.values()]
  return by === 'project'
    ? list.sort((a, b) => b.earned - a.earned)
    : list.sort((a, b) => b.key.localeCompare(a.key))
}
