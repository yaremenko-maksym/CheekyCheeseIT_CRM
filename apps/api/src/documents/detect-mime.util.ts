/**
 * Detect the actual MIME type of a buffer by inspecting its magic bytes.
 *
 * Why not `file-type` npm package: it is ESM-only since v17 and this codebase
 * compiles to CommonJS (tsconfig `"module": "CommonJS"`). We support exactly
 * the five types in DOCUMENT_MIME_WHITELIST, so a small inline detector is
 * simpler and has zero extra dependencies.
 *
 * Returns the detected MIME string, or null when the signature is unknown
 * (caller treats null as "unrecognized binary").
 */
export function detectMimeFromBuffer(buf: Buffer): string | null {
  // A JPEG signature is 3 bytes long: a 3-byte file is not an image
  if (buf.length < 4) return null

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png'

  // WebP: RIFF????WEBP (bytes 0-3 = "RIFF", bytes 8-11 = "WEBP")
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  )
    return 'image/webp'

  // PDF: %PDF
  if (buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46)
    return 'application/pdf'

  // HEIC / HEIF: ftyp box at offset 4 (bytes 4-7), brand at 8-11.
  // Common brands: heic, heix, hevc, hevx, mif1, msf1, avif.
  // The ftyp box major-brand starts at byte 8 and is 4 ASCII chars.
  if (buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) {
    const brand = buf.subarray(8, 12).toString('ascii')
    if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1', 'avif'].includes(brand))
      return 'image/heic'
  }

  return null
}
