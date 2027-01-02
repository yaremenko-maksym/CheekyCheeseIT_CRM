import { formatNumber, type Locale } from '@crm/shared'

import { MINUS } from './format-usd'

/** A percent as a value of 0 to 100: «33,2 %», "33.2%". The minus is U+2212, and a rounded zero has none. */
export function formatPercent(
  value: number,
  locale: Locale,
  options?: Intl.NumberFormatOptions,
): string {
  const number = formatNumber(value, locale, { signDisplay: 'negative', ...options })
  return `${number.replace('-', MINUS)}${locale === 'uk' ? '\u00a0%' : '%'}`
}
