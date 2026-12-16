import { describe, expect, it } from 'vitest'
import { charsetOf, decodeXml } from './decode'
import { XmlPortError } from './xml-port'

/**
 * Backlog 295 — the external declaration (a `Content-Type` charset) ranks between the BOM and the
 * XML declaration (RFC 7303), and a header the bytes contradict falls back to the document's own order.
 */
const CP1251_TITLE = Uint8Array.of(0xcf, 0xf0, 0xe8, 0xe2, 0xb3, 0xf2) // "Привіт"
const ascii = (s: string) => new TextEncoder().encode(s)
const join = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}
const utf16le = (s: string) => new Uint8Array(Buffer.from(s, 'utf16le'))

describe('charsetOf', () => {
  it.each([
    ['text/xml; charset=windows-1251', 'windows-1251'],
    ['application/rss+xml;charset="UTF-16"', 'UTF-16'],
    ['text/xml; Charset = utf-8 ; q=1', 'utf-8'],
    ['text/xml', null],
    ['text/xml; charset=', null],
    ['text/xml; charset=" windows-1251 "', 'windows-1251'],
    ['text/xml; charset="  "', null],
    [null, null],
  ])('%s -> %s', (header, expected) => {
    expect(charsetOf(header)).toBe(expected)
  })
})

describe('decodeXml with an external charset', () => {
  it('decodes a declaration-less windows-1251 body by the header', () => {
    const decoded = decodeXml(join(ascii('<t>'), CP1251_TITLE, ascii('</t>')), 'windows-1251')
    expect(decoded).toMatchObject({ text: '<t>Привіт</t>', source: 'content-type' })
  })

  it('a BOM outranks the header', () => {
    const bytes = join(Uint8Array.of(0xef, 0xbb, 0xbf), ascii('<t>ok</t>'))
    expect(decodeXml(bytes, 'windows-1251')).toMatchObject({ source: 'bom', text: '<t>ok</t>' })
  })

  it('a blanket charset=utf-8 over a cp1251 body falls back to the declaration', () => {
    const bytes = join(
      ascii('<?xml version="1.0" encoding="windows-1251"?><t>'),
      CP1251_TITLE,
      ascii('</t>'),
    )
    const decoded = decodeXml(bytes, 'utf-8')
    expect(decoded.source).toBe('declaration')
    expect(decoded.text).toContain('Привіт')
  })

  it('a header naming a single-byte encoding over UTF-16-shaped bytes is ignored', () => {
    const decoded = decodeXml(utf16le('<t>Привіт</t>'), 'utf-8')
    expect(decoded).toMatchObject({ source: 'utf16-sniff', text: '<t>Привіт</t>' })
  })

  it('a utf-16 header with a utf-16 declaration and no BOM decodes', () => {
    const decoded = decodeXml(
      utf16le('<?xml version="1.0" encoding="utf-16"?><t>Привіт</t>'),
      'utf-16',
    )
    expect(decoded.text).toContain('<t>Привіт</t>')
    expect(decoded.declaredEncoding).toBe('utf-16')
  })

  it('an unknown header label falls back, and a body valid in nothing is still refused', () => {
    expect(decodeXml(ascii('<t>ok</t>'), 'x-no-such-charset').source).toBe('default')
    expect(() => decodeXml(join(ascii('<t>'), CP1251_TITLE, ascii('</t>')), 'utf-8')).toThrow(
      XmlPortError,
    )
  })
})
