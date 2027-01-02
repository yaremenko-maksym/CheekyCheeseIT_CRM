import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_LOCALE, LOCALE_COOKIE_NAME, localeSchema, resolveLocale } from './locales'

describe('locale constants', () => {
  // Pinned directly against the literal, not via resolveLocale's fallback
  // (which would compare the constant against itself post-mutation and
  // never actually notice a change — see the "assertion compares a value
  // against the very constant it should be pinning" incident this repo's
  // mutation gate exists to catch).
  it('DEFAULT_LOCALE is uk', () => {
    expect(DEFAULT_LOCALE).toBe('uk')
  })
  it('LOCALE_COOKIE_NAME is pref_locale', () => {
    expect(LOCALE_COOKIE_NAME).toBe('pref_locale')
  })
})

// Texts of the users screens that a review corrected: `extract` never touches a translation, so
// only this test notices one that goes back.
describe('the en catalog', () => {
  const po = readFileSync(join(__dirname, 'locales/en/messages.po'), 'utf-8')
  it.each([
    [
      'Статус контракту змінився. Ваші незбережені зміни скасовано',
      'The contract’s status changed. Your unsaved changes were discarded',
    ],
    ['Не вдалося зберегти контракт', 'Could not save the contract'],
    [
      'Не вдалося позначити контракт готовим до підписання',
      'Could not mark the contract ready to sign',
    ],
    ['Не вдалося завантажити команди', 'Could not load the teams'],
    ['Спробуйте ще раз трохи пізніше.', 'Try again a little later.'],
  ])('%s', (uk, en) => {
    expect(po).toContain(`msgid "${uk}"\nmsgstr "${en}"\n`)
  })

  it('the swipe action on a user says what the sheet says', () => {
    expect(po).toContain('msgctxt "user row action"\nmsgid "Змінити"\nmsgstr "Edit"\n')
  })

  it('a team and its drop: no dash, no straight apostrophe', () => {
    expect(po).toContain(
      '</1> are a linked pair: you cannot remove just one. Archiving covers: the drop’s <2>profile</2>',
    )
  })
})

describe('resolveLocale', () => {
  it('takes the first supported candidate by language prefix', () => {
    expect(resolveLocale(['fr-FR', 'en-US', 'uk'])).toBe('en')
  })
  it('falls back to uk when nothing matches', () => {
    expect(resolveLocale([undefined, null, 'de'])).toBe(DEFAULT_LOCALE)
  })
  it('localeSchema rejects ru', () => {
    expect(localeSchema.safeParse('ru').success).toBe(false)
  })
  it('trims surrounding whitespace before matching the prefix', () => {
    expect(resolveLocale([' en-US '])).toBe('en')
  })
})
