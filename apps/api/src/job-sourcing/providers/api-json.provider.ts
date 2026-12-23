import type { JobSourceType } from '@crm/shared'
import { z, type ZodType } from 'zod'
import { type ApiJsonLimits, DEFAULT_API_JSON_LIMITS } from './api-json.limits'
import { parseBoundedJson } from './bounded-json'
import { jsonEnvelopeFingerprint } from './envelope-fingerprint'
import {
  assertValidatedConfig,
  type CollectionBatch,
  type CollectionContext,
  markValidated,
  PG_INT_MAX,
  type ReportingJobSourceProvider,
  type SourceConfigFields,
  type Validated,
} from './reporting-provider'
import type { PageRequest, DecodedEnvelope, ApiJsonSourceSpec } from './api-json.types'
import { collectPages } from './api-json.collect-pages'

export { UNBUILT_REQUEST_URL } from './api-json.page-attempt'
export { DEFAULT_OVERLAP_MS, collectPages } from './api-json.collect-pages'

export { CACHE_SLOT_RE, CacheSlotError, assertCacheSlot } from './api-json.credential-cache-key'

export { AdapterIdentityCollisionError, OBSERVE_TURN_BUDGET_MS } from './api-json.observe'

export type {
  PageTarget,
  PageRequest,
  PageLimits,
  DecodedEnvelope,
  PagedSourceSpec,
  ApiJsonSourceSpec,
  EntryQuarantine,
} from './api-json.types'

/**
 * The `ApiJsonProvider` base (Task 2.3): ONE bounded page loop that all of phase 3's JSON adapters
 * share, and an adapter spec that is DATA.
 *
 * "DESIGN IT TWICE" — the rejected alternative was the obvious one: an
 * `abstract class ApiJsonProvider` with a final `collectReport` calling abstract `buildRequest` /
 * `parseEnvelope` / `mapItem`. Same depth, and rejected for two reasons.
 *
 *  - The AC1 invariant would be OVERRIDABLE. A subclass can override `collectReport`, and the one
 *    thing that must not be per-adapter is exactly the thing inheritance leaves open. Here outcome
 *    and coverage are derived inside `collectPages` from facts the spec cannot reach, and a
 *    spec has no slot in which to claim either.
 *  - The loop could only be tested through a fake subclass — testing from behind the interface. As
 *    a function over ports it is tested through the same seam the adapters use.
 *
 * So: `collectPages` is the deep module, `PagedSourceSpec` is the seam, and the ~25 adapters are
 * adapters in the role sense — each occupies the slot (through the JSON, XML or feed binding),
 * none of them owns the lifecycle.
 */

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

/** `jobSourceIdentitySchema.namespace` in the phase-1 store. Its number, not ours. */
export const NAMESPACE_MAX_CHARS = 200

/**
 * Re-exported, not re-declared: the checkpoint schema in `reporting-checkpoint.ts` bounds a stored
 * page by the same PostgreSQL `integer` ceiling, and two copies of a number that must agree are
 * one copy too many.
 */
export { PG_INT_MAX } from './reporting-provider'

/**
 * Every adapter's config extends this. The two bounds are taken from the phase-1 store rather than
 * chosen here: a namespace of 201 characters and a config version of 2^31 both parse happily as
 * "a string" and "a number" and are then refused by the column, at persist time, after the work.
 * `reporting-provider.store-conformance.spec.ts` asserts both sides of both.
 */
export const baseSourceConfigSchema = z.object({
  namespace: z.string().max(NAMESPACE_MAX_CHARS).default(''),
  configVersion: z.number().int().positive().max(PG_INT_MAX),
  /** Non-null makes this a SEARCH scope, which changes what coverage it may claim. */
  query: z.string().max(500).nullable().default(null),
  window: z.object({ from: z.coerce.date(), to: z.coerce.date() }).nullable().default(null),
})

/**
 * The JSON binding of the loop: the body is bounded JSON, and the envelope is a Zod schema.
 *
 * Its signature and behaviour are what Task 2.3 shipped; only the body step moved behind
 * `decodeEnvelope`, so every assertion in `api-json.provider.spec.ts` still runs against it.
 */
/**
 * The headers a JSON adapter may send, as an ALLOWLIST (inverted from a denylist for the reason the
 * feed binding's `honestRequest` gives: a denylist is the impersonations someone thought of). It is
 * what the five quota adapters were MEASURED to send (a search of every `headers` they build): the
 * content-negotiation header `accept`, `content-type` for the two POST bodies, and the credential headers of
 * the header-keyed schemes (`authorization`, RapidAPI's pair). A member nobody sends is not here:
 * `from` is by specification an e-mail address, the channel a User-Agent disclosure once went out
 * through, so it is added by the first adapter that needs it, with that argument. `accept-language`
 * was removed on the same ground (backlog 323): a search of every JSON adapter's `headers` found no
 * sender, and the exact-set test cannot tell a used member from an unused one. NOT here, and so
 * dropped: `user-agent` (the transport owns our outbound identity and sets the honest one by
 * default), `cookie`, `referer`, `origin`, `x-forwarded-for`. The loop's own conditional headers
 * are added AFTER this filter, so they are unaffected.
 *
 * One exception, by VALUE: `referer` passes only when it is exactly `OWN_REFERER`, the CRM's own
 * origin. Careerjet v4 requires a Referer naming the page the call comes from; our own origin is
 * the honest answer, while any other value (a search engine, a job board) is still an impersonation
 * and is dropped.
 */
export const OWN_REFERER = 'https://app.cheekycheese.tech/'
export const ALLOWED_JSON_REQUEST_HEADERS: ReadonlySet<string> = new Set([
  'accept',
  'authorization',
  'content-type',
  'x-rapidapi-key',
  'x-rapidapi-host',
])

function withAllowedHeaders(page: PageRequest): PageRequest {
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(page.request.headers ?? {})) {
    const key = name.toLowerCase()
    if (ALLOWED_JSON_REQUEST_HEADERS.has(key) || (key === 'referer' && value === OWN_REFERER)) {
      headers[key] = value
    }
  }
  const { headers: _dropped, ...rest } = page.request
  return {
    ...page,
    request: Object.keys(headers).length === 0 ? rest : { ...rest, headers },
  }
}

export async function collectJsonPages<TConfig extends SourceConfigFields, TEnvelope, TItem>(
  spec: ApiJsonSourceSpec<TConfig, TEnvelope, TItem>,
  config: TConfig,
  ctx: CollectionContext,
): Promise<CollectionBatch> {
  const limits: ApiJsonLimits = { ...DEFAULT_API_JSON_LIMITS, ...spec.limits }
  return collectPages(
    {
      ...spec,
      pageRequest: (c, at) => withAllowedHeaders(spec.pageRequest(c, at)),
      limits,
      requestMaxBytes: limits.maxBytes,
      decodeEnvelope: (bodyText) => decodeJsonEnvelope(bodyText, spec.envelopeSchema, limits),
    },
    config,
    ctx,
  )
}

function decodeJsonEnvelope<TEnvelope>(
  bodyText: string,
  envelopeSchema: ZodType<TEnvelope>,
  limits: ApiJsonLimits,
): DecodedEnvelope<TEnvelope> {
  const parsed = parseBoundedJson(bodyText, limits)
  if (!parsed.ok) {
    return {
      ok: false,
      code: parsed.reason === 'NOT_JSON' ? 'PARSE_DRIFT' : 'PAYLOAD_TOO_LARGE',
      message: `${parsed.reason}: ${parsed.detail}`,
    }
  }
  const envelope = envelopeSchema.safeParse(parsed.value)
  if (!envelope.success) {
    return {
      ok: false,
      code: 'PARSE_DRIFT',
      // Stryker disable next-line OptionalChaining: a Zod result with `success: false` always
      // carries at least one issue, so `issues[0]` is never undefined and the optional chain
      // cannot be made to fire. The FALLBACK is asserted to be unused (the test requires the
      // schema's own words), which is the half that can be observed.
      message: `envelope: ${envelope.error.issues[0]?.message ?? 'did not match'}`,
    }
  }
  return { ok: true, value: envelope.data, fingerprint: jsonEnvelopeFingerprint(parsed.value) }
}

// ---------------------------------------------------------------------------
// The provider
// ---------------------------------------------------------------------------

/**
 * Turn a spec into a `ReportingJobSourceProvider`.
 *
 * This wrapper would fail the deletion test as a pass-through — except for what it makes
 * IMPOSSIBLE: there is no slot in which an adapter supplies `collectReport`, so the bounded loop,
 * the reserve-before-I/O ordering and the derived outcome cannot be replaced by one of 25 adapter
 * authors. That is behaviour, not indirection.
 */
export function defineApiJsonProvider<TConfig extends SourceConfigFields, TEnvelope, TItem>(
  spec: ApiJsonSourceSpec<TConfig, TEnvelope, TItem>,
): ReportingJobSourceProvider<Validated<TConfig>> {
  return definePagedProvider(spec, (config, ctx) => collectJsonPages(spec, config, ctx))
}

/**
 * The provider shell every binding of the loop shares: `parseConfig` validates and brands, and
 * `collectReport` refuses a config `parseConfig` never saw before handing it to `collect`.
 *
 * Shared rather than written once per binding (JSON, XML, feed) because the refusal is the part
 * that must not drift between them: a binding that forgot `assertValidatedConfig` would accept a
 * hand-built config the schema never checked, and nothing about the other two would show it.
 */
export function definePagedProvider<TConfig extends SourceConfigFields>(
  spec: { readonly type: JobSourceType; readonly configSchema: ZodType<TConfig> },
  collect: (config: TConfig, ctx: CollectionContext) => Promise<CollectionBatch>,
): ReportingJobSourceProvider<Validated<TConfig>> {
  return {
    type: spec.type,
    parseConfig(raw: unknown) {
      return markValidated(spec.configSchema.parse(raw))
    },
    async collectReport(config, ctx) {
      // A config that `parseConfig` never saw has not been validated, whatever its shape.
      assertValidatedConfig(config)
      return collect(config, ctx)
    },
  }
}
