/**
 * What a PDF may cost before a parser touches it: pages, decoded bytes and text operators.
 * Imported through `./resume-source.util`, which exports the public names.
 */
import { promisify } from 'node:util'
import { constants, createInflate, inflate } from 'node:zlib'
import { encodeResumeMessage } from '@crm/shared'
import { ResumeSourceRefusal } from './resume-source-refusal'

/** PDF `FlateDecode` is zlib-wrapped, unlike zip's raw deflate. */
const inflateAsync = promisify(inflate)

/** Max pages we will parse out of a PDF (a resume is not a 500-page book). */
export const MAX_PDF_PAGES = 30

/**
 * Max decoded CONTENT-STREAM bytes a PDF may hold — a MEMORY bound.
 *
 * Measured across 95 real PDFs (CVs, contracts, invoices, scans) once image
 * XObjects are excluded: the largest is 8.89 MB. 32 MB is ~3.6x that.
 *
 * ==========================================================================
 * THIS CONSTANT ALSO CAPS CPU. DO NOT RAISE IT FOR MEMORY REASONS ALONE.
 * ==========================================================================
 * `countTextOperators` exits early only once matches EXCEED
 * `MAX_PDF_TEXT_OPERATORS`. An input with FEWER matches never reaches that
 * exit, so the scan runs over everything it was handed — and a stream of
 * `" TjX"` repeated holds ZERO operators while filling this budget exactly.
 * The work is therefore
 *
 *   O( min( offset of the (limit+1)-th match, decoded bytes ) )
 *
 * and the second term is bounded by NOTHING BUT THIS NUMBER. Measured on 32 MB
 * of operator-free filler: 56-132 ms depending on how warm the code is, and
 * that figure scales LINEARLY with this cap. Raise it to 128 MB for memory
 * headroom and the stall quadruples, with nothing in the memory-shaped
 * reasoning to hint at it.
 *
 * Pinned by "pins MAX_PDF_CONTENT_BYTES — raising it also raises a main-thread
 * stall" in resume-text-extraction.service.spec.ts, which fails on a raise; the
 * cost itself is characterised by the opt-in `RESUME_PERF` test beside it.
 * (This used to name a test that no longer exists — the earlier timing gate,
 * removed when the always-on assertions became functional. A comment citing a
 * deleted test is the same defect as a comment citing an unmeasured number.)
 *
 * It bounds `pages x largest stream` too (owner decision 2026-12-27): the parser reads a stream that
 * all pages share once per page, and 31 MiB shared by 30 pages did not finish in 240 s. Every stream
 * counts there except images and what `isReadOnce` names. The price is that a long file with one very
 * large stream is refused even when only one page uses it: over about 1 MB on 30 pages.
 * It is no proof. These shapes get past it:
 *   - many streams that all pages share;
 *   - content marked as an image (`/Subtype /Image`: not charged at all), a font, an attachment or
 *     metadata;
 *   - content that begins like a font or colour profile (`true `, `OTTO `, `acsp` at byte 36): it
 *     passes `isReadOnce` and the parser still reads it as page text;
 *   - a chain of filters (Flate twice, ASCIIHex then Flate): only one Flate layer is unpacked;
 *   - Flate data that zlib refuses and the parser still reads (for example a window size over 32 KB,
 *     a match that points before the start of the data, an empty block with a wrong length check):
 *     only the raw size, or what zlib gave before that place, is charged;
 *   - a file built to mislead this byte scan.
 * `pages x all content` would refuse real documents, so for those shapes the sandbox deadline stays
 * the bound.
 */
export const MAX_PDF_CONTENT_BYTES = 32 * 1024 * 1024

/**
 * Max streams of a PDF that are unpacked, so images do not count. Each costs an unpack call in the API
 * process, before the sandbox deadline starts: 3 MiB of tiny streams took 34 s, 9 500 streams take
 * about 0.6 s. A PDF printed by Chrome can hold thousands: two pages with 3 000 different Chinese
 * characters have 3 224.
 */
export const MAX_PDF_STREAMS = 10_000

/**
 * Max text-showing OPERATORS a PDF may ask `extractText` to execute — the CPU
 * bound, and the only metric here that tracks the cost.
 *
 * The PDF branch had no size guard at all: `RESUME_SOURCE_MAX_BYTES` measures
 * compressed bytes and `MAX_PDF_PAGES` measures pages, while `extractText` pays
 * per operator. Measured on the real intake path:
 *
 *   pages  file    verdict    worst continuous stall
 *     30    12 KB  accepted     6 109 ms
 *     30    24 KB  accepted    23 267 ms   (884 MB resident)
 *
 * 24 KB is a four-hundredth of the permitted 10 MB.
 *
 * BYTES WOULD NOT HAVE WORKED, and trying them first is what produced this
 * number honestly: decoded content bytes do not separate the two populations at
 * all. The attack decodes to 0.8 MB while real image-heavy documents reach
 * 8.9 MB, so any byte threshold either passes the attack or rejects real CVs.
 * Operator counts separate them by an order of magnitude:
 *
 *   population                     amplified operators   worst stall
 *   95 real PDFs (max)                        56 880        749 ms
 *   attack, 20k ops x 30 pages                600 000      6 109 ms
 *   attack, 60k ops x 30 pages              1 800 000     23 267 ms
 *
 * 80 000 is 1.4x the busiest real document (itself a lone outlier — the next
 * highest is 7 965) and 7.5x below the cheapest attack. The tightness is
 * deliberate and the ceiling is set by the real corpus, not by taste: an
 * adversarial shape at the busiest real document's own operator count already
 * costs 1 412 ms, so accepting all 95 real files means tolerating roughly that.
 * Measured at the cap: 1 894 ms. Removing that residual needs extraction off
 * the main thread, which is tracked separately.
 *
 * AMPLIFICATION: `/Contents` may point every page at the SAME stream, so N
 * pages cost N executions of it. The bound charges `pages x busiest stream` as
 * well as the plain total; for an ordinary document the two nearly agree, and
 * for the shared-stream trick they diverge by exactly the amplification factor.
 */
export const MAX_PDF_TEXT_OPERATORS = 80_000

/**
 * Stream filters whose payload is image data: handed to an image codec, never
 * walked as content operators.
 *
 * NOT sufficient on its own, and finding that out cost a second measurement
 * pass: the single most common image encoding in a real PDF is plain
 * `/FlateDecode` over raw samples, which is indistinguishable from a content
 * stream by filter alone. Counting those made 13 of 95 real files — including
 * two actual CVs — look like 25-130 MB of "content" and get rejected, while the
 * genuine attack measured 0.8 MB. The authoritative marker is the XObject
 * subtype, so `isPdfImageStream` checks that first.
 */
const PDF_IMAGE_FILTERS = ['DCTDecode', 'JPXDecode', 'JBIG2Decode', 'CCITTFaxDecode']

/** Dictionary marks of an embedded font program, an attachment and XMP metadata. */
const PDF_READ_ONCE_MARK =
  /\/Length1\b|\/Subtype\s*\/(?:Type1C|CIDFontType0C|OpenType)\b|\/Type\s*\/(?:EmbeddedFile|Metadata)\b/

/** First bytes of TrueType and OpenType files: `pdf-lib` embeds a whole font without any mark. */
const FONT_FILE_STARTS = ['\0\x01\0\0', 'true', 'ttcf', 'OTTO']

/**
 * True for a stream that is read once per document, so the page count does not multiply it: a font
 * program, a colour profile (`acsp` at byte 36), an attachment, metadata.
 */
function isReadOnce(dict: string, decoded: Buffer): boolean {
  const head = decoded.toString('latin1', 0, 40)
  return (
    PDF_READ_ONCE_MARK.test(dict) ||
    FONT_FILE_STARTS.some((start) => head.startsWith(start)) ||
    head.startsWith('acsp', 36)
  )
}

/**
 * True when the word `stream` after `before` is the keyword: it follows a dictionary or starts a line.
 * `endstream` is not, and neither is the word in a document title.
 */
function isStreamKeyword(before: string): boolean {
  return /(?:^|>>|[\r\n])[\s\0]*$/.test(before)
}

/**
 * True when the stream dictionary describes an image XObject rather than
 * something `extractText` walks. `/Subtype /Image` is the definitive signal;
 * the filter list catches image data that arrives without it.
 */
function isPdfImageStream(dict: string): boolean {
  if (/\/Subtype\s*\/Image/.test(dict)) return true
  return PDF_IMAGE_FILTERS.some((f) => dict.includes(f))
}

/**
 * What zlib gets out of `raw`: empty when it refuses the first bytes, null when the result is over
 * `maxBytes`. The parser reads a few shapes that zlib refuses, see `MAX_PDF_CONTENT_BYTES`.
 *
 * The parser keeps what it unpacked before a cut end, a wrong checksum or a broken block, so this does
 * too. zlib hands out the part before an error only as a stream of whole chunks, so up to one chunk
 * in front of the damage is missing.
 */
async function unpackFlate(raw: Buffer, maxBytes: number): Promise<Buffer | null> {
  try {
    return await inflateAsync(raw, {
      maxOutputLength: maxBytes,
      finishFlush: constants.Z_SYNC_FLUSH,
    })
  } catch (err: unknown) {
    // Stryker disable next-line OptionalChaining: zlib rejects with an Error, never with null.
    if ((err as { code?: string } | null)?.code === 'ERR_BUFFER_TOO_LARGE') return null
  }
  // The error came before `maxBytes`, so this second pass stays below it.
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    createInflate({ chunkSize: 1024 })
      .on('data', (chunk: Buffer) => chunks.push(chunk))
      .on('error', () => undefined)
      .on('close', () => resolve(Buffer.concat(chunks)))
      .end(raw)
  })
}

// ---------------------------------------------------------------------------
// PDF content-stream guard
// ---------------------------------------------------------------------------

export interface PdfInspection {
  /** Streams that were unpacked: every one that is not image data. */
  streams: number
  /** Decoded bytes of everything that is not image data (memory). */
  contentBytes: number
  /** `pages x the largest stream that is not read once`: the upper bound on bytes parsed. */
  amplifiedBytes: number
  /** Text-showing operators across all content streams. */
  textOperators: number
  /** The busiest single stream — the unit the page count multiplies. */
  largestStreamOperators: number
  /** `pages x largestStreamOperators` — the upper bound on parser work. */
  amplifiedOperators: number
}

/**
 * Establish, before `extractText` runs, that a PDF cannot demand more content
 * parsing than `maxContentBytes`.
 *
 * Deliberately a byte scan rather than a PDF parser: writing an object/xref
 * parser to defend a parser is how you end up with two parsers to defend. Each
 * `stream ... endstream` span is decoded under the remaining budget, so a
 * document over the cap is refused while most of it is still compressed.
 *
 * Image streams are skipped (see `PDF_IMAGE_FILTERS`). Every other stream is
 * inflated whatever its dictionary says: the parser also takes `/Fl` for
 * `/FlateDecode`. It is charged the larger of its raw and its unpacked bytes: an
 * uncompressed content stream is content the parser will still walk, and so is
 * what a damaged one gives before the damage.
 *
 * `pages` comes from pdf.js itself (`getDocumentProxy`, which reads the xref and
 * catalogue but no content), so the amplification factor is a fact rather than
 * a guess from a regex — object streams would hide page dictionaries from any
 * byte scan.
 */
export async function inspectPdfContent(
  buf: Buffer,
  pages: number,
  maxContentBytes: number = MAX_PDF_CONTENT_BYTES,
  maxTextOperators: number = MAX_PDF_TEXT_OPERATORS,
): Promise<PdfInspection> {
  let contentBytes = 0
  let textOperators = 0
  let largestStreamOperators = 0
  let largestStreamBytes = 0
  let streams = 0
  let cursor = 0
  let previousEnd = 0

  for (;;) {
    const start = buf.indexOf('stream', cursor, 'latin1')
    // Stryker disable next-line ConditionalExpression: at -1 the next search begins on the last byte, finds no `endstream`, and breaks too.
    if (start < 0) break
    if (!isStreamKeyword(buf.toString('latin1', start - 16, start))) {
      cursor = start + 'stream'.length
      continue
    }
    const end = buf.indexOf('endstream', start, 'latin1')
    // Stryker disable next-line EqualityOperator: `end` is never 0, the byte at `start` is the `s` of `stream`.
    if (end < 0) break

    // The dictionary may be long (a palette, an attacker's string), so it is read back to the previous
    // stream: each byte of the file once. An earlier object is not part of it.
    const before = buf.toString('latin1', previousEnd, start)
    const dict = before.slice(before.lastIndexOf('endobj') + 1)
    let dataStart = start + 'stream'.length
    if (buf[dataStart] === 0x0d) dataStart += 1
    if (buf[dataStart] === 0x0a) dataStart += 1

    // Stryker disable next-line StringLiteral: a cursor left on `endstream` is moved past it by the check above.
    cursor = end + 'endstream'.length
    previousEnd = cursor
    if (isPdfImageStream(dict)) continue

    streams += 1
    if (streams > MAX_PDF_STREAMS)
      throw new ResumeSourceRefusal(encodeResumeMessage('RESUME_FILE_TOO_COMPLEX'))

    const raw = buf.subarray(dataStart, end)
    const remaining = maxContentBytes - contentBytes
    if (remaining <= 0) throw new ResumeSourceRefusal(pdfTooBig(maxContentBytes))

    const unpacked = await unpackFlate(raw, remaining)
    if (unpacked === null) throw new ResumeSourceRefusal(pdfTooBig(maxContentBytes))
    // The parser reads the raw bytes or the unpacked ones: the larger cost is charged.
    const decoded = Math.max(raw.length, unpacked.length)

    contentBytes += decoded
    if (contentBytes > maxContentBytes) throw new ResumeSourceRefusal(pdfTooBig(maxContentBytes))

    if (!isReadOnce(dict, unpacked.length > 0 ? unpacked : raw))
      largestStreamBytes = Math.max(largestStreamBytes, decoded)

    const ops = Math.max(
      countTextOperators(raw, maxTextOperators),
      countTextOperators(unpacked, maxTextOperators),
    )
    textOperators += ops
    // Stryker disable next-line EqualityOperator: an equal count assigns the same number.
    if (ops > largestStreamOperators) largestStreamOperators = ops
    if (textOperators > maxTextOperators)
      throw new ResumeSourceRefusal(pdfTooBusy(maxTextOperators))
  }

  // N pages sharing one stream cost N executions of it.
  const amplifiedOperators = Math.max(1, pages) * largestStreamOperators
  if (amplifiedOperators > maxTextOperators)
    throw new ResumeSourceRefusal(pdfTooBusy(maxTextOperators))
  const amplifiedBytes = Math.max(1, pages) * largestStreamBytes
  if (amplifiedBytes > maxContentBytes)
    throw new ResumeSourceRefusal(encodeResumeMessage('RESUME_FILE_TOO_COMPLEX'))

  return {
    streams,
    contentBytes,
    amplifiedBytes,
    textOperators,
    largestStreamOperators,
    amplifiedOperators,
  }
}

/**
 * Count text-showing operators (`Tj`, `TJ`, `'`, `"`), stopping at `limit + 1`.
 *
 * A byte scan, not a tokeniser: the point is to bound the parser, and building
 * a PDF tokeniser to protect a PDF tokeniser only doubles the attack surface.
 * It can over-count when those letter pairs appear inside a string literal,
 * which is the safe direction for a guard — it can refuse a little early, never
 * a little late.
 *
 * ==========================================================================
 * WHY IT COUNTS INSTEAD OF COLLECTING
 * ==========================================================================
 * This used to be `text.match(/…/g).length`, which MATERIALISES EVERY MATCH
 * before anything is compared to anything. A 32 KB PDF whose stream carries
 * ~10.8 million operators therefore built a ten-million-element array on the
 * main thread — 731 ms of matching, 743 ms of event-loop lag in isolation,
 * 1 450 ms over live HTTP with four uploads against a limit of two — and only
 * then answered the question "is this over 80 000?".
 *
 * The file was rejected. The freeze happened BEFORE the rejection, which is the
 * whole lesson: the sandbox was built around the work assumed to be expensive,
 * while the CHECK IN FRONT OF IT was unbounded. That contradicts the invariant
 * written at the top of `sandboxed-process.ts` — one sandbox for every piece of
 * untrusted unbounded work — with a piece that never entered a sandbox at all.
 *
 * We do not need the list of operators; we need "more than the limit, yes or
 * no". Counting with an early exit answers exactly that. Returning `limit + 1`
 * rather than the true total is deliberate — every caller only compares against
 * the limit, and the true total is precisely the number that is expensive to
 * learn.
 *
 * A BYTE SCAN, not a regex over a decoded string — and the honest accounting of
 * what that bought is NOT what an earlier version of this comment claimed.
 *
 * It does NOT remove the sparse cost. Re-measured on 32 MB of operator-free
 * filler: regex 56-83 ms, byte scan 65-78 ms — the same order. On warm code the
 * scan is markedly WORSE: 132.0 ms against 26.4 ms, about five times slower,
 * because V8's regex engine compiles to native code while this loop stays
 * interpreted JavaScript per byte. So the worst case on the main thread went
 * UP, and saying otherwise papered over a regression.
 *
 * What it genuinely bought, also measured:
 *
 *   peak memory   96 MB -> 67 MB   (the 32 MB decoded string is never built —
 *                                   this is what un-wedged the test suite)
 *   dense path   4.4 ms -> 0.4 ms  (the early exit stops after limit+1 matches
 *                                   instead of walking to the first mismatch)
 *
 * Both are worth keeping, and neither is "the regex was the expense". The
 * sparse walk is still O(decoded bytes) and is still the residual cost; the
 * only thing bounding it is `MAX_PDF_CONTENT_BYTES`.
 *
 * WHAT THIS STILL DOES **NOT** MAKE BOUNDED — the honest half, restated.
 * The sparse case is now cheap, but it is still O(decoded bytes): the floor
 * under it is `MAX_PDF_CONTENT_BYTES`, NOT this limit. Boundedness rests on the
 * SIZE cap, which is why that constant carries a warning that it caps CPU as
 * well as memory.
 *
 * Timing figures live in the opt-in characterisation test rather than in this
 * comment, because a number written here goes stale silently — the last set did
 * (see the spec's `RESUME_PERF` block for why the always-on assertions are
 * functional and the timings are not).
 */
export function countTextOperators(decoded: Buffer, limit: number): number {
  let count = 0

  // Stryker disable next-line EqualityOperator: one step past the end reads undefined, which is no operator byte.
  for (let i = 0; i < decoded.length; i += 1) {
    const byte = decoded[i] as number

    // `Tj` / `TJ` (two bytes) or `'` / `"` (one).
    let opLength = 0
    if (byte === 0x54) {
      const next = decoded[i + 1]
      if (next === 0x6a || next === 0x4a) opLength = 2
    } else if (byte === 0x27 || byte === 0x22) {
      opLength = 1
    }
    if (opLength === 0) continue

    if (i > 0 && !isOperatorPrefixByte(decoded[i - 1] as number)) continue
    const after = i + opLength
    if (after < decoded.length && !isOperatorSuffixByte(decoded[after] as number)) continue

    count += 1
    if (count > limit) return count
    i = after - 1 // resume past the operator we just accepted
  }

  return count
}

/** `^` or whitespace or `]` `>` `)` — what may precede a text operator. */
function isOperatorPrefixByte(byte: number): boolean {
  return isPdfSpaceByte(byte) || byte === 0x5d || byte === 0x3e || byte === 0x29
}

/** `$` or whitespace or `/` `[` `<` `(` — what may follow one. */
function isOperatorSuffixByte(byte: number): boolean {
  return isPdfSpaceByte(byte) || byte === 0x2f || byte === 0x5b || byte === 0x3c || byte === 0x28
}

/** Matches JS `\s` over latin1: space, tab/LF/VT/FF/CR, and NBSP. */
function isPdfSpaceByte(byte: number): boolean {
  return byte === 0x20 || (byte >= 0x09 && byte <= 0x0d) || byte === 0xa0
}

function pdfTooBig(cap: number): string {
  return encodeResumeMessage('RESUME_PDF_TOO_LARGE', { mb: Math.floor(cap / 1024 / 1024) })
}

function pdfTooBusy(cap: number): string {
  return encodeResumeMessage('RESUME_PDF_TOO_BUSY', { max: cap })
}
