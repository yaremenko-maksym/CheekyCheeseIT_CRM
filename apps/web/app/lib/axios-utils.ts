import { onlineManager } from '@tanstack/react-query'
import { msg } from '@lingui/core/macro'
import { i18n } from '@lingui/core'
import type { MessageDescriptor } from '@lingui/core'
import {
  API_ERROR_MESSAGES,
  apiErrorEnvelopeSchema,
  ZOD_ERROR_CODES,
  ZOD_ERROR_MESSAGES,
  zodIssueCode,
  type ApiErrorCode,
  type ZodErrorCode,
} from '@crm/shared'

/**
 * Extracts the HTTP status code from an unknown Axios error value.
 *
 * Axios errors carry a `.response.status` field but the catch-block type
 * is `unknown`. Rather than repeating the same verbose cast in every hook,
 * callers use this narrow utility.
 *
 * @example
 *   const status = getAxiosStatus(err)
 *   if (status === 404) return null
 */
export function getAxiosStatus(err: unknown): number | undefined {
  if (
    err !== null &&
    typeof err === 'object' &&
    'response' in err &&
    err.response !== null &&
    typeof err.response === 'object' &&
    'status' in err.response &&
    typeof (err.response as { status?: unknown }).status === 'number'
  ) {
    return (err.response as { status: number }).status
  }
  return undefined
}

/**
 * Strips the query string off a request URL/path before it's ever logged
 * anywhere (console OR telemetry) — security-review round 2, MED-2: a query
 * string can carry PII (`?email=user@example.com`) exactly like a response
 * body can, so it gets the same treatment. ONE policy, used everywhere a
 * request URL is logged (`axios.ts`'s `console.error`, telemetry's
 * `sanitizeErrorForReport`) — path + method + status is enough to debug an
 * API failure; the full URL (with params) is already in the browser's
 * Network tab for anyone who needs it.
 */
export function stripQueryString(url: string | undefined): string {
  if (url === undefined) return '?'
  const i = url.indexOf('?')
  return i === -1 ? url : url.slice(0, i)
}

/**
 * Parses `err.response.data` against `apiErrorEnvelopeSchema` — the shape
 * `apiError()` (`apps/api/src/common/api-error.ts`) builds for the eight
 * codes in the registry (`packages/shared/src/schemas/api-errors/`).
 * `.safeParse` rather than `.parse`: an ordinary NestJS error body (no
 * `code` field, or a `code` outside the registry) is the EXPECTED shape for
 * every endpoint not yet migrated to `apiError()` — that is not a parse
 * failure to report, just "no envelope here", so callers fall through to
 * the validation shapes and status texts below.
 */
export function parseApiErrorEnvelope(err: unknown) {
  if (err === null || typeof err !== 'object') return undefined
  const data = (err as { response?: { data?: unknown } }).response?.data
  const result = apiErrorEnvelopeSchema.safeParse(data)
  return result.success ? result.data : undefined
}

/**
 * The `code` from an API error envelope, or `null` when the error carries
 * none (either not an envelope at all, or an ordinary prose-only error).
 * Lets a component branch on a STABLE machine identifier instead of
 * `.includes('some english substring')` matched against translatable prose
 * (task-i18n-stage2-task5 — see `ContractTab.tsx` / `UserDialog.tsx`, both
 * migrated off exactly that pattern by this function).
 */
export function getApiErrorCode(err: unknown): ApiErrorCode | null {
  return parseApiErrorEnvelope(err)?.code ?? null
}

/** A user write that IS saved, only its answer could not be built: refetch, and never say "not saved". */
export function isUserSavedViewUnavailable(err: unknown): boolean {
  return getApiErrorCode(err) === 'USER_SAVED_VIEW_UNAVAILABLE'
}

/**
 * Translates one envelope code through the Lingui catalog.
 *
 * Deliberately NOT `i18n._({ ...API_ERROR_MESSAGES[code], values: params })`
 * — `lingui extract`'s babel plugin (`@lingui/babel-plugin-extract-messages`)
 * treats EVERY `i18n._(<object>)` call as a message descriptor to extract
 * from, regardless of the `/* i18n *\/` comment convention, and crashes
 * (`Cannot read properties of undefined (reading 'name')`) on a
 * `SpreadElement` property — confirmed empirically running `pnpm i18n:extract`
 * against that form. Passing the id as its OWN (non-literal) expression
 * takes the extractor's other branch instead: `getTextFromExpression` on a
 * `MemberExpression` returns `undefined` (not a string/template literal),
 * so it skips the call cleanly. The `{ id: '' }.<CODE>` entries themselves
 * are still extracted — from `packages/shared/src/schemas/api-errors/`'s OWN `/* i18n *\/`-marked
 * object literals, which is where they belong; this call site only ever
 * looks one up by a code already in the registry, never defines a new one.
 */
export function translateApiError(
  code: ApiErrorCode,
  params: Record<string, string | number> | undefined,
): string {
  const descriptor = API_ERROR_MESSAGES[code]
  // `MessageOptions.message` is `message?: string` — under
  // `exactOptionalPropertyTypes`, an omitted key and an explicit `undefined`
  // are different types, so `{ message: descriptor.message }` (where
  // `descriptor.message` is `string | undefined`) does not type-check even
  // though every real registry entry sets it. Build the options object only
  // when there is something to put in it.
  // Stryker disable next-line ConditionalExpression: this ONE directive
  // silences BOTH mutants a ternary produces (forced-true, forced-false) —
  // Stryker groups by line+mutator, it cannot suppress one and not the
  // other. Reasoning per mutant, so a future reader can tell this was a
  // choice, not an oversight:
  //   - forced-true (`options` always `{ message: ... }`): survives on
  //     purpose. Reaching the `: undefined` branch needs a registry entry
  //     with no `message` — impossible through the public surface, since
  //     every `API_ERROR_MESSAGES[code]` descriptor sets one, an invariant
  //     `api-errors.spec.ts` pins for all eight codes ("every code has a
  //     message descriptor... message.length > 0"). No assertion here
  //     could distinguish this from a passing-by-construction test.
  //   - forced-false (`options` always `undefined`): NOT genuinely
  //     unobservable — verified by hand that `getApiErrorMessage` /
  //     `getUserFacingErrorMessage`'s envelope tests below fail against it
  //     (the empty-catalog `i18n.load('uk', {})` setup falls through to
  //     `id` instead of the Ukrainian text once `options.message` is gone).
  //     Suppressed only as an unavoidable side effect of sharing this line
  //     with the mutant above — the behavior stays covered by those tests,
  //     Stryker just no longer re-verifies it on every run.
  const options = descriptor.message !== undefined ? { message: descriptor.message } : undefined
  return i18n._(descriptor.id, params, options)
}

/**
 * task-i18n-stage4-task4. Runtime narrowing for a string read off the wire
 * (or off a shared validator's return value) against the registry's
 * compile-time union.
 */
function isZodErrorCode(value: unknown): value is ZodErrorCode {
  return (ZOD_ERROR_CODES as readonly unknown[]).includes(value)
}

/**
 * Translates one `ZOD_ERROR_MESSAGES` code through the Lingui catalog — same
 * pattern as `translateApiError` above (`options` built conditionally per
 * `exactOptionalPropertyTypes`; the non-object-literal `i18n._` call shape so
 * `lingui extract`'s babel plugin does not choke on this call site — see
 * `translateApiError`'s own comment for why).
 */
function translateZodError(code: ZodErrorCode): string {
  const descriptor = ZOD_ERROR_MESSAGES[code]
  // Same ternary, same exactOptionalPropertyTypes reason, same two-mutant
  // split as `translateApiError`'s own options object above — see that
  // function's comment for the full reasoning per mutant (forced-true:
  // unobservable, every `ZOD_ERROR_MESSAGES[code]` descriptor sets `message`,
  // pinned by `zod-errors.spec.ts`'s "every code has a message descriptor"
  // invariant; forced-false: genuinely observable, breaks the empty-catalog
  // fallback this file's own tests rely on).
  // Stryker disable next-line ConditionalExpression: this ONE directive silences both mutants a ternary produces — see translateApiError's identical comment above for the per-mutant reasoning
  const options = descriptor.message !== undefined ? { message: descriptor.message } : undefined
  return i18n._(descriptor.id, undefined, options)
}

/**
 * Translates a KNOWN registry code straight through the catalog — for a
 * caller that already has a literal `ZodErrorCode` in hand (typically a
 * fallback for a `translateZodMessage` that CAN be `undefined`, e.g.
 * `toast.error(translateZodMessage(x) ?? translateZodCode('VALIDATION_FAILED_FORM'))`).
 * Unlike `translateZodMessage`, the result is never `undefined` — the code
 * is a compile-time-checked member of `ZodErrorCode`, not a runtime-unknown
 * string, so there is no "not one of ours" branch to fall through (fix-round
 * 1, COPY-M-8/SR-M-1 — replaces the plain-Russian-literal fallbacks these
 * `toast.error` calls used to carry).
 */
export function translateZodCode(code: ZodErrorCode): string {
  return translateZodError(code)
}

/**
 * Translates a RAW Zod issue message for direct display, covering both
 * shapes that message can arrive in:
 *  - read off a FAILED backend response body;
 *  - returned DIRECTLY by a `@crm/shared` validator called CLIENT-SIDE for
 *    live, pre-submit validation — e.g. `transactionAmountError` in
 *    `PaySalaryDialog` — same `'zod.<CODE>'` convention, no HTTP round-trip
 *    involved at all, so `extractBackendMessage`'s envelope-parsing path
 *    never sees it.
 *
 * A message that is NOT one of our codes (an ordinary Zod built-in message,
 * or a not-yet-migrated schema's literal) passes through unchanged — the
 * SAME "migrated code vs. legacy prose" branch `ZodExceptionFilter` applies
 * server-side, kept in agreement on both sides by reading the same prefix
 * convention. Exported so every form that calls a shared validator directly
 * (not only ones that go through an HTTP response) gets translated text
 * instead of a raw `zod.<CODE>` string.
 *
 * Returns `undefined` (not `null`) for a null/undefined/absent input —
 * matches the field-validator return convention every caller of this
 * function actually needs (`@tanstack/react-form`'s `validators.onBlur`
 * requires `string | undefined`, never `null`). A caller that itself needs
 * `null` for "no error" (e.g. `transactionAmountError`'s own convention in
 * `PaySalaryDialog`) is unaffected — `??` treats `undefined` exactly like
 * `null`, and every render site already coerces with `?? undefined` besides.
 */
export function translateZodMessage(message: string | null | undefined): string | undefined {
  if (message === null || message === undefined) return undefined
  if (!message.startsWith('zod.')) return message
  const code = message.slice('zod.'.length)
  return isZodErrorCode(code) ? translateZodError(code) : message
}

/**
 * The localized text for an issue of a CLIENT-SIDE check, for a field error or a toast. Unlike
 * `translateZodMessage` it never lets Zod's own English text through: an issue without a code
 * gets the same text as it would from the API (`extractBackendMessage`).
 */
export function translateZodIssue(issue: Parameters<typeof zodIssueCode>[0] | undefined): string {
  return translateZodError((issue && zodIssueCode(issue)) ?? 'VALIDATION_FAILED_FORM')
}

/**
 * The localized text for what the BACKEND said, or `undefined` when it said
 * nothing this bundle can translate. Raw server prose is never returned
 * (backlog 413, owner decision): a body without a known code gets the caller's
 * own fallback or the status text. A server text a user needs therefore has to
 * carry a code from `@crm/shared`'s registries.
 *
 * Priority (highest first):
 * 1. The API error envelope (`apiError()`), translated by `code`.
 * 2. `response.data.errors[]` — the `ZodExceptionFilter` shape
 *    `{ statusCode, message, errors: [{ path, code?, message }] }`. An issue
 *    with a known code gives its own text; every other issue gives the general
 *    "check the fields" text. Repeats are dropped, the rest joined with "; ".
 * 3. `response.data.code` from the Zod registry — a `zodErrorBadRequest` body
 *    (`apps/api/src/common/zod-error-exception.ts`), which has no `errors[]`
 *    and whose code is not in `API_ERROR_CODES`.
 *
 * Exported for screens with their OWN fallback voice (`cascade-preview.ts`,
 * `use-archive.ts`).
 */
export function extractBackendMessage(err: unknown): string | undefined {
  if (err === null || typeof err !== 'object') return undefined

  const envelope = parseApiErrorEnvelope(err)
  if (envelope) return translateApiError(envelope.code, envelope.params)

  const response = (err as Record<string, unknown>)['response']
  if (response === null || typeof response !== 'object') return undefined
  const data = (response as Record<string, unknown>)['data']
  if (data === null || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>

  if (Array.isArray(d['errors'])) {
    const parts = (d['errors'] as unknown[])
      .filter((e): e is Record<string, unknown> => e !== null && typeof e === 'object')
      .map(({ code }) => translateZodError(isZodErrorCode(code) ? code : 'VALIDATION_FAILED_FORM'))
    if (parts.length > 0) return [...new Set(parts)].join('; ')
  }

  const topCode = d['code']
  return isZodErrorCode(topCode) ? translateZodError(topCode) : undefined
}

/**
 * Extracts a user-friendly error message from an unknown error value.
 *
 * Priority (highest first):
 * 1. `extractBackendMessage` (see above — the translated text of a known code).
 * 2. `err.message` — already the localized text for any request made through
 *    `api` (see the interceptor note below).
 * 3. `fallback` string.
 *
 * @example
 *   getApiErrorMessage(err)
 *   // "Проєкт уже заархівовано"
 */
export function getApiErrorMessage(
  err: unknown,
  fallback = i18n._(UNKNOWN_ERROR_FALLBACK),
): string {
  if (err === null || err === undefined) return fallback
  if (typeof err !== 'object') return fallback

  const backendMessage = extractBackendMessage(err)
  if (backendMessage !== undefined) return backendMessage

  // Generic axios .message (e.g. "Network Error"). Note: once
  // `api.interceptors.response` (axios.ts) runs, this is ALREADY the
  // humanized text from `getUserFacingErrorMessage` below — this branch only
  // sees the raw technical string for errors that never went through that
  // interceptor (e.g. hand-built objects in tests).
  const maybeAxios = err as Record<string, unknown>
  // An empty one says nothing: `new Error()` has it.
  if (typeof maybeAxios['message'] === 'string' && maybeAxios['message'] !== '') {
    return maybeAxios['message']
  }

  return fallback
}

// copy round 1 (COPY-L-1): one formula for "try again" across this whole
// toast channel — was a three-way split ("знову" here, "ще раз" on 429 and
// the fallbacks below, "заново" on `api-error.IMPERSONATION_ORIGIN_UNAVAILABLE`).
// "ще раз" everywhere; 401 also shortened to match.
const STATUS_MESSAGES: Readonly<Record<number, MessageDescriptor>> = {
  400: msg`Некоректний запит. Перевірте введені дані і спробуйте ще раз.`,
  401: msg`Потрібно увійти ще раз.`,
  403: msg`Недостатньо прав для цієї дії.`,
  404: msg`Запитувані дані не знайдено.`,
  409: msg`Конфлікт даних. Оновіть сторінку і спробуйте ще раз.`,
  413: msg`Файл занадто великий. Зменште його або виберіть інший.`,
  415: msg`Формат файлу не підтримується.`,
  // Канон 429 — тот же текст, что TosPdfPreview.tsx (Task 1, Step 5,
  // COPY-M-core-16) — grep там сверяет, что тексты не разошлись. Не трогать
  // здесь (COPY-L-1 круга 1) — единое правило точки для тостов решается
  // отдельной задачей.
  429: msg`Забагато запитів поспіль. Зачекайте трохи і спробуйте ще раз`,
}

const SERVER_ERROR_MESSAGE = msg`Помилка на нашій стороні. Ми вже знаємо про проблему. Спробуйте трохи пізніше.`
const NETWORK_ERROR_MESSAGE = msg`Немає зв’язку із сервером. Перевірте підключення до інтернету і спробуйте ще раз.`
// COPY-L-core-22: было ДВА разных текста последнего рубежа
// (getApiErrorMessage's default param 'Произошла ошибка' vs
// UNKNOWN_ERROR_FALLBACK 'Произошла ошибка. Попробуйте ещё раз.') —
// один и тот же текст в обоих местах теперь.
const UNKNOWN_ERROR_FALLBACK = msg`Сталася помилка. Спробуйте ще раз.`

function messageForStatus(status: number): string {
  const known = STATUS_MESSAGES[status]
  if (known !== undefined) return i18n._(known)
  if (status >= 500) return i18n._(SERVER_ERROR_MESSAGE)
  return i18n._(UNKNOWN_ERROR_FALLBACK)
}

/** True for anything axios itself threw (HTTP error OR network/timeout/cancel). */
function isAxiosErrorShape(err: unknown): boolean {
  return (
    err !== null &&
    typeof err === 'object' &&
    (err as Record<string, unknown>)['isAxiosError'] === true
  )
}

/**
 * Resolves the message to SHOW THE USER for an API/network failure.
 *
 * Priority: the translated text of a known code (`extractBackendMessage`) → our own translated text for the HTTP status code
 * → "no connection to the server" when the request never got a response at
 * all (offline, DNS, CORS, timeout) → a generic fallback for anything else.
 *
 * Deliberately NEVER returns axios's own generated `.message` (e.g.
 * "Request failed with status code 415", "Network Error") — that string is
 * English, technical, and meaningless to a non-technical user (see
 * `russian-language.md`'s successor rule — CRM product language is uk/en).
 * We don't invent a specific reason we don't actually know (task
 * fix/api-error-messages §3) — codes without a known canned message get the
 * honest, generic `UNKNOWN_ERROR_FALLBACK` / `SERVER_ERROR_MESSAGE`, never a
 * guessed cause.
 *
 * This is the single place that computes the user-facing text — called from
 * `axios.ts`'s response interceptor so every consumer that reads `err.message`
 * downstream (dozens of `toast.error(...${e.message})` call sites across the
 * app) gets it for free.
 *
 * @example
 *   getUserFacingErrorMessage({ response: { status: 415 } })
 *   // "Формат файлу не підтримується."
 *   getUserFacingErrorMessage({ isAxiosError: true, message: 'Network Error' })
 *   // "Немає зв’язку із сервером. Перевірте підключення до інтернету і спробуйте ще раз."
 */
export function getUserFacingErrorMessage(err: unknown): string {
  if (err instanceof OfflineError) return err.message
  const backendMessage = extractBackendMessage(err)
  if (backendMessage !== undefined) return backendMessage

  const status = getAxiosStatus(err)
  if (status !== undefined) return messageForStatus(status)

  if (isAxiosErrorShape(err)) return i18n._(NETWORK_ERROR_MESSAGE)

  return i18n._(UNKNOWN_ERROR_FALLBACK)
}

/**
 * No answer, or a server that failed after it may have written: neither «saved» nor «not saved».
 * A 4xx is an answer, and nothing was written.
 */
export function hasNoAnswer(error: unknown): boolean {
  if (error instanceof OfflineError || isUserSavedViewUnavailable(error)) return false
  const status = getAxiosStatus(error)
  return status === undefined || status >= 500
}

/** Nothing was sent, and nothing waits to be sent: there was no connection at the press. */
export class OfflineError extends Error {}

/** For a write that must not be sent later on its own (with `networkMode: 'always'`). */
export function assertOnline(): void {
  if (onlineManager.isOnline()) return
  throw new OfflineError(
    i18n._(msg`Немає з’єднання, нічого не надіслано. Спробуйте ще раз, коли воно з’явиться.`),
  )
}
