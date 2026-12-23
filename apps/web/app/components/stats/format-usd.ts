import { formatNumber, type Locale } from '@crm/shared'

const MINUS = '−'

/** Negative once rounded to cents: `-0.004` is not negative (it prints `$0.00`), `-0.005` is. */
export function isNegativeAmount(value: number): boolean {
  return Math.round(-value * 100) > 0
}

/** The one USD figure of `/stats`: two decimals, U+2212 minus before the `$`, never `−$0.00`. */
export function formatUsd(value: number, locale: Locale = 'en'): string {
  const digits = formatNumber(Math.abs(value), locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return `${isNegativeAmount(value) ? MINUS : ''}$${digits}`
}

/** Chart axis label: compact (`$950`, `$1.5K`, `−$74.7M`), so any amount fits the fixed axis width. */
export function formatUsdTick(value: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    notation: 'compact',
    maximumSignificantDigits: 3,
    signDisplay: 'negative',
  })
    .format(value)
    .replace('-', MINUS)
}
