import type { Route } from '@playwright/test'

// ---------------------------------------------------------------------------
// API route matching — origin-agnostic
// ---------------------------------------------------------------------------
//
// Playwright page.route() intercepts at the browser-fetch URL, NOT the
// final backend URL after any proxy rewrite.  The web app can run on
// different origins depending on the test environment:
//
//   CI / vite dev (:3000)    → browser fetches http://localhost:3001/api/*
//                               (axios VITE_API_URL=http://localhost:3001)
//   Local preview (:3010)    → browser fetches http://localhost:3010/api/*
//                               (same-origin, vite preview proxy rewrites)
//   Future: any other port   → origin varies
//
// Using a hardcoded origin (e.g. "http://localhost:3001") OR deriving it
// from PLAYWRIGHT_BASE_URL both break in at least one scenario.
//
// Fix: match on the URL *path* only, ignoring the origin.
//   • String routes  → use Playwright glob  `**/api/<path>` which matches
//     any host/port prefix followed by /api/<path>.
//   • RegExp routes  → replace `${API_RE}/path` with `/\\/api\\/path/`
//     which matches the path segment in the full URL string on any origin.
//
// NOTE: we deliberately do NOT match Vite page-navigation URLs (/...)
// because those never contain "/api/" as a path segment.
//
// API_GLOB — prefix for string-literal page.route() patterns.
//
// Exported (task-e2e-origin-agnostic) — this is the ONE canonical
// origin-agnostic prefix for the whole suite. Spec files that need to mock
// an endpoint via a plain-string `page.route()`/`page.unroute()` call MUST
// import this instead of declaring a local `const API = 'http://localhost:3001/api'`
// — a hardcoded origin only matches when the web app happens to be served
// from exactly that host:port (CI's baked-in `VITE_API_URL`), and silently
// never fires (no error, the route handler is simply never installed —
// `mockAuthAs`'s earlier, broader route wins instead) against a `vite preview`
// origin, a scratch port, or any other local setup.
export const API_GLOB = '**/api'
// API_RE — prefix for RegExp-based page.route() patterns.  A leading
// `\\/` anchors to the `/api/` path component without accidentally
// matching a hostname that contains "api" as a substring.
//
// Exported (task-e2e-origin-agnostic) — same rationale as API_GLOB above,
// for the `new RegExp(...)` call sites instead of plain-string ones.
export const API_RE = '\\/api'

// ---------------------------------------------------------------------------
// Route helpers
// ---------------------------------------------------------------------------

/**
 * Raw JSON mock: nothing checks the body against the API contract. Counted by the mock-contract
 * ratchet (`scripts/check-mock-contract.mjs`); new mocks use `jsonValid` below.
 */
export function jsonOk(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

// Structural, not `z.ZodType`: zod is not a dependency of apps/e2e (schemas are imported by path).
type ZodLike = {
  safeParse(
    value: unknown,
  ):
    | { success: true; data: unknown }
    | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Keys the schema stripped (unknown to the contract) or added (a default the mock left out). */
function keyDrift(sent: unknown, parsed: unknown, at: string, out: string[]): string[] {
  if (Array.isArray(sent) && Array.isArray(parsed)) {
    sent.forEach((item, i) => keyDrift(item, parsed[i], `${at}[${i}]`, out))
  } else if (isPlainObject(sent) && isPlainObject(parsed)) {
    for (const k of Object.keys(sent)) {
      if (sent[k] === undefined) continue // JSON.stringify drops it; the browser never sees it
      if (!(k in parsed))
        out.push(`${at}.${k}: not in the response schema (the API never sends it)`)
      else keyDrift(sent[k], parsed[k], `${at}.${k}`, out)
    }
    for (const k of Object.keys(parsed)) {
      if (!(k in sent) && parsed[k] !== undefined)
        out.push(`${at}.${k}: missing (the schema filled a default the API sends)`)
    }
  }
  return out
}

/**
 * Validated JSON mock: the body must be what the real API could return. It is parsed with the
 * same `@crm/shared` schema the API/web use; a missing field, a wrong enum value, a wrong type or a
 * key the schema does not know throws, naming the route and the field. The ORIGINAL body is sent,
 * never the parsed one, so a schema default or strip cannot silently repair a wrong mock.
 * 4xx/5xx bodies go through `apiErrorEnvelopeSchema`.
 */
export function jsonValid(route: Route, schema: ZodLike, body: unknown, status = 200) {
  const result = schema.safeParse(body)
  const problems = result.success
    ? keyDrift(body, result.data, '$', [])
    : result.error.issues.map(
        (i) =>
          `$${i.path.map((p) => (typeof p === 'number' ? `[${p}]` : `.${String(p)}`)).join('')}: ${i.message}`,
      )
  if (problems.length > 0) {
    const req = route.request()
    const msg = `E2E mock contract broken for ${req.method()} ${new URL(req.url()).pathname} (status ${status}):\n  ${problems.join('\n  ')}`
    recordMockContractError(req, msg)
    throw new Error(msg)
  }
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

// A throw inside a route handler is not reliably a test failure (the request may just hang), so the
// message is also recorded per page and rethrown by `assertMockContract` after the test body.
const contractErrors = new WeakMap<object, string[]>()

function recordMockContractError(req: ReturnType<Route['request']>, msg: string) {
  let page: object
  try {
    page = req.frame().page()
  } catch {
    return // a service-worker request has no frame; the throw above still reports it
  }
  contractErrors.set(page, [...(contractErrors.get(page) ?? []), msg])
}

/** Throws every mock-contract error recorded on `page`; the mocked fixtures call it after `use`. */
export function assertMockContract(page: object) {
  const errors = contractErrors.get(page)
  if (errors?.length) throw new Error(errors.join('\n\n'))
}

export function noContent(route: Route) {
  return route.fulfill({ status: 204, body: '' })
}
