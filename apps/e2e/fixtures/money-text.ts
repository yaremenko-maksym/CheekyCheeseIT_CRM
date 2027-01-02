import type { Locator, Page } from '@playwright/test'
import { formatMoney, formatNumber } from '../../../packages/shared/src/i18n/format'
import { assertInCatalog } from './catalog'

/** An amount as a money field at rest shows it: by the page's own formatter. */
export const inField = (amount: number): string =>
  formatNumber(amount, 'uk', { minimumFractionDigits: 2, maximumFractionDigits: 20 })

/**
 * The number a money field shows, whole: `parseFloat` would stop at the first space or comma. The
 * field of a small dialog shows the digits without the spaces between the thousands.
 */
export function fromField(text: string): number {
  const digits = text.replace(/\s/g, '')
  const amount = Number(digits.replace(',', '.'))
  if (inField(amount).replace(/\s/g, '') !== digits)
    throw new Error(`"${text}" is not an amount as a money field shows it`)
  return amount
}

/**
 * The visible message of a saved write, with its amount. The page holds the same text once more for
 * screen readers (`feedback-live`), so the text alone finds two elements.
 */
export function savedMessage(
  page: Page,
  messages: Record<string, string>,
  said: string,
  amount: number,
  currency: Parameters<typeof formatMoney>[1],
): Locator {
  const text = assertInCatalog(messages, `${said}: what`).replace(
    /what$/,
    formatMoney(amount, currency, 'uk'),
  )
  const name = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s/g, '\\s')
  return page.getByTestId('floating-stack').getByRole('group', { name: new RegExp(`^${name}`) })
}
