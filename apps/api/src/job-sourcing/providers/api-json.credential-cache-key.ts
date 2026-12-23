/**
 * The key a stored response is found under. The request it digests carries credentials, so nothing
 * readable may reach the key; the file name keeps the `*credential*` glob of the owner-verdict zones.
 */

import { createHash } from 'node:crypto'
import type { JobSourceType } from '@crm/shared'
import { type FetchRequest } from './reporting-provider'

/**
 * What a cache SLOT may be: a short lowercase label (backlog 297). The slot is stored in clear in
 * front of the request digest, and unlike the digest it is not one-way, so a slot an adapter built
 * by interpolation (a query string, a token, a signed URL) would store that value readably. The
 * charset excludes everything such a value needs (`? = / @ . %`, upper case), and the length bound
 * keeps a label a label. Anything the request varies on belongs in the request, where the digest
 * covers it.
 */
export const CACHE_SLOT_RE = /^[a-z0-9:_-]{1,64}$/

/** An adapter built a cache slot outside `CACHE_SLOT_RE`: a programming error, never data. */
export class CacheSlotError extends Error {
  constructor(slot: string) {
    // The slot itself is NOT in the message: it may be the very credential the rule keeps out.
    super(
      `adapter invariant: a cache slot must match ${String(CACHE_SLOT_RE)} (got ${slot.length} characters)`,
    )
    this.name = 'CacheSlotError'
  }
}

export function assertCacheSlot(slot: string): void {
  if (!CACHE_SLOT_RE.test(slot)) throw new CacheSlotError(slot)
}

/**
 * The key a page's response is cached under: the adapter's slot, and a digest of the REQUEST.
 *
 * WHY THE REQUEST AND NOT A LIST OF FIELDS (SR-H-1). The key used to be whatever the adapter named,
 * and the feed base named `[type, board, config version, page, cursor]` — five true fields, and
 * incomplete in exactly the dimension that mattered: two sources on one board under
 * `query=python` and `query=java` shared a key, a 304 on the second replayed the first's body, and
 * the batch reported SUCCEEDED with the wrong postings stored. Every enumeration of "what makes
 * two requests different" is one request parameter away from that defect, so the key is built from
 * what actually goes on the wire: method, URL (query and window live there), headers and body —
 * plus the spec's `type` and `adapterVersion`, so a redeployed mapping never revalidates a body
 * fetched for the old one. Two requests that differ in anything the provider can see cannot share
 * an entry.
 *
 * It is the request BEFORE the loop adds its own validators; those are what a cached entry
 * supplies, not what identifies it.
 *
 * A DIGEST, not the request verbatim: the request carries credentials (an `authorization` header,
 * an API key in the URL), and a cache key is stored. The slot stays readable in front of it so an
 * operator can still tell which page an entry belongs to.
 *
 * Two requests that are the same to the provider but spelled differently (header order, `GET` vs an
 * omitted method) get two entries. That costs a refetch, never a wrong body.
 *
 * THE WHOLE REQUEST OBJECT IS HASHED, NOT A LIST OF ITS FIELDS (CR-M-1 = SR-M-2). It used to be
 * `[type, adapterVersion, method, url, headers, body]` — an enumeration of the four fields
 * `FetchRequest` happens to have today, which is the very thing the paragraph above says is one
 * parameter away from SR-H-1. A fifth field (a per-source timeout, a redirect policy — anything the
 * provider can see) would have stayed out of the key with nothing failing.
 *
 * WHICH MECHANISM KEEPS IT CLOSED, and why it cannot silently pass: NEITHER a typecheck nor review
 * attentiveness, but CONSTRUCTION — a new field is part of `request`, so it enters the digest
 * whether or not anyone remembers it. There is no enumeration left to keep in sync, so there is no
 * exhaustiveness probe here either: under whole-object hashing such a probe would assert something
 * that cannot be false, which is the decoration this round is about. What a reader could still undo
 * is the whole-object hash itself, so THAT is what has a test —
 * `keys on a request field the digest never enumerated` sends a request carrying a field outside
 * `FetchRequest` and asserts the key changes; it fails the moment the body goes back to a field
 * list.
 *
 * WHAT THE DIGEST DOES NOT COVER, and the consequence (CR-M-4 = SR-M-5). It is `JSON.stringify`
 * of the request, so a future field that does not serialise faithfully is NOT a safe failure. A
 * KEY COLLISION means two different requests share one cache entry, and a 304 on that entry replays
 * the OTHER request's body — the SR-H-1 harm this digest exists to prevent, not a refetch. It is
 * reachable for any field that affects the response: a stream body or a redirect-policy object
 * renders identically for two different values, so two requests that should fetch different bodies
 * get one key. A BigInt or a cycle does not collide, it THROWS, so the failure for a non-plain field
 * is a throw or a wrong body, never a benign extra fetch. Nothing exercises this today: every
 * `FetchRequest` field is a plain string. The exposure is the next field someone adds, so a field
 * that is not plain JSON must be given an explicit, faithful serialisation here before it is added
 * to `FetchRequest`.
 */
export function responseCacheKey(
  slot: string,
  spec: { readonly type: JobSourceType; readonly adapterVersion: string },
  request: FetchRequest,
): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([spec.type, spec.adapterVersion, request]))
    .digest('hex')
  return JSON.stringify([slot, digest])
}
