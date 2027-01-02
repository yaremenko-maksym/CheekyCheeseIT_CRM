import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'
import type { Locale } from '@crm/shared'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * `1,000`, `1.000`, `45,500`, `0001,000`: 1000 or 1? Both readings are normal in uk and en, and they
 * differ 1000 times. `0,125` has one reading, and all zeros are zero either way.
 */
export const AMBIGUOUS_AMOUNT = /^(?!0[.,]|[0.,]+$)(\d{1,3}|0\d+)[.,]\d{3}$/

/**
 * The amount a money field holds, or `NaN` when the text is not one clear number. The field keeps the
 * text exactly as entered (typed and pasted give the same result) and this is the only place that
 * reads it: never `parseFloat`, which takes `1,000` for 1.
 *
 * A comma or a dot is the decimal separator. Thousands separators are read only where no other
 * reading exists: spaces (`1 000,50`), or a comma and a dot together (`1,000.50`, `1.000,50`).
 */
export function parseStrictAmount(value: string): number {
  const text = value.trim()
  const compact = /^[1-9]\d{0,2}(\s\d{3})+([.,]\d*)?$/.test(text) ? text.replace(/\s/g, '') : text
  if (AMBIGUOUS_AMOUNT.test(compact)) return NaN
  if (/^(\d+[.,]?\d*|[.,]\d+)$/.test(compact)) return Number(compact.replace(',', '.'))
  if (/^[1-9]\d{0,2}(,\d{3})+\.\d*$/.test(compact)) return Number(compact.replaceAll(',', ''))
  if (/^[1-9]\d{0,2}(\.\d{3})+,\d*$/.test(compact)) {
    return Number(compact.replaceAll('.', '').replace(',', '.'))
  }
  return NaN
}

/** Digits only, outer spaces aside: `1,000`, `1.000`, `1 000` and `-5` are `NaN`, so the caller refuses them instead of guessing. */
export function parseWholeNumber(value: string): number {
  const text = value.trim()
  return /^\d+$/.test(text) ? Number(text) : NaN
}

/** A computed amount as the text a person would type in this language: «58,00» in uk, `58.00` in en. */
export function amountInputText(amount: number, locale: Locale): string {
  const text = amount.toFixed(2)
  return locale === 'uk' ? text.replace('.', ',') : text
}

/** A stored amount as text that `parseStrictAmount` reads back as the same number: 45.125 needs a fourth decimal. */
export function amountFieldText(stored: string): string {
  const text = parseFloat(stored).toString()
  return AMBIGUOUS_AMOUNT.test(text) ? `${text}0` : text
}
