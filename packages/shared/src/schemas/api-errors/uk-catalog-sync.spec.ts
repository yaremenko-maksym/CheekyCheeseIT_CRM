import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  API_ERROR_CODES,
  API_ERROR_FALLBACK_EN,
  API_ERROR_MESSAGES,
  type ApiErrorCode,
} from './index'

/**
 * COPY-H-2 (#1689): the web client renders the catalog msgstr, not the source text, and
 * `lingui extract` never overwrites an existing msgstr of an explicit id. A source text changed
 * without a hand edit of the `.po` therefore keeps showing the old one, with every gate green.
 * The source is the descriptor `message` for `uk` and the fallback registry for `en`.
 */
describe.each([
  { locale: 'uk', sourceOf: (code: ApiErrorCode) => API_ERROR_MESSAGES[code].message },
  { locale: 'en', sourceOf: (code: ApiErrorCode) => API_ERROR_FALLBACK_EN[code] },
])('$locale catalog vs api-error source texts', ({ locale, sourceOf }) => {
  const po = readFileSync(join(__dirname, `../../i18n/locales/${locale}/messages.po`), 'utf8')

  /** `msgid` → `msgstr`. A missing or wrapped entry is absent here, so it shows up as drift. */
  const msgstr = new Map(
    [...po.matchAll(/^msgid "(api-error\.\w+)"\nmsgstr "(.+)"$/gm)].map(([, id, text]) => [
      id,
      JSON.parse(`"${text}"`) as string,
    ]),
  )

  it('reads an entry for the registry at all', () => {
    expect(API_ERROR_CODES.length).toBeGreaterThan(0)
    expect(msgstr.size).toBeGreaterThanOrEqual(API_ERROR_CODES.length)
  })

  it('every msgstr equals its source text', () => {
    const drift = API_ERROR_CODES.map((code) => {
      const { id } = API_ERROR_MESSAGES[code]
      return { id, source: sourceOf(code), catalog: msgstr.get(id) }
    }).filter(({ source, catalog }) => catalog !== source)
    expect(drift).toEqual([])
  })
})
