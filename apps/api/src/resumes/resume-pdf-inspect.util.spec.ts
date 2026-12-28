import { constants, deflateSync, type CompressCallback, type ZlibOptions } from 'node:zlib'
import { encodeResumeMessage } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { countTextOperators, inspectPdfContent, MAX_PDF_STREAMS } from './resume-pdf-inspect.util'

/** Bytes that zlib handed out: a refusal alone does not show that the unpacking stopped. */
const unpacked = vi.hoisted(() => ({ bytes: 0 }))
vi.mock('node:zlib', async (importOriginal) => {
  const zlib = await importOriginal<typeof import('node:zlib')>()
  return {
    ...zlib,
    inflate: (raw: Buffer, options: ZlibOptions, done: CompressCallback) =>
      zlib.inflate(raw, options, (err, out) => {
        unpacked.bytes += err ? 0 : out.length
        done(err, out)
      }),
    createInflate: (options: ZlibOptions) =>
      zlib.createInflate(options).on('data', (chunk: Buffer) => {
        unpacked.bytes += chunk.length
      }),
  }
})
beforeEach(() => {
  unpacked.bytes = 0
})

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

  it.each([
    ['in a title', '<< /Title (Live stream engineer) >>\n'],
    ['inside a word of a title', '<< /Title (upstream) >>\n'],
  ])('the word stream %s starts no stream', async (_name, info) => {
    const image = stream('0123456789', '/Subtype /Image')
    await expect(
      inspectPdfContent(Buffer.concat([latin1(info), image]), 30, 10),
    ).resolves.toMatchObject({ streams: 0, contentBytes: 0, amplifiedBytes: 0 })
  })

  it.each([
    ['right after the dictionary', '>>'],
    ['after spaces and a zero byte', '>> \0 '],
    ['on its own line after a comment', '>> % note\r'],
    ['after more blanks than the check reads', `>>${' '.repeat(40)}`],
  ])('the keyword %s starts a stream', async (_name, gap) => {
    const pdf = latin1(`<< ${gap}stream\nabcendstream`)
    await expect(inspectPdfContent(pdf, 1)).resolves.toMatchObject({ streams: 1, contentBytes: 3 })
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
      streams: 0,
      contentBytes: 0,
      textOperators: 0,
    })
  })

  // `/Fl` is the short name the parser accepts; the string moves the filter far from the keyword.
  it.each([
    ['the full filter name', '/Filter /FlateDecode'],
    ['the short filter name', '/Filter /Fl'],
    ['an endobj in a string', '/Filter /FlateDecode /X (endobj)'],
    ['a long string after the filter', `/Filter /FlateDecode /X (${'x'.repeat(600)})`],
  ])('compressed bytes are charged unpacked: %s', async (_name, dict) => {
    const packed = deflateSync(latin1(' Tj'.repeat(1000)))
    await expect(inspectPdfContent(stream(packed, dict), 1)).resolves.toMatchObject({
      contentBytes: 3000,
      textOperators: 1000,
    })
  })

  it('an image with a long palette in its dictionary is still an image', async () => {
    const dict = `/Subtype /Image /ColorSpace [/Indexed /DeviceRGB 255 (${'x'.repeat(768)})]`
    await expect(inspectPdfContent(stream('0123456789', dict), 30, 5)).resolves.toMatchObject({
      contentBytes: 0,
    })
  })

  it.each([
    ['whole', 1],
    ['damaged behind the budget', 0.5],
  ])('stops unpacking at the budget: a stream that is %s', async (_name, part) => {
    const packed = deflateSync(Buffer.alloc(4 * 1024 * 1024))
    const kept = packed.subarray(0, packed.length * part)
    await expect(
      inspectPdfContent(stream(kept, '/Filter /FlateDecode'), 1, 1024 * 1024),
    ).rejects.toThrow('RESUME_PDF_TOO_LARGE')
    expect(unpacked.bytes).toBeLessThanOrEqual(1024 * 1024)
  })

  // The parser keeps what it unpacked before the damage. zlib gives it in chunks of 1 KB, so less
  // than one chunk may be missing.
  const damaged: Array<[string, (content: Buffer) => Buffer]> = [
    [
      'a wrong checksum',
      (content) => Buffer.concat([deflateSync(content).subarray(0, -4), Buffer.alloc(4)]),
    ],
    ['a cut end', (content) => deflateSync(content).subarray(0, -4)],
    [
      'a broken block',
      (content) =>
        Buffer.concat([
          deflateSync(content, { finishFlush: constants.Z_SYNC_FLUSH }),
          Buffer.from([0x07]),
        ]),
    ],
  ]

  it.each(damaged)('%s: the bytes in front of it are charged', async (_name, pack) => {
    const content = latin1(' Tj'.repeat(10_000))
    const info = await inspectPdfContent(stream(pack(content)), 1)
    expect(info.contentBytes).toBeGreaterThan(content.length - 1024)
    expect(info.contentBytes).toBeLessThanOrEqual(content.length)
    expect(info.textOperators).toBeGreaterThan(10_000 - 1024 / 3)
  })

  it.each(damaged)('%s does not hide a stream that every page reads', async (_name, pack) => {
    const packed = pack(Buffer.alloc(2 * 1024 * 1024))
    await expect(inspectPdfContent(stream(packed), 30)).rejects.toThrow('RESUME_FILE_TOO_COMPLEX')
  })

  it('plain content behind a few compressed bytes is charged as it is', async () => {
    const body = Buffer.concat([deflateSync(Buffer.alloc(0)), latin1(' Tj Tj')])
    await expect(inspectPdfContent(stream(body), 1)).resolves.toMatchObject({
      contentBytes: body.length,
      textOperators: 2,
    })
  })

  it('the number of streams is limited, before the next one is unpacked', async () => {
    const full = Buffer.concat(Array.from({ length: MAX_PDF_STREAMS }, () => stream('x')))
    await expect(inspectPdfContent(full, 1)).resolves.toMatchObject({ streams: MAX_PDF_STREAMS })
    const overBudget = stream(deflateSync(Buffer.alloc(1024 * 1024)))
    await expect(
      inspectPdfContent(Buffer.concat([full, overBudget]), 1, 512 * 1024),
    ).rejects.toThrow('RESUME_FILE_TOO_COMPLEX')
  })

  // The number of streams in two pages with 3 000 different Chinese characters that Chrome printed.
  it('a file with the 3 224 streams of a real print is accepted', async () => {
    const pdf = Buffer.concat(Array.from({ length: 3224 }, () => stream('x')))
    await expect(inspectPdfContent(pdf, 2)).resolves.toMatchObject({ streams: 3224 })
  })

  it('image data is never unpacked, so it does not count towards the limit', async () => {
    const images = Array.from({ length: MAX_PDF_STREAMS + 1 }, () => stream('x', '/Subtype /Image'))
    await expect(
      inspectPdfContent(Buffer.concat([...images, stream('x')]), 1),
    ).resolves.toMatchObject({ streams: 1 })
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
    '/Type /EmbeddedFile',
    '/Type/EmbeddedFile',
    '/Type /Metadata /Subtype /XML',
  ])('%s: read once, whatever the page count', async (dict) => {
    await expect(inspectPdfContent(stream(tenBytes, dict), 30, 10)).resolves.toMatchObject({
      contentBytes: 10,
      amplifiedBytes: 0,
    })
  })

  it.each([
    ['TrueType', '\0\x01\0\0'],
    ['TrueType of old Macs', 'true'],
    ['a TrueType collection', 'ttcf'],
    ['OpenType', 'OTTO'],
    ['a colour profile', `${' '.repeat(36)}acsp`],
  ])('%s without a mark in its dictionary is known by its first bytes', async (_name, start) => {
    const body = latin1(start.padEnd(50))
    await expect(
      inspectPdfContent(stream(deflateSync(body), '/Filter /FlateDecode'), 30, 50),
    ).resolves.toMatchObject({ contentBytes: 50, amplifiedBytes: 0 })
    // Stored without compression, the raw bytes are the font.
    await expect(inspectPdfContent(stream(body), 30, 50)).resolves.toMatchObject({
      contentBytes: 50,
      amplifiedBytes: 0,
    })
    // The same bytes later in the stream are no signature.
    await expect(
      inspectPdfContent(stream(Buffer.concat([latin1('q'), body])), 30, 51),
    ).rejects.toThrow(encodeResumeMessage('RESUME_FILE_TOO_COMPLEX'))
  })

  it.each(['/Length1 9', '/Subtype /Image'])(
    '%s in the object before it exempts nothing',
    async (dict) => {
      const pdf = Buffer.concat([
        latin1(`4 0 obj\n<< ${dict} >>\nendobj\n5 0 obj\n`),
        stream(tenBytes),
      ])
      await expect(inspectPdfContent(pdf, 1)).resolves.toMatchObject({ amplifiedBytes: 10 })
    },
  )

  it.each(['/Length 10', '/Length10 1', '/Subtype /Form', '/Subtype /Type1Cx', '/Type /MetadataX'])(
    '%s: read by every page',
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
