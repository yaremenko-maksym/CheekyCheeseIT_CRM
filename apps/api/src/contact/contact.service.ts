/**
 * ContactService — task-landing-contact-and-hiring-strip.
 *
 * Owns the public, unauthenticated "Start a project" contact-form pipeline
 * (`POST /api/public/contact`, owner decision §1-2 in the task file). Fail-
 * fast order — mirrors `ApplicationsService.apply`'s documented pipeline:
 * rate-limit is enforced at the controller (`@RelaxableThrottle`, not here)
 * → honeypot → Zod field validation (400, via `ZodExceptionFilter`) →
 * Turnstile (422 — see review round 1 MED-2 below) → Resend-configured
 * check (503) → active ADMIN recipient lookup → sanitize → send (with retry) →
 * telemetry log for a letter that failed, 502 when no letter was accepted.
 *
 * The submitted request is NEVER persisted to the database (owner decision
 * #2) — this service's only durable side effect is a `telemetry_errors` row
 * on a delivery failure (via `TelemetryErrorsService`), so an assistant can
 * notice repeated failures; the submission content itself only ever reaches
 * the outgoing email.
 *
 * Security-critical (this endpoint sends real email — see task file
 * "Special attention"):
 *   - `stripCrlf` (now `common/strip-crlf.ts` — the notification mailer needs
 *     the same control, see SR-M-1 on PR #673) removes `\r`/`\n` from every
 *     value that lands in an email HEADER-adjacent field (`subject`, the visible `name`/`company`/`email`
 *     lines, and `replyTo`) — defense against header-injection even though
 *     Resend's API is JSON (not raw SMTP), because unsanitized `\r\n` inside
 *     a JSON string value would still let a submitter smuggle extra header-
 *     looking lines into however Resend's backend composes the raw message.
 *   - `escapeHtml` escapes every user-controlled value embedded in the HTML
 *     body — the visitor's own `message` free text is the highest-risk
 *     field (arbitrary length, arbitrary content) and is ALWAYS run through
 *     it before interpolation, so it can never inject markup into an
 *     ADMIN's mail client.
 */
import { HttpStatus, Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import {
  contactRequestSchema,
  createI18n,
  LOCALES,
  renderMessage,
  resolveLocale,
  type Locale,
} from '@crm/shared'
import { activeAdminWhere } from '../common/active-admins'
import { apiError } from '../common/api-error'
import { escapeHtml } from '../common/escape-html'
import { stripCrlf } from '../common/strip-crlf'
import type { Env } from '../config/env'
import { DatabaseService } from '../database/database.service'
import { users } from '../database/schema'
import { TelemetryErrorsService } from '../telemetry/telemetry-errors.service'
import { TurnstileService } from '../vacancies/turnstile.service'
import { CONTACT_EMAIL_MESSAGES as M } from './contact-email-messages'
import { sendWithRetry } from './mailer-retry.util'
import { ResendMailerService, type SendEmailInput } from './resend-mailer.service'

@Injectable()
export class ContactService {
  private readonly logger = new Logger(ContactService.name)
  private readonly publicEmail: string

  constructor(
    private readonly db: DatabaseService,
    private readonly turnstile: TurnstileService,
    private readonly mailer: ResendMailerService,
    private readonly telemetry: TelemetryErrorsService,
    config: ConfigService<Env, true>,
  ) {
    this.publicEmail = config.get('CONTACT_PUBLIC_EMAIL', { infer: true })
  }

  /**
   * @param rawFields the parsed JSON request body, still `unknown` shape —
   *   the honeypot MUST be read from this raw value before
   *   `contactRequestSchema.parse()` (see the honeypot comment below), same
   *   ordering constraint as `ApplicationsService.apply`.
   * @param remoteIp `req.ip` — passed straight through to Turnstile's
   *   `remoteip` verification param, never logged.
   */
  async submit(rawFields: unknown, remoteIp: string | undefined): Promise<{ ok: true }> {
    const raw =
      rawFields !== null && typeof rawFields === 'object'
        ? (rawFields as Record<string, unknown>)
        : {}

    // ---- 1. Honeypot — raw check BEFORE schema validation ----
    // A bot that fills the honeypot gets a fake success so it never learns
    // which check tripped it (mirrors ApplicationsService.apply §1).
    const honeypot = raw['website']
    if (typeof honeypot === 'string' && honeypot.length > 0) {
      this.logger.warn('submit(): honeypot field non-empty — mimicking success')
      return { ok: true }
    }

    // ---- 2. Validate ----
    const fields = contactRequestSchema.parse(rawFields)

    // ---- 3. Turnstile ----
    // review round 1 MED-2: a DISTINCT status (422, not the 400 Zod field-
    // validation uses via ZodExceptionFilter) — the frontend maps status ->
    // errorKind (`lib/api.ts` contactErrorKindForStatus), and a failed/
    // expired captcha check is a completely different situation for the
    // visitor than a malformed field ("your fields are fine, the anti-bot
    // check itself needs a retry" vs "fix this field").
    const turnstileOk = await this.turnstile.verify(fields.turnstileToken, remoteIp)
    if (!turnstileOk) {
      throw apiError('APPLICATION_TURNSTILE_FAILED', HttpStatus.UNPROCESSABLE_ENTITY)
    }

    // ---- 4. RESEND_API_KEY not provisioned yet — graceful degrade ----
    if (!this.mailer.isConfigured) {
      throw apiError('CONTACT_FORM_UNAVAILABLE', HttpStatus.SERVICE_UNAVAILABLE, {
        email: this.publicEmail,
      })
    }

    // ---- 5. Recipients: every active ADMIN user ----
    const admins = await this.db.db
      .select({ email: users.email, locale: users.locale })
      .from(users)
      .where(activeAdminWhere())
    if (admins.length === 0) {
      this.logger.error(
        'submit(): no ADMIN recipients found in DB — cannot deliver contact request',
      )
      throw apiError('CONTACT_SEND_FAILED', HttpStatus.BAD_GATEWAY, { email: this.publicEmail })
    }

    // ---- 6. Sanitize + compose (see module doc security notes) ----
    const name = stripCrlf(fields.name)
    const company = fields.company ? stripCrlf(fields.company) : undefined
    const email = stripCrlf(fields.email)
    const letters = LOCALES.map((locale) => ({
      locale,
      input: {
        to: admins.filter((a) => resolveLocale([a.locale]) === locale).map((a) => a.email),
        ...this.compose(locale, { name, company, email, message: fields.message }),
        replyTo: email,
      },
    })).filter(({ input }) => input.to.length > 0)

    // ---- 7. Send (with retry), one letter per recipient locale ----
    // One accepted letter is a delivered request: a 502 would make the visitor send it again.
    // A send that rejects (its telemetry write failed) counts as not delivered.
    const delivered = await Promise.all(
      letters.map(({ locale, input }) => this.sendWithRetry(locale, input).catch(() => undefined)),
    )
    if (!delivered.some(Boolean)) {
      throw apiError('CONTACT_SEND_FAILED', HttpStatus.BAD_GATEWAY, { email: this.publicEmail })
    }

    return { ok: true }
  }

  /** The letter in the recipients' locale; the visitor's own values stay as typed. */
  private compose(
    locale: Locale,
    visitor: { name: string; company: string | undefined; email: string; message: string },
  ): Pick<SendEmailInput, 'subject' | 'text' | 'html'> {
    const i18n = createI18n(locale)
    const { name, company, email, message } = visitor
    const nameLabel = renderMessage(i18n, M.nameLabel)
    const companyLabel = renderMessage(i18n, M.companyLabel)
    const messageLabel = renderMessage(i18n, M.messageLabel)
    const subject = stripCrlf(
      company
        ? renderMessage(i18n, M.subjectWithCompany, { name, company })
        : renderMessage(i18n, M.subject, { name }),
    )

    const text = [
      `${nameLabel}: ${name}`,
      company ? `${companyLabel}: ${company}` : null,
      `Email: ${email}`,
      '',
      message,
    ]
      .filter((line): line is string => line !== null)
      .join('\n')

    const html = [
      `<p><strong>${escapeHtml(nameLabel)}:</strong> ${escapeHtml(name)}</p>`,
      company ? `<p><strong>${escapeHtml(companyLabel)}:</strong> ${escapeHtml(company)}</p>` : '',
      `<p><strong>Email:</strong> ${escapeHtml(email)}</p>`,
      `<p><strong>${escapeHtml(messageLabel)}:</strong></p>`,
      `<p>${escapeHtml(message).replace(/\n/g, '<br />')}</p>`,
    ]
      .filter(Boolean)
      .join('\n')

    return { subject, text, html }
  }

  /**
   * The shared retry loop (`sendWithRetry` in `./mailer-retry.util`); true once the
   * provider accepted the letter. On total failure: log via `TelemetryErrorsService`
   * (so a repeated-delivery-failure shows up in the telemetry digest an assistant
   * reads — task §Retry).
   */
  private async sendWithRetry(locale: Locale, input: SendEmailInput): Promise<boolean> {
    const failureReason = await sendWithRetry(
      () => this.mailer.send(input),
      this.logger,
      'submit()',
    )
    if (failureReason === null) return true

    // PII note: never log the visitor's name/email/message — only the letter's locale,
    // the body-free failure reason from `safeErrorReason` and the fixed route string.
    this.logger.error(`submit(): the ${locale} letter was not delivered: ${failureReason}`)
    await this.telemetry.recordError({
      source: 'API',
      message: 'Contact form email delivery failed after retries',
      route: '/api/public/contact',
      meta: { reason: failureReason, locale },
    })
    return false
  }
}
