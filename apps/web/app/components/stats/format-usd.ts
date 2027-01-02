import { formatMoney, type Locale } from '@crm/shared'

export const MINUS = '−'

/** Negative once rounded to cents: `-0.004` is not negative (it prints `0.00 USD`), `-0.005` is. */
export function isNegativeAmount(value: number): boolean {
  return Math.round(-value * 100) > 0
}

/**
 * The one USD figure of `/stats`: the shared money format with a U+2212 minus, never `−0.00 USD`.
 * `signed` puts a plus before a gain (a profit; a total or a balance has none).
 */
export function formatUsd(
  value: number,
  locale: Locale,
  { signed = false }: { signed?: boolean } = {},
): string {
  const sign = isNegativeAmount(value) ? MINUS : signed && isNegativeAmount(-value) ? '+' : ''
  return `${sign}${formatMoney(Math.abs(value), 'USD', locale)}`
}
