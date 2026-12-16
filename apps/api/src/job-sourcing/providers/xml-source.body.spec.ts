import { describe, expect, it } from 'vitest'

import { xmlPort } from '../xml/bounded-xml-port'
import { DEFAULT_XML_LIMITS } from '../xml/xml-limits'
import type { XmlLimits } from '../xml/xml-port'
import type { CollectionContext, FetchedBytes, FetchRequest } from './reporting-provider'
import { decodeXmlBody, parseXmlBody, xmlBodySeam } from './xml-source.provider'

/**
 * The XML body helpers at their own seam: the decoded-text byte charge (`parseXmlBody`), the
 * page-wide mojibake refusal (`decodeXmlBody`) and the bytes fetch seam (`xmlBodySeam`).
 */

const FFFD = '�'
const limitsOf = (overrides: Partial<XmlLimits>): XmlLimits => ({
  ...DEFAULT_XML_LIMITS,
  ...overrides,
})
/** A document whose UTF-16 length is `chars` and whose UTF-8 length is larger (2 bytes per `я`). */
function cyrillic(chars: number): string {
  const head = '<r>'
  const tail = '</r>'
  return head + 'я'.repeat(chars - head.length - tail.length) + tail
}
const utf8Length = (text: string) => new TextEncoder().encode(text).byteLength

describe('parseXmlBody — what is charged against maxBytes', () => {
  it('a TEXT read is charged its UTF-8 bytes by default', () => {
    const text = cyrillic(40)
    const parsed = parseXmlBody(text, limitsOf({ maxBytes: 40 }), xmlPort, ['r'])

    expect(utf8Length(text)).toBeGreaterThan(40)
    expect(parsed).toMatchObject({ ok: false, code: 'PAYLOAD_TOO_LARGE' })
  })

  it('a DECODED text is charged its characters: at the cap it parses, though its UTF-8 is longer', () => {
    const text = cyrillic(40)
    const parsed = parseXmlBody(text, limitsOf({ maxBytes: 40 }), xmlPort, ['r'], true)

    expect(parsed.ok).toBe(true)
  })

  it('a DECODED text one character over the cap is refused before the port, naming characters', () => {
    const text = cyrillic(41)
    const parsed = parseXmlBody(text, limitsOf({ maxBytes: 40 }), xmlPort, ['r'], true)

    expect(parsed).toEqual({
      ok: false,
      code: 'PAYLOAD_TOO_LARGE',
      message: 'TOO_MANY_BYTES: XML body is 41 characters, over the 40 byte cap',
    })
  })

  it('a DECODED text keeps every other limit of the caller', () => {
    const text = '<r><a/><a/><a/><a/><a/></r>'
    const parsed = parseXmlBody(text, limitsOf({ maxElements: 2 }), xmlPort, ['a'], true)

    expect(parsed).toMatchObject({ ok: false, code: 'PAYLOAD_TOO_LARGE' })
  })
})

describe('decodeXmlBody — the page-wide mojibake refusal', () => {
  const doc = (encoding: string, title: string) =>
    `<?xml version="1.0" encoding="${encoding}"?><urlset><url><loc>${title}</loc></url></urlset>`

  it('refuses U+FFFD under a non-UTF-8 declaration as drift', () => {
    const decoded = decodeXmlBody(doc('windows-1251', `a${FFFD}b`), DEFAULT_XML_LIMITS, xmlPort, [
      'url',
    ])

    expect(decoded).toMatchObject({ ok: false, code: 'PARSE_DRIFT' })
    expect(decoded.ok ? '' : decoded.message).toContain('"windows-1251"')
  })

  it('keeps a clean document under the same declaration', () => {
    const decoded = decodeXmlBody(doc('windows-1251', 'ab'), DEFAULT_XML_LIMITS, xmlPort, ['url'])

    expect(decoded.ok).toBe(true)
  })

  it('returns the parser`s own refusal for a malformed body', () => {
    const decoded = decodeXmlBody('<urlset><url>', DEFAULT_XML_LIMITS, xmlPort, ['url'])

    expect(decoded).toMatchObject({ ok: false, code: 'PARSE_DRIFT' })
    expect(decoded.ok ? '' : decoded.message).not.toContain('replacement')
  })
})

describe('xmlBodySeam — the bytes fetch seam', () => {
  const REQUEST: FetchRequest = { url: 'https://feeds.example/jobs.xml' }

  function bytesCtx(answers: Array<Partial<FetchedBytes>>): CollectionContext {
    let at = 0
    const fetchBytes = async (): Promise<FetchedBytes> => ({
      status: 200,
      bytes: new Uint8Array(0),
      contentType: null,
      headers: {},
      etag: null,
      ...answers[at++],
    })
    return { fetchBytes } as unknown as CollectionContext
  }
  const encode = (text: string) => new TextEncoder().encode(text)

  it('a non-200 answer has an empty body, even when bytes came with it', async () => {
    const seam = xmlBodySeam(
      bytesCtx([{ status: 304, bytes: encode('<r/>') }]),
      DEFAULT_XML_LIMITS,
      xmlPort,
      ['r'],
    )
    const answer = await seam.ctx.fetchText(REQUEST)

    expect(answer.status).toBe(304)
    expect(answer.bodyText).toBe('')
  })

  it('an undecodable body is answered empty and decoded as the port`s refusal', async () => {
    const seam = xmlBodySeam(
      bytesCtx([{ bytes: Uint8Array.from([0x3c, 0x72, 0x3e, 0xff, 0x3c, 0x2f, 0x72, 0x3e]) }]),
      DEFAULT_XML_LIMITS,
      xmlPort,
      ['r'],
    )
    const answer = await seam.ctx.fetchText(REQUEST)

    expect(answer.bodyText).toBe('')
    expect(seam.decode(answer.bodyText)).toMatchObject({
      ok: false,
      code: 'PARSE_DRIFT',
      message: expect.stringMatching(/^UNDECODABLE: /),
    })
  })

  it('a recorded failure does not shadow a non-empty body (a cache replay)', async () => {
    const seam = xmlBodySeam(
      bytesCtx([{ bytes: Uint8Array.from([0xff]) }]),
      DEFAULT_XML_LIMITS,
      xmlPort,
      ['r'],
    )
    await seam.ctx.fetchText(REQUEST)

    expect(seam.decode('<r/>').ok).toBe(true)
  })

  it('an empty body with no recorded failure is malformed XML, not an adapter invariant', () => {
    const seam = xmlBodySeam(bytesCtx([]), DEFAULT_XML_LIMITS, xmlPort, ['r'])

    expect(seam.decode('')).toMatchObject({ ok: false, code: 'PARSE_DRIFT' })
  })

  it('charges a text it decoded by characters, not by its UTF-8 re-encoding', () => {
    const seam = xmlBodySeam(bytesCtx([]), limitsOf({ maxBytes: 40 }), xmlPort, ['r'])

    expect(seam.decode(cyrillic(40)).ok).toBe(true)
  })

  it('a failure outside the decoder`s contract propagates instead of being recorded', async () => {
    const seam = xmlBodySeam(
      bytesCtx([{ bytes: null as unknown as Uint8Array }]),
      DEFAULT_XML_LIMITS,
      xmlPort,
      ['r'],
    )

    await expect(seam.ctx.fetchText(REQUEST)).rejects.toBeInstanceOf(TypeError)
  })
})
