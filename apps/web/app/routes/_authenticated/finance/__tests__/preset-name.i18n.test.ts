/**
 * SOL2-L-3 / WCAG 2.5.3 Label in Name: the «Очікує валідації» preset's accessible name starts with
 * its visible label in every locale (the two are separate msgids).
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { msg } from '@lingui/core/macro'
import { i18n } from '@lingui/core'
import { loadCatalog } from '@/test/i18n'

describe('preset accessible name (SOL2-L-3)', () => {
  for (const locale of ['uk', 'en'] as const) {
    describe(locale, () => {
      beforeAll(async () => {
        await loadCatalog(locale)
      })
      it('the name starts with the visible label', () => {
        const queueCount = 3
        const visible = i18n._(msg`Очікує валідації`)
        const name = i18n._(msg`Очікує валідації: ${queueCount}`)
        expect(name.startsWith(visible)).toBe(true)
        expect(name).toContain('3')
      })
      it('the visible label is translated', () => {
        expect(i18n._(msg`Очікує валідації`)).toBe(
          locale === 'en' ? 'Awaiting validation' : 'Очікує валідації',
        )
      })
    })
  }
})
