/**
 * Retry helpers shared by the Resend-backed mailers.
 *
 * Before extraction `PersonalEmailInviteMailerService` held private copies of
 * both helpers, `ContactService` of `sleep` only, and `NotificationEmailCron` of
 * `safeErrorReason` only. The contact form logged the raw provider message and
 * now adopts `safeErrorReason` too, so the PII rule below has exactly one
 * implementation to audit. The send-attempt loop itself (`sendWithRetry`)
 * lives here for the same reason: `ContactService` and
 * `PersonalEmailInviteMailerService` used to hold two hand-synced copies of it.
 */

/** "2 attempts with backoff" (contact task §Retry) — first send + ONE retry. */
export const MAX_SEND_ATTEMPTS = 2
/** Backoff before the single retry attempt. */
export const RETRY_BACKOFF_MS = 500

/** Backoff between send attempts: resolve after `ms` milliseconds. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * The reason for failure WITHOUT the provider's response body.
 *
 * `ResendMailerService.send` throws an `Error` with the text `Resend API HTTP
 * <status>: <piece of body>`, and for a rejected address this piece quotes the address itself —
 * that is, exactly the data this project keeps out of logs, telemetry and
 * `last_error` columns. We keep the status (it shows "bad request" versus "provider
 * is down"); in other cases — the error class name.
 *
 * Never returns anything from `.message` itself beyond the extracted status.
 * Shared by notification mail, personal-email invites, and the contact form
 * (LOW-3, security-review PR #623).
 */
export function safeErrorReason(err: unknown): string {
  if (err instanceof Error) {
    const statusMatch = /^Resend API HTTP (\d+)/.exec(err.message)
    if (statusMatch) return `Resend API HTTP ${statusMatch[1]}`
    return err.constructor.name
  }
  return 'unknown'
}

/**
 * Calls `send` up to `MAX_SEND_ATTEMPTS` times with `RETRY_BACKOFF_MS` between
 * attempts, logging every failed attempt as `<label>: Resend send attempt
 * n/N failed: <safeErrorReason>`.
 *
 * Returns `null` once a send succeeds, otherwise the body-free reason of the
 * last failure. What a total failure means (throw 502, or record and return
 * `false`) stays with each caller.
 */
export async function sendWithRetry(
  send: () => Promise<void>,
  logger: { warn(message: string): void },
  label: string,
): Promise<string | null> {
  let lastReason: string | null = null
  for (let attempt = 1; attempt <= MAX_SEND_ATTEMPTS; attempt++) {
    try {
      await send()
      return null
    } catch (err) {
      lastReason = safeErrorReason(err)
      logger.warn(
        `${label}: Resend send attempt ${attempt}/${MAX_SEND_ATTEMPTS} failed: ${lastReason}`,
      )
      if (attempt < MAX_SEND_ATTEMPTS) {
        await sleep(RETRY_BACKOFF_MS)
      }
    }
  }
  return lastReason
}
