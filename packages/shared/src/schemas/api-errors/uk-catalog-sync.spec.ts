import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { API_ERROR_CODES, API_ERROR_MESSAGES } from './index'

/**
 * COPY-H-2 (#1689): the web client renders the `uk` msgstr, not the source `message`, and
 * `lingui extract` never overwrites an existing msgstr of an explicit id. A source text changed
 * without a hand edit of the `.po` therefore keeps showing the old one, with every gate green.
 */
const UK_PO = readFileSync(join(__dirname, '../../i18n/locales/uk/messages.po'), 'utf8')

/** `msgid` → `msgstr`. A missing or wrapped entry is absent here, so it shows up as drift. */
const ukMsgstr = new Map(
  [...UK_PO.matchAll(/^msgid "(api-error\.\w+)"\nmsgstr "(.+)"$/gm)].map(([, id, text]) => [
    id,
    JSON.parse(`"${text}"`) as string,
  ]),
)

describe('uk catalog vs api-error source texts', () => {
  it('reads an entry for the registry at all', () => {
    expect(API_ERROR_CODES.length).toBeGreaterThan(0)
    expect(ukMsgstr.size).toBeGreaterThanOrEqual(API_ERROR_CODES.length)
  })

  it('every uk msgstr equals its source message', () => {
    const drift = API_ERROR_CODES.map((code) => API_ERROR_MESSAGES[code])
      .filter(({ id, message }) => ukMsgstr.get(id) !== message)
      .map(({ id }) => ({ id, catalog: ukMsgstr.get(id) }))
    expect(drift).toEqual([])
  })
})
