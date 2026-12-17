import type { ZodType } from 'zod'
import { DEFAULT_USER_AGENT } from '../http/bounded-fetch'
import { xmlEnvelopeFingerprint } from './envelope-fingerprint'
import {
  DEFAULT_XML_LIMITS,
  type XmlDocument,
  type XmlFailureReason,
  type XmlLimits,
  type XmlPort,
  xmlPort,
  XmlPortError,
} from '../xml'
import { charsetOf, decodeXml } from '../xml/decode'
import {
  collectPages,
  type DecodedEnvelope,
  definePagedProvider,
  type EntryQuarantine,
  type PageLimits,
  type PageRequest,
  type PagedSourceSpec,
} from './api-json.provider'
import type {
  CollectionBatch,
  CollectionContext,
  CollectionErrorCode,
  FetchedText,
  FetchRequest,
  ReportingJobSourceProvider,
  SourceConfigFields,
  Validated,
} from './reporting-provider'

/**
 * The XML binding of the shared page loop (Task 2.4) — the "XML helper" the plan gives Personio,
 * and the layer the RSS/Atom base (`rss.provider.ts`) is built on.
 *
 * It binds `PagedSourceSpec.decodeEnvelope` to Seam 1 (`XmlPort`), so an XML-shaped API response
 * collects with the same checkpointing, metering, conditional cache and derived outcome as a JSON
 * one, and an adapter sees a namespace-resolved `XmlDocument` instead of a parser's tree. It knows
 * nothing about feeds: that is Seam 2, one layer up, and keeping it out of here is what gives
 * Personio a supported way in (Shape C in `docs/architecture/2026-10-20-xml-parser-dependency-review.md`).
 */

/** The port's five XML bounds plus the loop's two. */
export interface XmlSourceLimits extends XmlLimits, PageLimits {}

/**
 * The port's own bounds, and the loop bounds the JSON binding uses.
 *
 * THE CONSEQUENCE, STATED (SPEC-L-1): 10 pages / 500 items per page are the JSON binding's
 * numbers, NEVER MEASURED ON A REAL FEED. So a genuine feed carrying more than 500 entries in one
 * document FAILS with `PAYLOAD_TOO_LARGE` and collects nothing from that page — not truncated,
 * which would report a coverage we did not have, but not collected either. A board that publishes
 * 800 jobs in one RSS document is entirely plausible and would be dead on arrival until its
 * adapter raises `maxItemsPerPage` itself.
 *
 * RE-MEASURE AT THE FIRST AUTHENTIC CAPTURE. Authentic Djinni / WWR / EU Remote Jobs documents need
 * an outbound GET to a job board (owner authorisation, pending), so the honest number is not
 * knowable here; `apps/api/src/job-sourcing/providers/rss.provider.spec.ts` says the same about its
 * synthetic corpus. Until then an adapter whose feed is genuinely larger states its own ceiling.
 */
export const DEFAULT_XML_SOURCE_LIMITS: XmlSourceLimits = Object.freeze({
  ...DEFAULT_XML_LIMITS,
  maxPages: 10,
  maxItemsPerPage: 500,
})

/** An XML adapter: the format-neutral spec whose envelope is the parsed document itself. */
export interface XmlSourceSpec<TConfig extends SourceConfigFields, TItem> extends Omit<
  PagedSourceSpec<TConfig, XmlDocument, TItem>,
  'decodeEnvelope' | 'limits'
> {
  readonly configSchema: ZodType<TConfig>
  readonly limits?: Partial<XmlSourceLimits>
  /** The record element names of the feed (matched by local name): kept out of the fingerprint. */
  readonly recordElements: readonly string[]
}

/**
 * THE BODY ARRIVES AS BYTES, AND THE PORT DECIDES ITS ENCODING (backlog 295).
 *
 * `xmlBodySeam` below fetches through `CollectionContext.fetchBytes` and decodes with the port's
 * own fatal, BOM-aware decoder, honouring the `Content-Type` charset between the BOM and the XML
 * declaration (`decodeXml`). The shared page loop is text-shaped (it caches and replays a body as
 * text), so the seam hands it the CORRECTLY decoded text, and `parseXmlBody` re-encodes that text as
 * UTF-8 with `utf-8` as its external charset — an identity, so no byte-order mark is injected and a
 * `utf-16` declaration no longer contradicts one. A cached body replayed on a 304 is that same
 * decoded text, so a replay decodes exactly as the original did.
 *
 * A context without `fetchBytes` (a test double) keeps the lossy `fetchText` read; the per-entry
 * U+FFFD quarantine (`replacementCause`) is what still catches a body decoded wrongly there.
 */
const UTF8_ENCODER = new TextEncoder()

/**
 * Backlog 298, OWNER DECISION 2026-12-15: QUARANTINE THE OFFENDING ENTRY, KEEP THE REST, AND REFUSE
 * THE PAGE ONLY WHEN QUARANTINED ENTRIES / ALL ENTRIES ON IT EXCEED THIS RATIO.
 *
 * Why: a feed is ONE document, so a page-wide refusal for one hostile entry cost the whole source on
 * every run until the posting rolled off — and the U+FFFD half is third-party content, reachable by
 * anyone who can get text into the feed. Partial coverage beats none: the quarantined entries are
 * counted (`counts.quarantined`, so the run reports PARTIAL coverage, never a full inventory it did
 * not have) and logged once per run. Above the ratio the document is no longer one bad entry but a
 * bad document, and refusing it whole is the honest answer again. Applies to both shapes: an entry
 * holding U+FFFD under a non-UTF-8 declaration, and an identity collapse (distinct provider ids on
 * one identity key). Feed/XML bindings only; the JSON binding still refuses a collapse page-wide.
 */
export const MAX_QUARANTINED_ENTRY_RATIO = 0.2

/** Bounds a provider overran: the format is right, the size is past what we set. */
const BOUND_REASONS: ReadonlySet<XmlFailureReason> = new Set<XmlFailureReason>([
  'TOO_MANY_BYTES',
  'TOO_DEEP',
  'TOO_MANY_ELEMENTS',
  'TIME_BUDGET',
])

function classify(reason: XmlFailureReason): CollectionErrorCode {
  if (BOUND_REASONS.has(reason)) return 'PAYLOAD_TOO_LARGE'
  // The port's own internal invariant (`xml-port.ts`): a divergence between our pre-scan and the
  // parser is a bug in OUR scanner, and reporting it as the provider's drift would send whoever
  // reads the report to the wrong place.
  if (reason === 'PRESCAN_DIFFERENTIAL') return 'ADAPTER_INVARIANT'
  // Everything else — undecodable, malformed, a DOCTYPE, namespace-ill-formed — is a body that is
  // not the XML we can read, which is drift.
  return 'PARSE_DRIFT'
}

/**
 * The spellings of UTF-8 an XML declaration uses, where a U+FFFD can be the document's own
 * content. Compared CASE-FOLDED, so `UTF-8` — the canonical spelling, and the one the Personio
 * fixture uses — is one of these.
 *
 * NOT trimmed, deliberately. A `.trim()` was here and is gone: `encoding=" UTF-8 "` is not
 * well-formed, so the port refuses such a document before this function ever sees it (measured —
 * the test asserting it was accepted reported FAILED). The guard was unreachable, which the
 * mutation gate showed by leaving its mutant alive.
 *
 * `unicode-1-1-utf-8` was here and is deleted: it is an HTTP charset alias no XML declaration
 * writes, so nothing could observe its membership, and an unobservable member is better removed
 * than excused with a suppression.
 */
const UTF8_LABELS: ReadonlySet<string> = new Set(['utf-8', 'utf8'])

/** U+FFFD. Present in text only because a decode already failed, or because content holds it. */
const REPLACEMENT_CHARACTER = '�'

/**
 * A BODY HOLDING U+FFFD UNDER A NON-UTF-8 DECLARATION, REFUSED PAGE-WIDE (SPEC-M-1 = SR-M-1).
 *
 * Only for a caller outside the page loop (`decodeXmlBody`, the sitemap reader), which has no entry
 * to quarantine. The feed and XML bindings ask the same condition per entry (`replacementCause`,
 * backlog 298) and refuse the page only above `MAX_QUARANTINED_ENTRY_RATIO`.
 *
 * THE CONDITION IS "U+FFFD AND A DECLARATION THAT IS NOT UTF-8", not U+FFFD alone: a genuinely
 * UTF-8 document may carry the character as its own content. With the bytes seam (backlog 295) the
 * bindings decode bytes with the port's fatal decoder, so a wrongly decoded body is refused as
 * `UNDECODABLE` before this runs, no BOM is injected, and a `utf-16`-declaring feed collects. What
 * this still catches is a U+FFFD that is content (`&#xFFFD;`) or a body read through a context
 * without `fetchBytes`. Its blind spots: no declaration, a lying `utf-8` declaration, and mojibake
 * that decoded into valid characters rather than U+FFFD.
 */
function mojibakeDrift(bodyText: string, declaredEncoding: string | null): string | null {
  if (declaredEncoding === null) return null
  if (UTF8_LABELS.has(declaredEncoding.toLowerCase())) return null
  if (!bodyText.includes(REPLACEMENT_CHARACTER)) return null
  return (
    `the body declares ${JSON.stringify(declaredEncoding)} and arrived holding replacement ` +
    'characters, so its bytes were decoded as an encoding they are not'
  )
}

/** The cause an entry is quarantined for: U+FFFD under a non-UTF-8 declaration (backlog 298). */
export const REPLACEMENT_UNDER_LEGACY_DECLARATION =
  'REPLACEMENT_CHARACTER_UNDER_NON_UTF8_DECLARATION'

/**
 * Backlog 298, shape 1, PER ENTRY: the page-wide `mojibakeDrift` condition asked of one entry.
 * With byte-faithful decoding a U+FFFD is content (a `&#xFFFD;` reference, or a context without
 * `fetchBytes`), so one such entry is quarantined and the rest of the feed is kept.
 */
export function replacementCause(entry: unknown, declaredEncoding: string | null): string | null {
  if (declaredEncoding === null || UTF8_LABELS.has(declaredEncoding.toLowerCase())) return null
  return JSON.stringify(entry).includes(REPLACEMENT_CHARACTER)
    ? REPLACEMENT_UNDER_LEGACY_DECLARATION
    : null
}

/** The XML binding's per-entry quarantine (backlog 298): both shapes, under the ratio. */
export function xmlEntryQuarantine<TEnvelope, TItem>(
  declaredEncodingOf: (envelope: TEnvelope) => string | null,
): EntryQuarantine<TEnvelope, TItem> {
  return {
    maxRatio: MAX_QUARANTINED_ENTRY_RATIO,
    causeOf: (item, envelope) => replacementCause(item, declaredEncodingOf(envelope)),
  }
}

function portFailure(error: unknown): DecodedEnvelope<never> {
  if (error instanceof XmlPortError) {
    return {
      ok: false,
      code: classify(error.reason),
      message: `${error.reason}: ${error.message}`,
    }
  }
  // The port promises `XmlPortError` and nothing else. Anything else is the port's defect, and
  // returning it as data keeps the attempt reporting rather than rejecting.
  return {
    ok: false,
    code: 'ADAPTER_INVARIANT',
    message: `the XML port threw outside its contract: ${error instanceof Error ? error.message : String(error)}`,
  }
}

/**
 * Parse already-decoded text: re-encoded as UTF-8 and declared `utf-8` to the port, which makes
 * the port's decode an identity whatever the document's own declaration says (no BOM injected).
 *
 * A TEXT READ (`decodedFromBytes` false) arrived as UTF-8, so its UTF-8 length IS the provider's
 * byte count and the port checks it as before. A text the bytes seam DECODED is checked in UTF-16
 * code units instead: a decoded text never has more units than its source had bytes (one byte
 * decodes to at most one unit, in every encoding XML permits), so `text.length > maxBytes` refuses
 * only what the provider's bytes could not have been. The UTF-8 re-encoding is then ours and may be
 * longer (a cp1251 letter is two UTF-8 bytes), so it is not charged to the provider.
 */
export function parseXmlBody(
  bodyText: string,
  limits: XmlLimits,
  port: XmlPort,
  recordElements: readonly string[],
  decodedFromBytes = false,
): DecodedEnvelope<XmlDocument> {
  if (decodedFromBytes && bodyText.length > limits.maxBytes) {
    return {
      ok: false,
      code: 'PAYLOAD_TOO_LARGE',
      message: `TOO_MANY_BYTES: XML body is ${bodyText.length} characters, over the ${limits.maxBytes} byte cap`,
    }
  }
  const bytes = UTF8_ENCODER.encode(bodyText)
  try {
    const document = port.parseDocument(
      bytes,
      decodedFromBytes
        ? { ...limits, maxBytes: Math.max(limits.maxBytes, bytes.byteLength) }
        : limits,
      'utf-8',
    )
    return {
      ok: true,
      value: document,
      fingerprint: xmlEnvelopeFingerprint(document.root, recordElements),
    }
  } catch (error) {
    return portFailure(error)
  }
}

/**
 * `parseXmlBody` plus the PAGE-WIDE mojibake refusal, for a caller outside the page loop (the
 * sitemap reader), which has no entry to quarantine. The feed and XML bindings use `parseXmlBody`
 * and quarantine per entry instead (backlog 298).
 */
export function decodeXmlBody(
  bodyText: string,
  limits: XmlLimits,
  port: XmlPort,
  recordElements: readonly string[],
): DecodedEnvelope<XmlDocument> {
  const document = parseXmlBody(bodyText, limits, port, recordElements)
  if (!document.ok) return document
  const mojibake = mojibakeDrift(bodyText, document.value.declaredEncoding)
  return mojibake === null ? document : { ok: false, code: 'PARSE_DRIFT', message: mojibake }
}

/**
 * The byte-faithful fetch seam of one collection (backlog 295).
 *
 * `ctx.fetchText` is replaced by a `fetchBytes` call whose body is decoded by the port's decoder
 * (`decodeXml`, fatal, BOM-aware, `Content-Type` charset honoured). A body that does not decode is
 * NOT thrown — a throw out of `fetchText` would be reported as a network failure — but recorded and
 * answered as an empty body; `decode` reports the recorded failure as the port's own refusal. The
 * empty body is the fail-safe: replayed from a cache or read without the record, it is malformed
 * XML, still `PARSE_DRIFT`, never a page of nothing.
 */
export interface XmlBodySeam {
  readonly ctx: CollectionContext
  decode(bodyText: string): DecodedEnvelope<XmlDocument>
}

export function xmlBodySeam(
  ctx: CollectionContext,
  limits: XmlLimits,
  port: XmlPort,
  recordElements: readonly string[],
): XmlBodySeam {
  const fetchBytes = ctx.fetchBytes?.bind(ctx)
  let undecodable: XmlPortError | null = null
  const decode = (bodyText: string): DecodedEnvelope<XmlDocument> => {
    const failure = undecodable
    undecodable = null
    if (failure !== null && bodyText === '') return portFailure(failure)
    return parseXmlBody(bodyText, limits, port, recordElements, fetchBytes !== undefined)
  }
  if (fetchBytes === undefined) return { ctx, decode }
  const fetchText = async (request: FetchRequest): Promise<FetchedText> => {
    undecodable = null
    const { bytes, contentType, ...answer } = await fetchBytes(request)
    if (answer.status !== 200) return { ...answer, bodyText: '' }
    try {
      return { ...answer, bodyText: decodeXml(bytes, charsetOf(contentType)).text }
    } catch (error) {
      if (!(error instanceof XmlPortError)) throw error
      undecodable = error
      return { ...answer, bodyText: '' }
    }
  }
  // A prototype-linked copy, not a spread: a context's getters and prototype methods survive.
  return { ctx: Object.assign(Object.create(ctx) as CollectionContext, { fetchText }), decode }
}

/**
 * The headers an XML or feed adapter may send. AN ALLOWLIST, and that is the whole point.
 *
 * Each member is here because an adapter has a reason to set it: content negotiation (`accept`,
 * `accept-language`), a credentialed ATS (`authorization`), and the contact address our collector
 * identity promises (`from`). `user-agent` is deliberately ABSENT — the binding writes it itself.
 *
 * ADDING A MEMBER IS THE POINT OF FRICTION. An adapter that needs another header edits this set,
 * in review, with a reason — which is exactly what a denylist could not ask for.
 */
const ALLOWED_REQUEST_HEADERS: ReadonlySet<string> = new Set([
  'accept',
  'accept-language',
  'authorization',
  'from',
])

/**
 * Headers the binding owns: our user agent, always, and nothing an adapter was not allowed to send.
 *
 * The bounded fetch sets the honest user agent only as a DEFAULT — a caller's `user-agent` header
 * overrides it — so a feed adapter that copied a browser string would impersonate a browser on the
 * wire. Feeds are where that temptation lives (boards that serve HTML to unknown agents), so the
 * binding takes the decision away from the adapter.
 *
 * IT USED TO BE A DENYLIST, dropping `sec-ch-ua*` / `sec-fetch-*` and keeping everything else
 * (SR-M-2 = CR-M-4). What that kept: `referer` and `origin` (a browser's provenance claim),
 * `cookie` (a session we have no business sending to a job board), `x-forwarded-for` (a claim
 * about a client that does not exist) and `x-device-user-agent` (the browser string the UA
 * replacement was for, under a second name). A denylist is a list of the impersonations someone
 * thought of; the next header a board sniffs is one nobody enumerated. Inverted, an adapter can
 * only send what was argued for.
 *
 * THE ROOT FIX IS NOT HERE, AND IT IS NOT OURS. `boundedFetchText` still lets a caller's
 * `user-agent` override its default, because DOU relies on exactly that (`dou.provider.ts` passes
 * its own copy of the string). The honest shape is the fetch taking the user agent as an EXPLICIT
 * option with DOU opting in — TASK 2.5, where the fetch is wired to the collector — and both
 * review axes agree. It is latent until then: no production fetch and no JSON adapter exists yet,
 * and every XML/feed request goes through this function. So this binding closes its own surface
 * and does not reach into `bounded-fetch` or DOU, whose golden fixtures gate any change to them
 * (constraint C-20).
 *
 * The JSON binding does NOT call this, and that is unchanged by this round: it has no adapters at
 * all yet, and giving JSON APIs a feed's header policy would be a guess about 25 unwritten
 * adapters rather than a decision. The same Task 2.5 wiring is where it gets one.
 */
export function honestRequest(request: FetchRequest): FetchRequest {
  const headers: Record<string, string> = {}
  // TWO SPELLINGS OF ONE HEADER: THE LAST ONE WINS, DELIBERATELY (LOW, round 2).
  //
  // `{ Accept: 'a', accept: 'b' }` folds to one slot, and the loop above takes them in insertion
  // order, so `b` is sent. That was true before and is now a decision rather than a side effect.
  //
  // WHY LAST AND NOT A REFUSAL: HTTP has no notion of a header's letter case, so the two keys were
  // never two headers — they are one header an adapter wrote twice, which is an adapter bug with
  // no safe reading. Refusing the request would turn a cosmetic adapter mistake into a dead
  // source, and refusing is also what this binding does NOT do with headers anywhere else: an
  // unknown header is dropped, not fatal. Concatenating them (the comma-joined form HTTP allows
  // for list headers) would invent a value neither spelling asked for, and would be wrong outright
  // for a non-list header like `authorization`.
  //
  // Last-wins is also the only choice an adapter can PREDICT: it matches `Object.assign` and the
  // object spread this file is full of, and the `Headers` of every fetch implementation. The
  // alternative that reads more cautious — first-wins — would silently prefer whichever key the
  // adapter happened to type first, which is not a property an author controls.
  for (const [name, value] of Object.entries(request.headers ?? {})) {
    const key = name.toLowerCase()
    if (!ALLOWED_REQUEST_HEADERS.has(key)) continue
    headers[key] = value
  }
  // Written AFTER the copy, so it replaces an adapter's `user-agent` in any letter case: the keys
  // were lowercased above, so there is exactly one slot for it. `user-agent` is not in the
  // allowlist, so the copy cannot have left one behind.
  headers['user-agent'] = DEFAULT_USER_AGENT
  return { ...request, headers }
}

export const resolveXmlSourceLimits = (limits?: Partial<XmlSourceLimits>): XmlSourceLimits => ({
  ...DEFAULT_XML_SOURCE_LIMITS,
  ...limits,
})

/**
 * The XML binding as a `PagedSourceSpec`. Exported for `rss.provider.ts`, which composes Seam 2 on
 * top of the same decode, so the two XML bindings cannot disagree about bounds, encoding or the
 * user agent.
 */
export function xmlPagedSpec<TConfig extends SourceConfigFields, TItem>(
  spec: XmlSourceSpec<TConfig, TItem>,
  port: XmlPort,
  decode: (bodyText: string) => DecodedEnvelope<XmlDocument> = (bodyText) =>
    parseXmlBody(bodyText, resolveXmlSourceLimits(spec.limits), port, spec.recordElements),
): PagedSourceSpec<TConfig, XmlDocument, TItem> {
  const limits = resolveXmlSourceLimits(spec.limits)
  return {
    ...spec,
    limits,
    // The transport refuses at the same byte cap the parser holds, so a raised `maxBytes` is not
    // refused at the 2 MiB transport default before it reaches the parser. `feedPagedSpec` sets its own.
    requestMaxBytes: limits.maxBytes,
    decodeEnvelope: decode,
    entryQuarantine: xmlEntryQuarantine((document: XmlDocument) => document.declaredEncoding),
    pageRequest: (config, at): PageRequest => {
      const built = spec.pageRequest(config, at)
      return { ...built, request: honestRequest(built.request) }
    },
  }
}

export function collectXmlPages<TConfig extends SourceConfigFields, TItem>(
  spec: XmlSourceSpec<TConfig, TItem>,
  config: TConfig,
  ctx: CollectionContext,
  port: XmlPort = xmlPort,
): Promise<CollectionBatch> {
  const seam = xmlBodySeam(ctx, resolveXmlSourceLimits(spec.limits), port, spec.recordElements)
  return collectPages(xmlPagedSpec(spec, port, seam.decode), config, seam.ctx)
}

export function defineXmlProvider<TConfig extends SourceConfigFields, TItem>(
  spec: XmlSourceSpec<TConfig, TItem>,
  port: XmlPort = xmlPort,
): ReportingJobSourceProvider<Validated<TConfig>> {
  return definePagedProvider(spec, (config, ctx) => collectXmlPages(spec, config, ctx, port))
}
