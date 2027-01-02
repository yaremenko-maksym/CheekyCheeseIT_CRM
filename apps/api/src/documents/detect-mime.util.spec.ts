import { describe, expect, it } from 'vitest'
import { detectMimeFromBuffer } from './detect-mime.util'

const ascii = (text: string): number[] => [...Buffer.from(text, 'ascii')]
const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from }, (_, i) => from + i)

/** The shortest buffer of each type, and the positions its signature occupies. */
const SIGNATURES: [mime: string, bytes: number[], signature: number[]][] = [
  ['image/jpeg', [0xff, 0xd8, 0xff, 0xe0], range(0, 3)],
  ['image/png', [0x89, ...ascii('PNG')], range(0, 4)],
  ['application/pdf', ascii('%PDF'), range(0, 4)],
  ['image/webp', ascii('RIFF0000WEBP'), [...range(0, 4), ...range(8, 12)]],
  ['image/heic', ascii('0000ftypheic'), range(4, 12)],
]

describe('detectMimeFromBuffer', () => {
  it.each(SIGNATURES)('%s: the signature alone is enough', (mime, bytes) => {
    expect(detectMimeFromBuffer(Buffer.from(bytes))).toBe(mime)
  })

  it.each(SIGNATURES)('%s: one byte short is unrecognized', (_mime, bytes) => {
    expect(detectMimeFromBuffer(Buffer.from(bytes.slice(0, -1)))).toBeNull()
  })

  it.each(SIGNATURES)('%s: any wrong signature byte is unrecognized', (_mime, bytes, signature) => {
    const accepted = signature.filter((at) => {
      const buf = Buffer.from(bytes)
      buf[at] = 0x00
      return detectMimeFromBuffer(buf) !== null
    })
    expect(accepted).toEqual([])
  })

  it.each(['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1', 'avif'])(
    'the ftyp brand %s reads as HEIC',
    (brand) => {
      expect(detectMimeFromBuffer(Buffer.from(`0000ftyp${brand}0000`))).toBe('image/heic')
    },
  )

  it('an MP4 (ftyp brand isom) is unrecognized', () => {
    expect(detectMimeFromBuffer(Buffer.from('0000ftypisom0000'))).toBeNull()
  })
})
