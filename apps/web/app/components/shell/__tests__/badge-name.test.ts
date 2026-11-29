import { beforeEach, describe, expect, it } from 'vitest'
import { i18n } from '@/lib/i18n'
import { loadCatalog } from '@/test/i18n'
import { badgeName } from '../use-shell-nav'

describe('badgeName — the count is a plural in the accessible name', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
  })

  it('uk: one / few / many', () => {
    expect(badgeName(i18n, 'Ще', 1)).toBe('Ще, 1 нове')
    expect(badgeName(i18n, 'Ще', 3)).toBe('Ще, 3 нові')
    expect(badgeName(i18n, 'Ще', 5)).toBe('Ще, 5 нових')
    expect(badgeName(i18n, 'Ще', 21)).toBe('Ще, 21 нове')
  })

  it('en: one / other', async () => {
    await loadCatalog('en')
    expect(badgeName(i18n, 'More', 1)).toBe('More, 1 new')
    expect(badgeName(i18n, 'More', 4)).toBe('More, 4 new')
  })
})
