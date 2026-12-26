/** What a paged source declares to the shared page loop. */

import type { JobMeterUnit, JobSourceType } from '@crm/shared'
import { type ZodType } from 'zod'
import { type RawObservationFields } from '../normalize/observation'
import { type ApiJsonLimits } from './api-json.limits'
import {
  type CollectionErrorCode,
  type CollectionWindow,
  type FetchRequest,
  type SourceConfigFields,
  type SourceCoverageScope,
} from './reporting-provider'

// ---------------------------------------------------------------------------
// The spec — the seam
// ---------------------------------------------------------------------------

/**
 * Where the loop is, and what window it is covering. `page` is 1-based and about to be fetched.
 *
 * `window` is the field this type exists for. It WAS `{ page, cursor }`, and `widenScope`'s result
 * went into a local that reached `batch.scope.window` and never `spec.pageRequest` — so a restart
 * REPORTED a widened window and then asked the provider for the unwidened one. Measured: a
 * checkpoint under a stale config widened the reported window to `2026-09-30` while the request on
 * the wire still carried `from=2026-10-01` (SPEC-H-1). The three tests that covered the overlap
 * asserted `batch.scope.window`, which is the half that was already right, so all three passed.
 *
 * AN ADAPTER MUST BUILD ITS REQUEST FROM `at.window`, NEVER FROM `config.window`:
 * `config.window` is what was CONFIGURED, `at.window` is what this attempt is actually covering.
 */
export interface PageTarget {
  page: number
  cursor: string | null
  window: CollectionWindow | null
}

export interface PageRequest {
  request: FetchRequest
  /**
   * The URL to REPORT for this page, when `request.url` carries a credential (a key in the path).
   * Reports use it INSTEAD of `request.url`, unconditionally: redaction by registered value is
   * only as good as whoever registered, and a path segment has no structural form for the
   * redactor to find. Absent, `request.url` is reported (after the usual redaction).
   */
  reportUrl?: string
  /**
   * The cache SLOT for this page — a readable label, NOT the whole key. Omit to skip caching for
   * this page. The loop keys the entry on this slot plus a digest of the request itself (see
   * `responseCacheKey`), so a slot an adapter reuses across two different requests cannot make
   * one request's 304 replay the other's body.
   */
  cacheKey?: string
}

/** The two bounds the LOOP enforces, whatever the body format. Each binding resolves its own. */
export type PageLimits = Pick<ApiJsonLimits, 'maxPages' | 'maxItemsPerPage'>

/**
 * One body, turned into an envelope — or refused, with the code the refusal reports under.
 *
 * The code is the binding's to choose because only the binding knows the difference between "this
 * is not the format we asked for" (`PARSE_DRIFT`) and "this is the format, past a bound we set"
 * (`PAYLOAD_TOO_LARGE`), and the two are actioned differently.
 */
export type DecodedEnvelope<TEnvelope> =
  | {
      ok: true
      value: TEnvelope
      /** U2: the response's envelope fingerprint (`envelope-fingerprint.ts`), when the binding computed one. */
      fingerprint?: string | undefined
    }
  | { ok: false; code: CollectionErrorCode; message: string }

/**
 * ONE adapter, as data — FORMAT-NEUTRAL. The loop's view of a source.
 *
 * WHY THIS EXISTS (Task 2.4): the RSS/Atom base and the Personio XML helper collect through THIS
 * loop rather than one of their own. Body format was the only thing about the loop that was JSON —
 * one call to `parseBoundedJson` and one envelope `safeParse` — and everything else (checkpoint
 * validation, reserve -> reconcile, the conditional cache, outcome and coverage derivation,
 * failure classification) is exactly what a second loop would have had to re-derive, with every
 * failure mode 2.3's review rounds closed open again. So the format became one slot,
 * `decodeEnvelope`, and the loop is shared. The JSON binding is `collectJsonPages`; the XML
 * bindings are `xml-source.provider.ts` and `rss.provider.ts`.
 *
 * The three override seams the plan asks for are function fields: FETCH is `pageRequest` (the
 * adapter says what to ask for; the loop, never the adapter, does the asking, so bounds and
 * metering cannot be skipped), MAP is `mapItem`, SCHEMA is `decodeEnvelope` + `itemSchema`.
 */
export interface PagedSourceSpec<TConfig extends SourceConfigFields, TEnvelope, TItem> {
  readonly type: JobSourceType
  /** Bumped when the mapping changes. The loop stamps it on every observation and checkpoint, so
   * an adapter cannot disagree with itself about which version produced a row. */
  readonly adapterVersion: string
  /**
   * The body -> the page envelope. The envelope MUST treat the items as OPAQUE: the envelope is
   * the subrequest's contract and a failure here is drift that fails the subrequest, while a bad
   * ITEM must be isolated (AC3). An envelope check that validated items inline would turn one
   * malformed posting into a failed page — precisely the behaviour the AC forbids.
   *
   * Returns a refusal rather than throwing. It is called on a 200 body and on a body replayed from
   * the cache after a 304 alike, so a cached inventory is held to the same contract as a fresh one.
   */
  decodeEnvelope(bodyText: string): DecodedEnvelope<TEnvelope>
  readonly itemSchema: ZodType<TItem>
  pageRequest(config: TConfig, at: PageTarget): PageRequest
  extractItems(envelope: TEnvelope, config: TConfig): readonly unknown[]
  /**
   * Optional: `true` drops an item before it is validated (a NON_IT title, a deactivated listing).
   * It runs AFTER the page item cap, which counts the raw items, so a page over the cap is refused
   * whatever it contains. A skipped item is neither refused nor counted. It runs inside the page
   * loop, so its cost counts against the loop's turn budget (`OBSERVE_TURN_BUDGET_MS`).
   */
  skipItem?(item: unknown, config: TConfig): boolean
  /**
   * The cursor for the NEXT page, or `null` when the provider's inventory is exhausted.
   *
   * WHATEVER YOU RETURN HERE IS UNTRUSTED INPUT, and it comes back to you as `at.cursor`. It is
   * the only value in the loop chosen entirely by the upstream provider: the loop bounds its
   * LENGTH (`MAX_CURSOR_CHARS`, parsed before it is stored) and nothing else, because nothing
   * else about it is knowable from here.
   *
   * SO AN ADAPTER MUST NOT USE A CURSOR AS THE REQUEST TARGET. A "next URL" style cursor fed
   * straight into `pageRequest`'s `request.url` hands the provider control of where we send the
   * next request, credentials and all — a redirect to an attacker-chosen host, with our headers.
   * Use the cursor as a PARAMETER of a URL the adapter builds (`?after=<cursor>`), or, if the
   * provider really only gives absolute next-links, parse it and check its origin against the one
   * the config configured before using it.
   */
  nextCursor(envelope: TEnvelope, at: PageTarget): string | null
  /**
   * Map one VALIDATED item to untrusted observation fields. May throw: the item is isolated with a
   * bounded sample and the batch goes on (AC3).
   *
   * `provider` and `adapterVersion` are deliberately NOT returnable — the loop supplies both from
   * the spec, so 25 adapters cannot each get them subtly wrong.
   */
  mapItem(item: TItem, config: TConfig): Omit<RawObservationFields, 'provider' | 'adapterVersion'>
  /**
   * The id the PROVIDER issued for this item, whatever the adapter chose to key identity on.
   *
   * It exists so the AC5 invariant is REACHABLE. `normalizeNativeId` in the identity seam is
   * NFC + trim, so two distinct ids fed into a NATIVE_ID key can never collide — the collapse that
   * actually happens is an adapter that keys on the canonical URL (URL_FALLBACK) while the
   * provider was issuing distinct ids all along, and `raw.nativeId` is `null` in exactly that
   * case. Without this field the check would be unreachable code: its passing would be
   * indistinguishable from its absence.
   *
   * IT IS REQUIRED, AND IT USED TO BE OPTIONAL WITH A DEFAULT OF `raw.nativeId`. That default was
   * silently empty in precisely the case the check exists for: an adapter keyed on the URL has
   * `raw.nativeId === null`, so the AC5 guard saw `null` for every item, compared nothing, and
   * reported success. Measured, two items with provider ids `1` and `2` sharing one canonical URL
   * produced `SUCCEEDED` with two observations collapsed onto one identity key — and the adapter
   * author got no signal, at compile time or at run time, that the check they most needed was
   * switched off (SPEC-M-1). All 25 of phase 3's adapters write this field, which is the cost of
   * the field being impossible to forget rather than merely documented.
   *
   * WHAT AN ADAPTER PROMISES by implementing this, and what the loop can catch if it breaks the
   * promise (SR-M-4). The promise: the value returned is the provider's own id for the item, and it
   * varies exactly when the provider's postings differ. The loop checks it ONLY when identity fell
   * back to the canonical URL (`identity.nativeId === null`), and compares this value across items
   * that landed on one identity key. So it catches an adapter whose URL is coarser than the
   * provider's ids. It does NOT catch the other direction: a `mapItem` that sets `raw.nativeId` to
   * an id coarser than what this method reports (a constant, a shared slug) makes identity key on
   * that id, `identity.nativeId` is non-null, the check is skipped, and two distinct postings
   * collapse onto one key stored as `SUCCEEDED`, silently. "The adapter said so" holds for the
   * adapter's choice of FIELD, not for the feed's VALUES in it; this method does not make `mapItem`'s
   * identity id honest. Latent today: the RSS binding reads `entry.guid` on both sides and its
   * `mapEntry` is `Omit<…, 'nativeId'>`, so it cannot diverge, and every JSON adapter reads one field
   * (or one shared helper) on both sides (checked 2026-12-15). An adapter author must keep
   * `mapItem`'s native id and this return value the same field.
   *
   * DECIDED (backlog 299): detecting that second direction is the ADAPTER's responsibility, not the
   * loop's. The loop would have to second-guess the very id the adapter declared as identity, and it
   * has no value to compare that id against except this method's, which the same adapter wrote. So
   * the first adapter that derives its identity id and its link or reported id from different fields
   * must carry its own spec asserting that distinct postings get distinct identity ids (the `it.todo`
   * beside the collapse-gate spec in `api-json.provider.spec.ts` marks the place).
   *
   * There are exactly two honest implementations:
   *  - `(item) => item.id` (or wherever the provider's id lives), including for a URL-keyed
   *    adapter — ESPECIALLY for one, since that is the configuration AC5 guards;
   *  - `() => null`, for a provider that genuinely issues no per-posting id. This SWITCHES THE
   *    AC5 CHECK OFF for the source, so it is a claim about the provider, written down and
   *    reviewable — which is the whole difference from the omission it replaces.
   */
  nativeIdOf(item: TItem, config: TConfig): string | null
  /**
   * What this attempt covers. `now` is the attempt's clock, for a scope whose window is relative
   * to it — a feed that only ever shows the last N days covers `[now - N days, now]`, and saying
   * so is what keeps it from claiming FULL_INVENTORY (Task 2.4).
   */
  scopeOf(config: TConfig, now: Date): SourceCoverageScope
  /** Required here and resolved by each binding: a loop-level default would be one no binding used. */
  readonly limits: PageLimits
  /**
   * The response cap every request of this source declares to the transport (`FetchRequest.maxBytes`).
   * Absent, nothing is declared and the transport's 2 MiB default applies. A separate field from
   * `limits`, whose byte bound belongs to the decoding binding, not to the loop.
   */
  readonly requestMaxBytes?: number
  /**
   * Per-entry quarantine (backlog 298, feed/XML bindings only). Absent, every page behaves as before:
   * an identity collision refuses the page. Present, an entry `causeOf` names, and every entry of an
   * identity collision, is QUARANTINED alone; the page is refused only when its quarantined share
   * goes over `maxRatio`.
   */
  readonly entryQuarantine?: EntryQuarantine<TEnvelope, TItem>
  /**
   * What one page costs. Reserved BEFORE any I/O, per the store's reservation ordering.
   *
   * `amountPerRequest` is the WORST CASE. A source whose real cost differs from it (credits per
   * returned record) also supplies `incurredAmount`: given the body of a successful page, the cost
   * the provider actually charged, or `null` when it cannot tell. The loop settles with that amount
   * when it lies in `0..amountPerRequest` (a free request, 0, settles as 1: the store cannot record
   * a USED reservation with no cost); absent, `null`, non-integer or past the reservation, the
   * full reservation is charged: that cannot overspend the RESERVATION, but whether the reservation
   * covers what the provider really charged is the provider's billing, which this loop cannot
   * know (a real charge above the reservation would still be under-counted). A reported cost BELOW the
   * reservation frees the difference for re-reservation, which overspends if the reading is wrong:
   * supply this hook only for a billing basis that has been observed. It must not throw: a throw is
   * an adapter defect (`ADAPTER_INVARIANT`, which no retry acts on), with the response already
   * counted as having arrived (the reservation settles USED, whole).
   */
  readonly meter?: {
    unit: JobMeterUnit
    amountPerRequest: number
    incurredAmount?(bodyText: string): number | null
  }
  readonly overlapMs?: number
  /** `true`: no cursor is stored, so every run starts at page 1. For a capped newest-first list. */
  readonly restartsEveryRun?: boolean
  /**
   * Optional admission of one page request, awaited BEFORE its reservation: a refusal ends the
   * attempt with that code and nothing reserved, marked sent or fetched. Must not throw.
   */
  beforeSend?(request: FetchRequest): Promise<{ code: CollectionErrorCode; message: string } | null>
}

/** A JSON adapter: the format-neutral spec, with its body contract spelled as a Zod envelope. */
export interface ApiJsonSourceSpec<
  TConfig extends SourceConfigFields,
  TEnvelope,
  TItem,
> extends Omit<
  PagedSourceSpec<TConfig, TEnvelope, TItem>,
  'decodeEnvelope' | 'limits' | 'requestMaxBytes'
> {
  readonly configSchema: ZodType<TConfig>
  /**
   * The page envelope. MUST treat the item array as OPAQUE (`z.array(z.unknown())`), for the
   * reason given on `PagedSourceSpec.decodeEnvelope`.
   */
  readonly envelopeSchema: ZodType<TEnvelope>
  readonly limits?: Partial<ApiJsonLimits>
}

/**
 * Backlog 298: a binding-specific reason to quarantine ONE entry instead of the page. `causeOf` runs
 * on a validated item and returns a short cause code, or `null` to keep it. It must not throw.
 * (Licensed outside-file edit, leaf H1: the paged loop is shared, so the hook has to live here.)
 *
 * Bounds of the design, stated so they are not read as total: the ratio counts only these per-entry
 * causes, not `buildSourceObservation` quarantines; a page refused over the ratio is not logged as
 * `feed_entry_quarantined` (its failure is the report); and a collision across pages quarantines the
 * later entry only, since the earlier one's page has already landed.
 */
export interface EntryQuarantine<TEnvelope, TItem> {
  /** The page is refused when quarantined / raw entries is OVER this share (exactly it is kept). */
  readonly maxRatio: number
  causeOf(item: TItem, envelope: TEnvelope): string | null
}
