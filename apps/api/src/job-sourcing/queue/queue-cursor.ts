import { createHash, createHmac, hkdfSync, timingSafeEqual } from 'node:crypto'
import { HttpStatus, Logger } from '@nestjs/common'
import { z } from 'zod'
import { apiError } from '../../common/api-error'

/**
 * r5 Task 6.2 — the opaque queue cursors: `base64url(json).base64url(hmac)`.
 *
 * Checked in two steps, BOTH before any data SQL:
 *   `parseCursor`          shape, then integrity, no clock. A token that is not a cursor at all
 *                          (truncated, not JSON, outside the schema, a signature that is not 43
 *                          base64url characters) or a genuine cursor of another kind is
 *                          `JOB_QUEUE_CURSOR_MALFORMED` (400). A well-formed cursor whose MAC does
 *                          not verify is `JOB_QUEUE_REFRESH_REQUIRED` (409, backlog 352b): after a
 *                          `SESSION_SECRET` rotation every outstanding cursor looks exactly like that,
 *                          and a client knows how to recover from a 409, not from a 400. Tampering
 *                          stays observable through one structured warn per refusal
 *                          (`job_queue_cursor_mac_mismatch`, no cursor contents, no secret); the
 *                          unverified payload is never returned or acted on;
 *   `assertCursorCurrent`  expiry and the request signature (actor + scope + policy + filters): a
 *                          genuine cursor that no longer fits is `JOB_QUEUE_REFRESH_REQUIRED`.
 *
 * A cursor is NOT a grant. It only says where to resume; each page re-applies the visibility
 * predicate of the scope resolved for THAT request, and another actor's cursor is refused outright.
 */
const SIGNATURE = z.string().min(1).max(64)
const EXPIRES = z.number().int().nonnegative()

const listCursor = z
  .object({
    t: z.literal('L'),
    g: z.string().uuid(),
    k: z.number().int().nonnegative(),
    s: SIGNATURE,
    e: EXPIRES,
  })
  .strict()

const continuationCursor = z
  .object({
    t: z.enum(['SRC', 'SEN']),
    g: z.string().uuid(),
    k: z.string().uuid(),
    s: SIGNATURE,
    e: EXPIRES,
  })
  .strict()

const cursorSchema = z.discriminatedUnion('t', [listCursor, continuationCursor])

export type ListCursor = z.infer<typeof listCursor>
export type ContinuationCursor = z.infer<typeof continuationCursor>
export type QueueCursor = z.infer<typeof cursorSchema>

const DOMAIN = 'job-queue-cursor.v1'

/** Derived, so this key shares nothing with any other use of the secret (SR-L-1). */
const cursorKey = (secret: string): Buffer =>
  Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), DOMAIN, 32))

const mac = (body: string, secret: string): Buffer =>
  createHmac('sha256', cursorKey(secret)).update(`${DOMAIN}.${body}`).digest()

export function signCursor(payload: QueueCursor, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${body}.${mac(body, secret).toString('base64url')}`
}

const malformed = () => apiError('JOB_QUEUE_CURSOR_MALFORMED', HttpStatus.BAD_REQUEST)
export const refreshRequired = () => apiError('JOB_QUEUE_REFRESH_REQUIRED', HttpStatus.CONFLICT)

/** The canonical text of an HMAC-SHA256 in base64url (no padding): exactly 43 characters. */
const MAC_TEXT = /^[A-Za-z0-9_-]{43}$/

// Stryker disable next-line StringLiteral: the logger context is a log label; no result depends on it.
const logger = new Logger('JobQueueCursor')

/** The verified payload of a cursor of kind `kind`; not a cursor: 400; a MAC that fails: 409. */
export function parseCursor<K extends QueueCursor['t']>(
  token: string,
  kind: K,
  secret: string,
): Extract<QueueCursor, { t: K }> {
  const [body, signature, ...rest] = token.split('.') as [string, string?, ...string[]]
  // Stryker disable next-line ConditionalExpression: equivalent: MAC_TEXT.test(undefined) tests "undefined", which is never 43 characters; the check narrows the type.
  if (signature === undefined || rest.length > 0 || !MAC_TEXT.test(signature)) throw malformed()
  let decoded: unknown
  try {
    decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    // Not JSON: `decoded` stays undefined, which the schema below refuses.
  }
  const parsed = cursorSchema.safeParse(decoded)
  if (!parsed.success) throw malformed()
  // Compared as text: base64 decoding is lenient, so two spellings can decode to one MAC.
  const given = Buffer.from(signature)
  const expected = Buffer.from(mac(body, secret).toString('base64url'))
  // Stryker disable next-line ConditionalExpression: equivalent: MAC_TEXT pins `given` to 43 bytes and `expected` is always 43; the check guards timingSafeEqual's RangeError.
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    logger.warn({ event: 'job_queue_cursor_mac_mismatch' })
    throw refreshRequired()
  }
  if (parsed.data.t !== kind) throw malformed()
  return parsed.data as Extract<QueueCursor, { t: K }>
}

/** Expired, or issued for another actor / scope / policy / filter set: refresh, grant nothing. */
export function assertCursorCurrent(cursor: QueueCursor, signature: string, now: Date): void {
  if (cursor.e * 1000 <= now.getTime() || cursor.s !== signature) throw refreshRequired()
}

/** A short, stable digest of a request's identifying parts (JSON-encoded, so parts cannot run together). */
export function requestSignature(parts: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('base64url').slice(0, 22)
}
