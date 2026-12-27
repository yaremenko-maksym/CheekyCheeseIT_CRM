import { deflateSync } from 'node:zlib'
import { encodeResumeMessage } from '@crm/shared'
import { describe, expect, it } from 'vitest'
import { countTextOperators, inspectPdfContent } from './resume-pdf-inspect.util'

const latin1 = (text: string): Buffer => Buffer.from(text, 'latin1')

/** One stream object; `body` touches both keywords, so its length is exact. */
const stream = (body: string | Buffer, dict = '', eol = '\n'): Buffer =>
  Buffer.concat([
    latin1(`<< ${dict} >>\nstream${eol}`),
    typeof body === 'string' ? latin1(body) : body,
    latin1('endstream\n'),
  ])

describe('inspectPdfContent: which bytes are the stream', () => {
  it.each([
    ['nothing', ''],
    ['LF', '\n'],
    ['CR', '\r'],
    ['CR LF', '\r\n'],
  ])('%s after the keyword is not content', async (_name, eol) => {
    await expect(inspectPdfContent(stream('(ab) Tj', '', eol), 1)).resolves.toMatchObject({
      streams: 1,
      contentBytes: 7,
      textOperators: 1,
    })
  })

  it('reads a stream whose keyword is the first byte of the file', async () => {
    await expect(inspectPdfContent(latin1('stream\nabcendstream'), 1)).resolves.toMatchObject({
      streams: 1,
      contentBytes: 3,
    })
  })

  it('a stray endstream before the first stream starts nothing', async () => {
    const pdf = Buffer.concat([latin1('endstream\n'), stream('abc')])
    await expect(inspectPdfContent(pdf, 1)).resolves.toMatchObject({ streams: 1, contentBytes: 3 })
  })

  it('a stream that never ends is not counted', async () => {
    await expect(inspectPdfContent(latin1('<< >>\nstream\nabc Tj '), 1)).resolves.toMatchObject({
      streams: 0,
      contentBytes: 0,
    })
  })

  it('the word stream at the end of a body starts no second stream', async () => {
    await expect(inspectPdfContent(stream('a stream'), 1, 1000)).resolves.toMatchObject({
      streams: 1,
      contentBytes: 8,
    })
  })
})

describe('inspectPdfContent: what a stream is charged', () => {
  it.each([
    '/Subtype /Image',
    '/Subtype/Image',
    '/Filter /DCTDecode',
    '/Filter /JPXDecode',
    '/Filter /JBIG2Decode',
    '/Filter /CCITTFaxDecode',
  ])('%s: image data, not charged', async (dict) => {
    await expect(inspectPdfContent(stream(' Tj Tj', dict), 1, 5)).resolves.toMatchObject({
      streams: 1,
      contentBytes: 0,
      textOperators: 0,
    })
  })

  it('compressed bytes without a FlateDecode filter are charged as they are', async () => {
    const packed = deflateSync(latin1(' Tj'.repeat(1000)))
    await expect(inspectPdfContent(stream(packed), 1)).resolves.toMatchObject({
      contentBytes: packed.length,
    })
    await expect(
      inspectPdfContent(stream(packed, '/Filter /FlateDecode'), 1),
    ).resolves.toMatchObject({ contentBytes: 3000 })
  })

  it('stops unpacking at the budget: the damaged tail behind it is never reached', async () => {
    const packed = deflateSync(Buffer.alloc(4 * 1024 * 1024))
    const damaged = packed.subarray(0, packed.length / 2)
    await expect(
      inspectPdfContent(stream(damaged, '/Filter /FlateDecode'), 1, 1024 * 1024),
    ).rejects.toThrow('RESUME_PDF_TOO_LARGE')
  })

  it('the busiest stream is the largest one, not the last one', async () => {
    const pdf = Buffer.concat([stream(' Tj Tj Tj'), stream(' Tj')])
    await expect(inspectPdfContent(pdf, 2)).resolves.toEqual({
      streams: 2,
      contentBytes: 12,
      amplifiedBytes: 18,
      textOperators: 4,
      largestStreamOperators: 3,
      amplifiedOperators: 6,
    })
  })
})

describe('inspectPdfContent: a stream that every page may read', () => {
  const tenBytes = '0123456789'
  // Three pages of ten bytes: 30 read, 10 stored.
  it('is charged once per page, up to the budget', async () => {
    await expect(inspectPdfContent(stream(tenBytes), 3, 30)).resolves.toMatchObject({
      contentBytes: 10,
      amplifiedBytes: 30,
    })
    await expect(inspectPdfContent(stream(tenBytes), 3, 29)).rejects.toThrow(
      encodeResumeMessage('RESUME_FILE_TOO_COMPLEX'),
    )
  })

  it('counts the largest stream, not the last one, and a document without pages as one page', async () => {
    const pdf = Buffer.concat([stream(tenBytes), stream('abc')])
    await expect(inspectPdfContent(pdf, 0, 13)).resolves.toMatchObject({ amplifiedBytes: 10 })
  })

  it.each([
    '/Length1 9000',
    '/Subtype /Type1C',
    '/Subtype/Type1C',
    '/Subtype /CIDFontType0C',
    '/Subtype /OpenType',
  ])('%s: a font program is read once, whatever the page count', async (dict) => {
    await expect(inspectPdfContent(stream(tenBytes, dict), 30, 10)).resolves.toMatchObject({
      contentBytes: 10,
      amplifiedBytes: 0,
    })
  })

  it.each(['/Length1 9', '/Subtype /Image'])(
    '%s in the object before it exempts nothing',
    async (dict) => {
      const pdf = Buffer.concat([
        latin1('4 0 obj\n'),
        stream('ab', dict),
        latin1('endobj\n5 0 obj\n'),
        stream(tenBytes),
      ])
      await expect(inspectPdfContent(pdf, 1)).resolves.toMatchObject({ amplifiedBytes: 10 })
    },
  )

  it('an endobj inside a string does not hide the filter', async () => {
    const pdf = stream(deflateSync(latin1('a'.repeat(5000))), '/Filter /FlateDecode /X (endobj)')
    await expect(inspectPdfContent(pdf, 1)).resolves.toMatchObject({ contentBytes: 5000 })
  })

  it.each(['/Length 10', '/Length10 1', '/Subtype /Form', '/Subtype /Type1Cx'])(
    '%s: not a font program',
    async (dict) => {
      await expect(inspectPdfContent(stream(tenBytes, dict), 30, 10)).rejects.toThrow(
        encodeResumeMessage('RESUME_FILE_TOO_COMPLEX'),
      )
    },
  )
})

describe('countTextOperators: what is a text operator', () => {
  it.each([
    'Tj',
    '(a) TJ',
    `(a) '`,
    '1 2 (a) "',
    '[(a)]TJ',
    '<41>Tj',
    '(a)Tj',
    ' Tj/F1',
    ' Tj[(a)]',
    ' Tj<41>',
    ' Tj(a)',
    ...['\t', '\n', '\v', '\f', '\r', ' ', '\u00a0'].map((space) => `${space}Tj${space}`),
  ])('%j holds one', (content) => {
    expect(countTextOperators(latin1(content), 10)).toBe(1)
  })

  it.each(['', ' Td ', ' T* ', ' Qj ', 'aTj ', ' Tja', '\bTj ', ' Tj\b', `it's`])(
    '%j holds none',
    (content) => {
      expect(countTextOperators(latin1(content), 10)).toBe(0)
    },
  )
})
