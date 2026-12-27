import type { JobSourceType } from '@crm/shared'
import type { FetchRequest } from '../providers/reporting-provider'
import { jitteredGapMs } from '../scheduling/jitter'
import { assertEgressAllowed } from './egress-lookup'
import {
  SourceBlockedError,
  SourceHttpStatusError,
  SourcePayloadTooLargeError,
  SourceRateLimitedError,
  refusalKind,
} from './source-errors'

export const DEFAULT_USER_AGENT =
  'CheekyCheeseIT-CRM/1.0 (job sourcing; +https://cheekycheese.tech)'

/** What a request gets when it declares no cap of its own. Not raised: it protects every source. */
export const DEFAULT_MAX_BYTES = 2 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_MIN_GAP_MS = 1000
/** Hard ceilings: a provider cannot opt out of the safety limits. */
/**
 * The most any one request may declare by default (10 MiB). Exported so a cap can be refused at
 * config time, before a request is built, rather than only at fetch time. A source whose body is
 * larger than this (one real Ashby board measured 13.9 MB) stays refused: that is a decision about
 * the source, not a number to raise here.
 */
export const MAX_RESPONSE_BYTES_CEILING = 10 * 1024 * 1024

/**
 * Higher ceiling for allow-listed sources only (24 MiB, owner decision 2026-11-20: "Limit 24 MiB + alert").
 *
 * Arbeitnow page 1 grew to 9 569 670 bytes decoded on 2026-11-19, leaving ~8.7% headroom under the shared
 * 10 MiB ceiling. The page size cannot be chosen, so the owner approved a 24 MiB cap for Arbeitnow with an
 * early warning before the cap fails the run: a per-page log line at >= 80% (`NEAR_CAP_WARNING_RATIO`) and
 * an ADMIN alert at >= 75% of the cap (18 874 368 bytes, health `isNearCap`).
 * Every OTHER source keeps the 10 MiB ceiling (`MAX_RESPONSE_BYTES_CEILING`).
 */
export const ALLOWLISTED_MAX_RESPONSE_BYTES_CEILING = 25_165_824

/**
 * The ONE allowlist for ALLOWLISTED_MAX_RESPONSE_BYTES_CEILING: each source type that may declare it,
 * and the host it fetches. `assertByteCap` reads the type at config time; the transport reads the host.
 */
export const ALLOWLISTED_BYTE_CAP_SOURCES: Readonly<Partial<Record<JobSourceType, string>>> =
  Object.freeze({ ARBEITNOW_API: 'www.arbeitnow.com' })

/** Hosts allow-listed to declare caps up to ALLOWLISTED_MAX_RESPONSE_BYTES_CEILING. */
export const ALLOWLISTED_RESPONSE_BYTES_HOSTS: readonly string[] = Object.freeze(
  Object.values(ALLOWLISTED_BYTE_CAP_SOURCES),
)

/**
 * Near-cap log line: a decoded page at or above this fraction of its declared cap (80%, owner decision
 * 2026-11-20) is logged per page. The health alert is separate and fires at 75%
 * (`HEALTH_THRESHOLDS.nearCapRatio`, sources payload headroom 2026-12-12).
 */
export const NEAR_CAP_WARNING_RATIO = 0.8

/**
 * The ceiling for a request, decided by the host it is SENT to (never by what `allowedHosts`
 * merely contains). Every redirect hop is still pinned to `allowedHosts` by `assertAllowed`.
 */
function maxBytesCeilingFor(url: string): number {
  // Stryker disable next-line StringLiteral: any non-host fallback is equivalent; no allowlisted host is a bare string like ''
  const host = URL.canParse(url) ? new URL(url).host : ''
  return ALLOWLISTED_RESPONSE_BYTES_HOSTS.includes(host)
    ? ALLOWLISTED_MAX_RESPONSE_BYTES_CEILING
    : MAX_RESPONSE_BYTES_CEILING
}
const TIMEOUT_MS_CEILING = 60_000
const MAX_REDIRECTS = 3
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export interface BoundedFetchOptions {
  /**
   * Required. Validated on entry (public DNS names only), checked before every
   * hop — including each redirect target — and against the final `response.url`.
   */
  allowedHosts: readonly string[]
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: string
  /** Default 2 MiB (`DEFAULT_MAX_BYTES`), ceiling 10 MiB (`MAX_RESPONSE_BYTES_CEILING`). */
  maxBytes?: number
  /** Default 15 000 ms, ceiling 60 000 ms; bounds the body stream too. */
  timeoutMs?: number
  /** Per-host spacing between requests, default 1000 ms. */
  minGapMs?: number
  /** Random seam for per-host gap jitter, default Math.random. */
  random?: () => number
  /**
   * U2: told, for the final (non-redirect) response, whether it carried a validator (`ETag` or
   * `Last-Modified`), whatever its status. Reads headers of a request that happens anyway. U6b: the
   * second argument carries the verbatim header values, for the run checkpoint. The third is the
   * response's status: the body alone does not tell a 200 from a 202.
   */
  onValidators?: (
    seen: boolean,
    validators: { etag: string | null; lastModified: string | null },
    status: number,
  ) => void
  /**
   * U11 (SR-M-4): called once BEFORE each redirect hop's request (not the initial one — the caller
   * counts that). Each manual redirect is a real request to the host, so the caller counts it against
   * the run's request ceiling and the per-host budget. If it throws, the hop is NOT sent (fail-closed):
   * the throw propagates out of `boundedFetchText` before the next `fetch`.
   */
  onHop?: () => void
  /** `false`: a redirect is answered as `SourceHttpStatusError(<3xx>)` instead of being followed. */
  followRedirects?: false
  /**
   * Backlog 341 f: refuses a hop whose host resolves to a private / loopback / link-local address
   * (rejects with code `EGRESS_FORBIDDEN_ADDRESS`, no request sent). Test seam; default
   * `assertEgressAllowed` (real DNS).
   */
  egressCheck?: (hostname: string, signal: AbortSignal) => Promise<void>
}

/**
 * The transport options a port-level `FetchRequest` carries. The one place a request's own byte cap
 * becomes `BoundedFetchOptions.maxBytes`: present, it is passed through (and validated against the
 * ceiling by `boundedFetchText`); absent, NOTHING is passed and the 2 MiB default applies.
 */
export function transportOptionsFor(
  request: FetchRequest,
): Pick<
  BoundedFetchOptions,
  'method' | 'headers' | 'body' | 'maxBytes' | 'timeoutMs' | 'followRedirects'
> {
  return {
    ...(request.method !== undefined && { method: request.method }),
    ...(request.headers !== undefined && { headers: { ...request.headers } }),
    ...(request.body !== undefined && { body: request.body }),
    ...(request.maxBytes !== undefined && { maxBytes: request.maxBytes }),
    ...(request.timeoutMs !== undefined && { timeoutMs: request.timeoutMs }),
    ...(request.followRedirects === false && { followRedirects: false as const }),
  }
}

const lastRequestAt = new Map<string, number>()

/**
 * Reserve the next slot for `host` BEFORE awaiting, so parallel callers to one
 * host get distinct, evenly spaced slots instead of all seeing the same
 * "last request" and firing together. Jittered per-host gap: minGapMs * (1 + U[0, 0.5]).
 * A jittered wait respects signal if supplied.
 */
export async function throttle(
  host: string,
  minGapMs: number,
  random: () => number = Math.random,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted()
  const gapMs = jitteredGapMs(minGapMs, random)
  const last = lastRequestAt.get(host) ?? 0
  const wait = last + gapMs - Date.now()
  lastRequestAt.set(host, Math.max(Date.now(), last + gapMs))
  if (wait <= 0) return
  await new Promise<void>((resolve, reject) => {
    if (signal === undefined) {
      setTimeout(resolve, wait)
      return
    }
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, wait)
    signal.addEventListener('abort', onAbort)
  })
}

export function __resetThrottleForTests(): void {
  lastRequestAt.clear()
}

/** Join streamed chunks into one buffer (no intermediate copies per chunk). */
function concatChunks(chunks: Uint8Array[], totalBytes: number): Uint8Array {
  const out = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

// Lower-case DNS name with at least one dot; no scheme/port/path/wildcard.
const DNS_HOST = /^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/
const INTERNAL_SUFFIXES = ['.local', '.internal', '.localhost']

function assertValidAllowedHosts(allowedHosts: readonly string[]): void {
  if (allowedHosts.length === 0) throw new Error('invalid allowedHosts: empty list')
  for (const entry of allowedHosts) {
    const lastLabel = entry.slice(entry.lastIndexOf('.') + 1)
    const ok =
      DNS_HOST.test(entry) &&
      // IPv4 literal (all-numeric TLD) is not a name.
      /[a-z]/.test(lastLabel) &&
      // A bare `localhost` needs no clause of its own: DNS_HOST requires a dot.
      !INTERNAL_SUFFIXES.some((suffix) => entry.endsWith(suffix))
    if (!ok) throw new Error(`invalid allowedHosts entry: ${JSON.stringify(entry)}`)
  }
}

function assertWithinCeiling(name: string, value: number, ceiling: number): void {
  if (!Number.isFinite(value) || value <= 0 || value > ceiling) {
    throw new Error(`invalid ${name}: ${value} (must be 1..${ceiling})`)
  }
}

/**
 * HTTPS-only, exact host match, no userinfo, no port. The authority as written
 * must equal the parsed host byte-for-byte, so case tricks, a trailing dot,
 * `user@` prefixes and `:port` suffixes are all refused rather than normalised.
 */
function assertAllowed(rawUrl: string, allowedHosts: readonly string[]): string {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error('host not allowed')
  }
  // The three explicit refusals below are deliberate defence in depth: each is fully subsumed by the
  // authority comparison after them (a non-https scheme, `user@` or `:port` makes the written
  // authority differ from `parsed.host`), so no input can tell them apart from their mutants.
  // Stryker disable next-line all: equivalent mutants — scheme refusal is subsumed by the authority comparison below (its regex only matches `https://`)
  if (parsed.protocol !== 'https:') throw new Error('host not allowed')
  // Stryker disable next-line all: equivalent mutants — userinfo refusal is subsumed by the authority comparison below (`user@` makes the written authority differ from parsed.host)
  if (parsed.username !== '' || parsed.password !== '') throw new Error('host not allowed')
  // Stryker disable next-line all: equivalent mutants — port refusal is subsumed by the authority comparison below (`:port` makes the written authority differ from parsed.host)
  if (parsed.port !== '') throw new Error('host not allowed')
  const authority = /^https:\/\/([^/?#\\]*)/i.exec(rawUrl)?.[1]
  if (authority !== parsed.host || !allowedHosts.includes(parsed.host)) {
    throw new Error('host not allowed')
  }
  return parsed.host
}

function lowercaseKeys(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) out[key.toLowerCase()] = value
  return out
}

/**
 * SSRF-hardened text fetch for job-source providers. The response is UNTRUSTED:
 * size-capped (streamed, aborted at the cap), time-capped, throttled per host,
 * and host-pinned on EVERY hop — redirects are followed by hand so a foreign
 * target is refused before any request is made to it, and credentials/body are
 * never forwarded to a different host. 401 / 403 / 451 / 429 map to typed deliberate-stop
 * errors carrying the raw `Retry-After`; any other non-2xx is a `SourceHttpStatusError`
 * (status only, body cancelled unread).
 */
export async function boundedFetchText(url: string, opts: BoundedFetchOptions): Promise<string> {
  // Non-fatal UTF-8, exactly as before the bytes variant existed: every text caller is unchanged.
  return new TextDecoder('utf-8').decode((await boundedFetchBytes(url, opts)).bytes)
}

/** The body as received, and the response's raw `Content-Type` (`null` when absent). */
export interface BoundedFetchedBytes {
  bytes: Uint8Array
  contentType: string | null
}

/**
 * `boundedFetchText` without the decode (backlog 295): the same limits, throttle, redirect handling
 * and host pinning, returning the body's BYTES and the `Content-Type` that declares their charset,
 * so a byte-faithful decoder (the XML port's) decides the encoding instead of a blanket UTF-8 read.
 */
export async function boundedFetchBytes(
  url: string,
  opts: BoundedFetchOptions,
): Promise<BoundedFetchedBytes> {
  assertValidAllowedHosts(opts.allowedHosts)
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  assertWithinCeiling('maxBytes', maxBytes, maxBytesCeilingFor(url))
  assertWithinCeiling('timeoutMs', timeoutMs, TIMEOUT_MS_CEILING)
  const minGapMs = opts.minGapMs ?? DEFAULT_MIN_GAP_MS

  let currentUrl = url
  let method: 'GET' | 'POST' = opts.method ?? 'GET'
  let body = opts.body
  let headers: Record<string, string> = {
    'user-agent': DEFAULT_USER_AGENT,
    ...lowercaseKeys(opts.headers ?? {}),
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    for (let hop = 0; ; hop++) {
      // SR-M-4: a redirect hop is a real request. The caller counts it (and may refuse it before it
      // is sent) — the initial hop is the caller's own, already counted.
      if (hop > 0) opts.onHop?.()
      const host = assertAllowed(currentUrl, opts.allowedHosts)
      await throttle(host, minGapMs, opts.random, controller.signal)
      // shortcut: pre-connect check, a DNS answer that changes between this lookup and fetch's own connect (rebinding) is not caught; upgrade to an undici dispatcher with connect.lookup once undici is a declared dependency (owner question, backlog 341f).
      await (opts.egressCheck ?? assertEgressAllowed)(host, controller.signal)

      const response = await fetch(currentUrl, {
        method,
        ...(body !== undefined ? { body } : {}),
        signal: controller.signal,
        redirect: 'manual',
        headers,
      })

      if (REDIRECT_STATUSES.has(response.status)) {
        await response.body?.cancel()
        if (opts.followRedirects === false) throw new SourceHttpStatusError(host, response.status)
        if (hop >= MAX_REDIRECTS) throw new Error(`${host} too many redirects`)
        const location = response.headers.get('location')
        if (!location) throw new Error(`${host} redirect without location`)
        let next: URL
        try {
          next = new URL(location, currentUrl)
        } catch {
          throw new Error('host not allowed')
        }
        // Refused here, BEFORE any request is made to the target.
        const nextHost = assertAllowed(next.href, opts.allowedHosts)
        const hostChanged = nextHost !== host
        if (
          hostChanged ||
          response.status === 303 ||
          ((response.status === 301 || response.status === 302) && method === 'POST')
        ) {
          method = 'GET'
          body = undefined
        }
        if (hostChanged) headers = { 'user-agent': DEFAULT_USER_AGENT }
        currentUrl = next.href
        continue
      }

      // Defence in depth: the final URL must still be on the allow-list. (A real
      // fetch always sets `url`; fall back to the already-validated request URL
      // for synthetic responses.)
      try {
        assertAllowed(response.url || currentUrl, opts.allowedHosts)
      } catch (err) {
        await response.body?.cancel()
        throw err
      }

      const etag = response.headers.get('etag')
      const lastModified = response.headers.get('last-modified')
      opts.onValidators?.(
        etag !== null || lastModified !== null,
        { etag, lastModified },
        response.status,
      )

      const refusal = refusalKind(response)
      if (refusal !== null) {
        await response.body?.cancel()
        throw new SourceBlockedError(
          host,
          response.status,
          response.headers.get('retry-after'),
          refusal,
        )
      }
      if (response.status === 429) {
        await response.body?.cancel()
        throw new SourceRateLimitedError(host, response.headers.get('retry-after'))
      }
      if (!response.ok) {
        await response.body?.cancel()
        throw new SourceHttpStatusError(host, response.status)
      }

      // Cheap pre-check when the server is honest about the size; the streaming
      // check below is what enforces it when it is not.
      const declared = Number(response.headers.get('content-length'))
      if (Number.isFinite(declared) && declared > maxBytes) {
        await response.body?.cancel()
        throw new SourcePayloadTooLargeError(
          host,
          maxBytes,
          `content-length ${declared} > ${maxBytes}`,
        )
      }

      const contentType = response.headers.get('content-type')
      if (!response.body) return { bytes: new Uint8Array(0), contentType }

      const reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let received = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (!value) continue
          received += value.byteLength
          if (received > maxBytes) {
            // Stop pulling bytes immediately — do not finish the download.
            await reader.cancel()
            throw new SourcePayloadTooLargeError(host, maxBytes, `exceeded ${maxBytes} bytes`)
          }
          chunks.push(value)
        }
      } finally {
        reader.releaseLock()
      }
      return { bytes: concatChunks(chunks, received), contentType }
    }
  } finally {
    clearTimeout(timer)
  }
}
