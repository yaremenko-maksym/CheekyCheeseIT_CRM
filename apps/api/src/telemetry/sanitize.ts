/**
 * sanitize.ts — task-telemetry-api §5 (security): redact secrets from error
 * message/stack BEFORE they are persisted or returned via the digest.
 *
 * There should be no live secrets in client-side error text in the first
 * place (the CRM is a server-rendered-data SPA, not a place that embeds
 * tokens in JS), but this is a pattern-filter safety net — belt-and-braces,
 * same rationale as the design spec: "there are no secrets in the client already, but
 * a pattern filter for Bearer/cookie just in case".
 *
 * The SAME function sanitizes:
 *   - client-submitted error reports (POST /api/telemetry/errors)
 *   - server-side exception message/stack (TelemetryExceptionFilter)
 *
 * so there is exactly one place that knows the redaction patterns — no
 * second, drifting implementation.
 *
 * The individual patterns below are also exported — task-csp-reports-and-
 * flip security round 1 (MED-4): `csp-reports/sanitize-url-field.ts` needs
 * Bearer/password redaction WITHOUT the cookie pattern (which mangles
 * innocuous URLs like `consent.cookiebot.com`), so it composes a NARROWER
 * sanitizer from these same regex instances instead of re-implementing them
 * — no second, drifting copy of the patterns themselves either.
 */

import { RESUME_EMAIL_PATTERN } from '@crm/shared'

import { redactInviteTokenFromUrl } from '../config/http-logger-serializers'

/** `Authorization: Bearer <token>` / bare `Bearer <token>` mentions. */
export const BEARER_PATTERN = /Bearer\s+\S+/gi
/**
 * `Cookie: foo=bar; jwt=eyJ...; other=qux` — redact the ENTIRE header value
 * (every `;`-separated pair on the same line), not just up to the first
 * `;`. sec MED (review round 1): a raw `/cookie[^;]+/gi` stops at the FIRST
 * semicolon — a multi-pair Cookie header (the normal shape; browsers always
 * send every cookie on one `Cookie:` line, `; `-joined) left every pair
 * AFTER the first one — e.g. a JWT session cookie — completely unredacted.
 * `[^\n]*` consumes the rest of the LINE instead, so it never bleeds into a
 * following line of a multi-line stack trace. A flag or a count in JSON
 * (`"cookiesEnabled":true`) is no cookie, so it does not take the rest of the
 * object with it.
 */
export const COOKIE_HEADER_PATTERN = /cookie(?!\w{0,40}":(?:true|false|\d{1,9})[,}\]])[^\n]*/gi
/** `password=...` / `password: "..."` / `password='...'` in any casing, also percent-encoded. */
export const PASSWORD_PATTERN = /password(?:["':=\s]|%(?:2[027]|3[AD]))+\S+/gi

/**
 * The shared linear-time address shape, for every hit. The match also takes the character before
 * the address; group 1 is the address alone.
 */
const EMAIL_PATTERN = new RegExp(RESUME_EMAIL_PATTERN.source, 'gu')

/** The same address inside a URL, `ivan%40example.com`. Bounded, so a long run stays linear. */
const ENCODED_EMAIL_PATTERN = /[\w.+%-]{1,64}%40[\w.-]+/gi

/**
 * `Basic <base64>`. Base64 of a `user:password` mixes the cases; the word after "Basic" in plain
 * text does not ("Basic plan", "Basic Authentication").
 */
const BASIC_PATTERN =
  /(?:[Bb]asic|BASIC)(?:[\s:"'\\]|%2[027]|%3[Aa])+(?=[\w+/-]*[a-z])(?=[\w+/-]+[A-Z])[\w+/=-]{8,}/g

/**
 * A JWT without `Bearer`. It must start where no word character stands before it (an encoded one,
 * `%3D`, or the `\n` of a JSON text, is fine), so a long run has one start and stays linear.
 */
const JWT_PATTERN = /(?<=^|[^\w-]|%[\dA-F]{2}|\\[nrt])eyJ[\w-]+\.[\w-]+\.[\w-]*/gi

/**
 * `token=...`, `"accessToken":"..."`, `api_key: ...`. Right after `=`, or in quotes, any value is
 * a secret, but not a literal that explains an error (`token=undefined`) and not an opening bracket.
 * Otherwise it needs 8 characters and a digit, or 20 characters, because "invalid token: expected
 * string" is plain text.
 */
const TOKEN_PAIR_PATTERN =
  /(?:token|secret|(?:api|access)[_ -]?key)(?:%22%3A(?:%20)*%22|\\*["']?(?:=|%3D|\s*[=:]\s*(?:\\*["']|(?=[\w.+/-]{20}|[\w.+/-]*\d)(?=[\w.+/-]{8}))))(?!(?:undefined|null|true|false)(?![^\s"'&,;\\)}\]]))[^\s"'&,;\\=<>()[\]{}][^\s"'&,;\\]*/gi

/**
 * The piece of the parsed text that `JSON.parse` quotes in its own error: V8 (`Unexpected token 'I',
 * ..."ame":Ivan Petre"... is not valid JSON`, up to 40 characters) and Safari (`Unexpected identifier
 * "Ivan"`). It starts at the first quote, so a text with quotes in it goes whole.
 * Three fixed texts stay: they name the cause and hold no value.
 */
const JSON_PARSE_SNIPPET_PATTERN =
  /(?!"(?:undefined|\[object Object\]|<!DOCTYPE )")"[^]{0,60}?"(?:\.\.\.)? is not valid JSON|(?<=JSON Parse error: Unexpected identifier )"[^"\n]*"/g

const REDACTION_PATTERNS: RegExp[] = [
  // First: the others can take one quote of the snippet and leave the rest of it.
  JSON_PARSE_SNIPPET_PATTERN,
  BEARER_PATTERN,
  COOKIE_HEADER_PATTERN,
  // Before Basic: of `Basic: <jwt>` that one takes only the first part.
  JWT_PATTERN,
  // Before the password: of `password: Basic <base64>` that one takes only the word "Basic".
  BASIC_PATTERN,
  PASSWORD_PATTERN,
  TOKEN_PAIR_PATTERN,
  ENCODED_EMAIL_PATTERN,
]

/**
 * C0 controls + DEL + C1 controls (`\x00`-`\x1F`, `\x7F`-`\x9F` — CR/LF/TAB
 * included) — task-csp-reports-and-flip security round 1 (MED-1): strips
 * these OUTRIGHT (not redacted-in-place) from untrusted text before
 * storage, so CRLF/control-char injection can never smuggle fake log
 * lines or break a future markdown/table renderer. Exported for reuse by
 * `csp-reports/sanitize-url-field.ts` and `csp-reports.service.ts`'s
 * user-agent handling — same rationale as the exported patterns above.
 */
const CONTROL_CHARS_PATTERN = /[\x00-\x1F\x7F-\x9F]/g

export function stripControlChars(input: string): string {
  return input.replace(CONTROL_CHARS_PATTERN, '')
}

/**
 * Without NUL and lone surrogates: Postgres refuses a record that holds one of them. With the `u`
 * flag a whole surrogate pair is one character, so `\p{Cs}` finds only the lone halves.
 */
export function toStorableText(input: string): string {
  return input.replace(/[\0\p{Cs}]/gu, '')
}

/**
 * Redacts every invite token, REDACTION_PATTERNS match and e-mail address in `input` with
 * `[redacted]`.
 */
export function sanitizeText(input: string): string {
  let result = redactInviteTokenFromUrl(input)
  for (const pattern of REDACTION_PATTERNS) {
    result = result.replace(pattern, '[redacted]')
  }
  return result.replace(
    EMAIL_PATTERN,
    (match: string, address: string) =>
      `${match.slice(0, match.length - address.length)}[redacted]`,
  )
}

/** `sanitizeText` for a nullable/undefined value — passes `null`/`undefined` through unchanged. */
export function sanitizeNullable(input: string | null | undefined): string | null | undefined {
  if (input === null || input === undefined) return input
  return sanitizeText(input)
}

/**
 * Sanitizes, THEN truncates to `maxLength` — truncation must happen AFTER
 * redaction so a secret straddling the truncation boundary is still caught
 * (redacting a pre-truncated string could leave a partial, still-sensitive
 * token fragment behind).
 *
 * The result is always storable. It is cleaned before the redaction, so a NUL inside a secret does
 * not hide it, and again after the cut, which can split a surrogate pair.
 */
export function sanitizeAndTruncate(input: string, maxLength: number): string {
  return toStorableText(sanitizeText(toStorableText(input)).slice(0, maxLength))
}
