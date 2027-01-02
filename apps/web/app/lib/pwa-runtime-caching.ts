/**
 * Workbox `runtimeCaching` rules for the generated Service Worker (see
 * vite.config.ts → VitePWA({ workbox: { runtimeCaching: pwaRuntimeCaching } })).
 *
 * Extracted out of vite.config.ts (instead of the previous inline array) so
 * the url-matching predicates below can be unit-tested directly — see
 * pwa-runtime-caching.spec.ts, which asserts NO rule here ever matches an
 * `/api/*` GET request. That test is the regression guard for the incident
 * this file exists to prevent (see next paragraph); it must fail against the
 * pre-fix `vite.config.ts` on `main`.
 *
 * IMPORTANT — why there is only ONE rule here now:
 * A previous `api-cache` NetworkFirst rule routed every `GET /api/*` request
 * through the Service Worker. On a real device that caused two problems (see
 * PR "fix(web): stop routing API requests through the service worker"):
 *   1. Perf: while the SW is `activating` (happens after every deploy), the
 *      browser queues intercepted fetches until activation resolves — live
 *      iOS Safari repro showed 5 concurrent API calls stalled 16.7s.
 *   2. Privacy: the rule cached ALL 200 responses (financials, team,
 *      transactions — no per-endpoint opt-out except three PDF endpoints
 *      that happened to set `Cache-Control: no-store`), writing PII/financial
 *      data to disk for up to a day. This silently bypassed the
 *      `PERSISTED_KEY_PREFIXES` PII exclusion that the TanStack Query persist
 *      layer enforces (see persisted-key-prefixes.test.ts) — two layers that
 *      didn't know about each other.
 * `/api/*` must never be matched by a runtimeCaching rule again.
 *
 * IMPORTANT — security HIGH-1 (task-scan-cache-leak, security-review PR #477
 * finding, pre-existing/out-of-diff at the time): the ONE remaining rule
 * below (`media-cache`) had the SAME class of bug as `api-cache` above, just
 * quieter — it cached document scans (SCAN/RESUME/CONTRACT/RECEIPT/INVOICE)
 * for 30 days (`maxAgeSeconds: 2592000`) despite the API honestly setting
 * `Cache-Control: private, no-store` for those categories
 * (`cacheControlForCategory`, apps/api/src/documents/s3.service.ts):
 *   1. `document-image.tsx` rendered the `<img>` WITHOUT `crossOrigin` →
 *      the fetch ran in `no-cors` mode → the browser returned an OPAQUE
 *      Response — status forced to `0`, every header (incl. `Cache-Control`)
 *      unreadable.
 *   2. `cacheWillUpdate` below reads `response.headers.get('cache-control')`
 *      to reject `no-store` — on an opaque response that always reads `''`,
 *      so the no-store check silently never fired for image thumbnails.
 *   3. `cacheableResponse.statuses` used to explicitly list `0` alongside
 *      `200` — i.e. it OPTED IN opaque responses instead of rejecting the
 *      one status class that can't be inspected for `no-store` at all.
 * Fixed two ways (belt-and-suspenders, not either/or):
 *   - `document-image.tsx` now sets `crossOrigin="anonymous"`, so the
 *     `<img>` fetch is `cors` mode and the response is transparent — the
 *     existing `cacheWillUpdate` no-store check actually runs (root-cause
 *     fix; AVATAR/LOGO — `public, max-age=31536000, immutable` — keep being
 *     cached exactly as intended).
 *   - `cacheableResponse.statuses` below is now `[200]` only — status `0`
 *     (opaque, from ANY future caller that forgets `crossOrigin`, not just
 *     this one) fails CLOSED instead of failing open. This is the
 *     "protection that doesn't fire by construction" the finding called
 *     out — the fix is deliberately not just "remember to set
 *     `crossOrigin` everywhere forever".
 *
 * IMPORTANT — serialization constraint (applies to every rule below):
 * `generateSW` (workbox-build) stringifies each function here via
 * `Function.prototype.toString()` and embeds the source text verbatim into
 * the generated `sw.js`, which runs in the browser's ServiceWorkerGlobalScope
 * — NOT in this Node.js module. Every function below MUST be fully
 * self-contained: only its own parameters and true SW globals (e.g. `self`)
 * may be referenced. Closing over anything from this module's outer scope
 * (an import, a constant declared above) would embed a dangling reference
 * that throws `ReferenceError` at runtime in the Service Worker — Node never
 * catches this because it only stringifies, never executes, the function.
 */

// Minimal local shape for a Workbox runtime-caching rule — deliberately NOT
// importing `RuntimeCaching` from `workbox-build`: that package is only a
// transitive dependency (via vite-plugin-pwa) and isn't hoisted into
// apps/web's pnpm-isolated node_modules, so the import would fail to
// resolve. TypeScript checks this array structurally against the real
// `RuntimeCaching[]` type at the `VitePWA({ workbox: { runtimeCaching } })`
// call site in vite.config.ts — an explicit import here isn't needed.
interface PwaRuntimeCachingRule {
  urlPattern: (context: { url: URL; request: Request }) => boolean
  handler: 'CacheFirst' | 'NetworkFirst' | 'NetworkOnly' | 'CacheOnly' | 'StaleWhileRevalidate'
  options: {
    cacheName: string
    networkTimeoutSeconds?: number
    expiration?: { maxEntries?: number; maxAgeSeconds?: number }
    cacheableResponse?: { statuses: number[] }
    plugins?: Array<{
      cacheKeyWillBeUsed?: (context: { request: Request }) => Promise<string>
      cacheWillUpdate?: (context: { response: Response }) => Promise<Response | null>
    }>
  }
}

export const pwaRuntimeCaching: PwaRuntimeCachingRule[] = [
  {
    // S3 media (images + PDF): CacheFirst + key normalisation.
    // S3 objects are immutable: the presigned URL changes on every request, but
    // the content behind one origin+pathname is always the same.
    // Cache by origin+pathname, ignoring presigned query params (X-Amz-*, Expires…).
    //
    // PDF fetch (documents-pdf-preview task):
    //   Also matches cross-origin GET requests with .pdf in the pathname, or with
    //   an X-Amz-Signature query param (presigned S3 blob fetch).
    //   Contracts and invoices (same-origin /api/*) do not match: they no longer
    //   pass through any runtimeCaching rule (see api-cache in the file header:
    //   /api/* is never cached, so it has nowhere to leak to).
    //
    // Prod NOTE: the AWS S3 bucket CORS must allow GET from the web origin
    //   (AllowedOrigins: https://yourdomain.com, AllowedMethods: GET).
    //   In dev the local S3 stand is already configured (OPTIONS → Access-Control-Allow-Origin).
    urlPattern: ({ url, request }: { url: URL; request: Request }) => {
      // Cross-origin only (not our frontend)
      if (url.origin === self.location.origin) return false
      // Exclude /api/ paths (the same-origin proxy never gets here, but just in case)
      if (url.pathname.startsWith('/api/')) return false
      // Images (by destination)
      if (request.destination === 'image') return true
      // PDF fetch, by extension (presigned S3 blob)
      if (url.pathname.toLowerCase().endsWith('.pdf')) return true
      // security MED-3 (task-scan-cache-leak): a cross-origin GET without a
      // destination may be a presigned S3/R2 blob fetch (use-document-blob.ts:
      // a PDF whose S3 key has no extension gives destination==='' under
      // fetch(mode:'cors')). The condition used to match ANY such GET and relied
      // on the API living on the same origin (the pathname check above would
      // then have filtered it out), so privacy rested on the deploy TOPOLOGY, not
      // on the content of the request. With the API moved to its own subdomain
      // (api.domain.com), a plain JSON GET of the same shape (destination==='')
      // would have matched this rule and landed in the 30-day cache.
      // The condition is now narrowed to the presence of the AWS SigV4 presigned
      // param (X-Amz-Signature): getSignedUrl() from @aws-sdk/s3-request-presigner
      // (apps/api/src/documents/s3.service.ts) ALWAYS sets it, and a plain JSON
      // API response NEVER has it. The check is tied to the storage protocol,
      // not to where the API lives.
      if (
        request.method === 'GET' &&
        request.destination === '' &&
        url.searchParams.has('X-Amz-Signature')
      )
        return true
      return false
    },
    handler: 'CacheFirst' as const,
    options: {
      cacheName: 'media-cache',
      plugins: [
        {
          cacheKeyWillBeUsed: async ({ request }: { request: Request }) => {
            const u = new URL(request.url)
            // Strip the presigned S3 query params (X-Amz-*, Expires, …)
            return u.origin + u.pathname
          },
          // security: the privacy invariant rests on CODE (three independent layers,
          // not one): (1) urlPattern above now requires X-Amz-Signature for the
          // catch-all branch (MED-3), not the deploy topology; (2) crossOrigin on
          // <img> (document-image.tsx, HIGH-1) makes the response readable, so that
          // THIS check can see the header at all; (3) the check itself: honour
          // Cache-Control: no-store → never cache private documents, even if the
          // first two layers somehow let the request through.
          cacheWillUpdate: async ({ response }: { response: Response }) => {
            const cc = response.headers.get('cache-control') ?? ''
            return cc.includes('no-store') ? null : response
          },
        },
      ],
      expiration: { maxEntries: 200, maxAgeSeconds: 2592000 },
      // security HIGH-1: was `[0, 200]` — status 0 (opaque response, no
      // headers readable) used to be explicitly opted in, which is exactly
      // what let sensitive-category scans bypass the `cacheWillUpdate`
      // no-store check above. See the file header for the full writeup.
      cacheableResponse: { statuses: [200] },
    },
  },
]
