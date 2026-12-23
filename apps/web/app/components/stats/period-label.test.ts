import { i18n } from '@lingui/core'
import { describe, expect, it } from 'vitest'
import { loadCatalog } from '@/test/i18n'
import { monthCountLabel, periodLabel } from './period-label'

// The API returns only the months with data, so the wording never promises calendar months.
describe('period wording', () => {
  it.each([
    ['uk', 1, 'за останній 1 місяць з даними', 'за 1 місяць з даними', '1 місяць з даними'],
    ['uk', 3, 'за останні 3 місяці з даними', 'за 3 місяці з даними', '3 місяці з даними'],
    ['uk', 12, 'за останні 12 місяців з даними', 'за 12 місяців з даними', '12 місяців з даними'],
    ['en', 1, 'over the last 1 month with data', 'over 1 month with data', '1 month with data'],
    [
      'en',
      12,
      'over the last 12 months with data',
      'over 12 months with data',
      '12 months with data',
    ],
  ] as const)('%s, %d', async (locale, count, last, all, bare) => {
    await loadCatalog(locale)
    expect(periodLabel(i18n, '12', count)).toBe(last)
    expect(periodLabel(i18n, 'all', count)).toBe(all)
    expect(monthCountLabel(i18n, count)).toBe(bare)
  })
})
