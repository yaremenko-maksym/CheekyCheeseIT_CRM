/**
 * telemetry/errors — client error capture → dedupe → immediate POST (spec §3).
 *
 * The three entry points that funnel into `reportClientError`:
 *   - `window.onerror` (uncaught sync errors) — `use-global-error-handlers.ts`
 *   - `unhandledrejection` (uncaught promise rejections) — `use-global-error-handlers.ts`
 *   - React render errors via `ErrorBoundary.tsx`'s `componentDidCatch`
 *
 * fail-silent end-to-end (spec §3): a malformed payload, a schema-parse
 * failure, or a network failure all resolve to nothing more than one
 * `console.debug` — never a thrown error, toast, or `console.error`.
 */
import axios from 'axios'
import { reportErrorSchema, type ReportErrorDto } from '@crm/shared'
import { stripQueryString } from '../axios-utils'
import { isStaleChunkReloadNoise } from '../preload-error'
import { currentAppVersion, isTelemetryEnabled } from './config'
import { errorDedupeKey } from './error-dedupe'
import { getErrorDedupe } from './state'
import { sendErrorImmediate } from './transport'

const MESSAGE_MAX = 500
const STACK_MAX = 8000

// Chrome `    at f (url)` / Firefox + Safari `f@url`. Safari writes extension frames as
// `f@safari-web-extension:(//id/x.js:1:2)`, with no `//` straight after the scheme.
const FRAME_LINE = /^\s*at\s|@\S*:\S/
const FRAME_URL = /(?:\(|@|\s)([a-z][a-z0-9+.-]*):\S/
// Safari masks extension script URLs as `webkit-masked-url://hidden/`.
const EXTENSION_SCHEME = /^((chrome|moz|safari|safari-web)-extension|webkit-masked-url)$/

/**
 * A browser-extension script threw (a wallet's `inpage.js` rejecting its own connect, telemetry
 * #54): the app has no code there and cannot act on it. True only when the stack has at least one
 * extension frame and no frame from any other URL (`blob:` and `data:` included), so an app frame
 * anywhere keeps it reported.
 *
 * V8 puts the message at the head of `stack`, and a multi-line message can pose as frames. Finding
 * that header inside the stack is unreliable (the name, the spacing and the format of other browsers
 * all vary), so an error whose message has a newline is never judged: it is always reported. The
 * accepted cost: an extension error with a multi-line message is reported as noise.
 */
export function isExtensionOnlyStack(stack: string | undefined, message: string): boolean {
  if (!stack || message.includes('\n')) return false
  const schemes = stack
    .split('\n')
    .filter((line) => FRAME_LINE.test(line))
    .map((line) => FRAME_URL.exec(line)?.[1])
    .filter((scheme): scheme is string => scheme !== undefined)
  return schemes.length > 0 && schemes.every((scheme) => EXTENSION_SCHEME.test(scheme))
}

/**
 * Turns an arbitrary caught/uncaught JS value into what's safe to hand to
 * `reportClientError`. ALL THREE entry points funnel through this ONE
 * function (security-review round 2, MED-1: the "never forward
 * backend-echoed text to telemetry" invariant must live at the shared
 * funnel, not be re-implemented — and possibly forgotten — per entry
 * point).
 *
 * Axios errors: `axios.ts`'s response interceptor rewrites `.message` to a
 * user-facing string that may echo backend response-body text (which can
 * carry whatever the user submitted — an email, a name). That's correct
 * for the toast the SAME user sees, but telemetry is a separate,
 * persistent, multi-access datastore (later republished into a GitHub
 * issue digest — see `apps/api/src/telemetry`) — so for axios errors we
 * report only structural, PII-free detail: method + path (query string
 * stripped, same `stripQueryString` policy as `axios.ts`'s console.error)
 * + status. `stack` is intentionally dropped for axios errors even though
 * `axios.ts` now freezes its header safely (HIGH-1 fix) — defense in
 * depth, so this invariant doesn't depend on every possible axios error
 * having gone through that exact interceptor.
 *
 * Everything else: message + stack forwarded as-is (unchanged behavior).
 */
export function sanitizeErrorForReport(reason: unknown): {
  message: string
  stack: string | undefined
} {
  if (axios.isAxiosError(reason)) {
    const status = reason.response?.status ?? 'network'
    const method = reason.config?.method?.toUpperCase() ?? '?'
    const path = stripQueryString(reason.config?.url)
    return { message: `API error: ${method} ${path} → ${status}`, stack: undefined }
  }
  if (reason instanceof Error) return { message: reason.message, stack: reason.stack }
  return { message: String(reason), stack: undefined }
}

function currentMeta(): { ua?: string; viewport?: string; appVersion?: string } {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 500) : undefined
  const viewport =
    typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : undefined
  const appVersion = currentAppVersion()
  // `exactOptionalPropertyTypes` — only include keys that actually have a
  // value; assigning `key: undefined` explicitly is a type error against
  // `meta?: string` (as opposed to `meta?: string | undefined`).
  return {
    ...(ua !== undefined ? { ua } : {}),
    ...(viewport !== undefined ? { viewport } : {}),
    ...(appVersion !== undefined ? { appVersion } : {}),
  }
}

export function reportClientError(
  message: string,
  // `stack?: string | undefined` (not just `stack?: string`) — callers
  // routinely compute the stack from an `?? undefined` chain (e.g.
  // `error.stack ?? info.componentStack ?? undefined` in `ErrorBoundary.tsx`)
  // which types as `string | undefined`; `exactOptionalPropertyTypes` treats
  // that as distinct from a plain optional `string`.
  opts: { stack?: string | undefined } = {},
): void {
  if (!isTelemetryEnabled()) return

  const trimmedMessage = message.trim().slice(0, MESSAGE_MAX)
  if (trimmedMessage.length === 0) return
  // The raw message, not `trimmedMessage`: that one is cut at MESSAGE_MAX and would lose a newline after it.
  if (isExtensionOnlyStack(opts.stack, message) || isStaleChunkReloadNoise(trimmedMessage)) return

  const key = errorDedupeKey(trimmedMessage, 'WEB')
  if (!getErrorDedupe().shouldSend(key)) return

  try {
    const payload: ReportErrorDto = reportErrorSchema.parse({
      message: trimmedMessage,
      stack: opts.stack?.slice(0, STACK_MAX),
      route: typeof window !== 'undefined' ? window.location.pathname : undefined,
      meta: currentMeta(),
    })
    sendErrorImmediate(payload)
  } catch {
    // Malformed payload (shouldn't happen given the trims above, but the
    // contract is fail-silent — never let a telemetry bug become a SECOND
    // uncaught error) — one console.debug, matching transport.ts's failure logging.
    console.debug('[telemetry] error report build failed')
  }
}

// Fail-silent catch funnel: guarantees arbitrary thrown values (e.g. Object.create(null)) never throw.
// `componentStack` stands in for an error that brings no stack of its own (every axios error).
export function reportCaughtError(error: unknown, componentStack?: string | null): void {
  try {
    const { message, stack } = sanitizeErrorForReport(error)
    reportClientError(message, { stack: stack ?? componentStack ?? undefined })
  } catch {
    // Fail-silent: error reporting must never throw or produce unhandled rejections.
  }
}
