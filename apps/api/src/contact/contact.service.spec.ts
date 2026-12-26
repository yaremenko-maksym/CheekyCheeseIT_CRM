/**
 * ContactService.submit() — unit tests for the public contact-form pipeline.
 *
 * Every dependency (DatabaseService, TurnstileService, ResendMailerService,
 * TelemetryErrorsService, ConfigService) is mocked so each branch (task AC2-5)
 * is exercised in isolation, deterministically, without a real Postgres/Resend
 * — mirrors `applications.service.spec.ts`'s harness pattern. Real-DB ADMIN
 * lookup + real-Turnstile-dummy-secret + rate-limit-429 coverage lives in
 * `contact.integration.spec.ts` (feedback_mocked_e2e_guards lesson: a mocked
 * spec alone cannot prove the real SQL `WHERE role = 'ADMIN'` or the real
 * ThrottlerGuard actually enforce the contract).
 */
import { HttpException, Logger } from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'
import { createI18n, renderMessage } from '@crm/shared'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { captureRejection } from '../common/testing/capture-rejection'
import type { Env } from '../config/env'
import type { DatabaseService } from '../database/database.service'
import type { TelemetryErrorsService } from '../telemetry/telemetry-errors.service'
import type { TurnstileService } from '../vacancies/turnstile.service'
import { CONTACT_EMAIL_MESSAGES } from './contact-email-messages'
import { ContactService } from './contact.service'
import type { ResendMailerService, SendEmailInput } from './resend-mailer.service'

const VALID_FIELDS = {
  name: 'Ivan Petrenko',
  email: 'ivan@example.com',
  message: 'We would like to discuss a new project with your team.',
  turnstileToken: 'tok-123',
}

interface Harness {
  svc: ContactService
  turnstile: { verify: ReturnType<typeof vi.fn> }
  mailer: { isConfigured: boolean; send: ReturnType<typeof vi.fn> }
  telemetry: { recordError: ReturnType<typeof vi.fn> }
  /** The recipient query's condition, as SQL. */
  recipientsWhere: () => { sql: string; params: unknown[] }
}

function makeHarness(
  opts: {
    turnstileValid?: boolean
    admins?: { email: string; locale: string | null }[]
    mailerConfigured?: boolean
    sendImpl?: (input: SendEmailInput) => Promise<void>
    publicEmail?: string
  } = {},
): Harness {
  const turnstile = { verify: vi.fn().mockResolvedValue(opts.turnstileValid ?? true) }
  const mailer = {
    isConfigured: opts.mailerConfigured ?? true,
    send: opts.sendImpl ? vi.fn(opts.sendImpl) : vi.fn().mockResolvedValue(undefined),
  }
  const telemetry = { recordError: vi.fn().mockResolvedValue(undefined) }
  const admins = opts.admins ?? [
    { email: 'admin1@cheekycheese.tech', locale: 'uk' },
    { email: 'admin2@cheekycheese.tech', locale: null },
  ]
  let where: SQL | undefined
  const db = {
    db: {
      // Like the real one, a row carries only the selected columns.
      select: (fields: Record<string, unknown>) => ({
        from: (_table: unknown) => ({
          where: async (pred: SQL) => {
            where = pred
            return admins.map((row) =>
              Object.fromEntries(Object.entries(row).filter(([column]) => column in fields)),
            )
          },
        }),
      }),
    },
  }
  const config = {
    get: (key: string) =>
      key === 'CONTACT_PUBLIC_EMAIL' ? (opts.publicEmail ?? 'hr@cheekycheese.tech') : undefined,
  }

  const svc = new ContactService(
    db as unknown as DatabaseService,
    turnstile as unknown as TurnstileService,
    mailer as unknown as ResendMailerService,
    telemetry as unknown as TelemetryErrorsService,
    config as unknown as ConfigService<Env, true>,
  )

  const recipientsWhere = () => {
    const { sql, params } = new PgDialect().sqlToQuery(where!)
    return { sql, params }
  }
  return { svc, turnstile, mailer, telemetry, recipientsWhere }
}

/** The status and the coded envelope the visitor's request is answered with. */
async function rejection(h: Harness): Promise<{ status: number; body: unknown }> {
  const err = await captureRejection(() => h.svc.submit(VALID_FIELDS, '1.2.3.4'))
  expect(err).toBeInstanceOf(HttpException)
  return { status: (err as HttpException).getStatus(), body: (err as HttpException).getResponse() }
}

const SEND_FAILED = {
  status: 502,
  body: {
    statusCode: 502,
    code: 'CONTACT_SEND_FAILED',
    params: { email: 'hr@cheekycheese.tech' },
    message: 'Your request was not sent. Email us at hr@cheekycheese.tech',
  },
}

describe('ContactService.submit()', () => {
  let h: Harness

  beforeEach(() => {
    h = makeHarness()
  })

  it('honeypot: non-empty website field mimics success WITHOUT touching turnstile/mailer', async () => {
    const result = await h.svc.submit(
      { ...VALID_FIELDS, website: 'http://spam.example' },
      '1.2.3.4',
    )
    expect(result).toEqual({ ok: true })
    expect(h.turnstile.verify).not.toHaveBeenCalled()
    expect(h.mailer.send).not.toHaveBeenCalled()
  })

  it('honeypot: empty website field proceeds normally', async () => {
    const result = await h.svc.submit({ ...VALID_FIELDS, website: '' }, '1.2.3.4')
    expect(result).toEqual({ ok: true })
    expect(h.turnstile.verify).toHaveBeenCalledTimes(1)
  })

  it('rejects a non-object body without throwing before the honeypot check', async () => {
    await expect(h.svc.submit('not-an-object', '1.2.3.4')).rejects.toThrow()
    expect(h.turnstile.verify).not.toHaveBeenCalled()
  })

  it('rejects invalid field shape (message too short) via Zod', async () => {
    await expect(h.svc.submit({ ...VALID_FIELDS, message: 'short' }, '1.2.3.4')).rejects.toThrow()
    expect(h.turnstile.verify).not.toHaveBeenCalled()
  })

  it('turnstile invalid → coded error (422, DISTINCT from Zod validation 400 — review round 1 MED-2), mailer never called', async () => {
    h = makeHarness({ turnstileValid: false })
    expect(await rejection(h)).toEqual({
      status: 422,
      body: {
        statusCode: 422,
        code: 'APPLICATION_TURNSTILE_FAILED',
        params: undefined,
        message: 'We could not confirm you are not a robot. Refresh the page and try again',
      },
    })
    expect(h.mailer.send).not.toHaveBeenCalled()
  })

  it('Resend not configured → coded 503 with the CONTACT_PUBLIC_EMAIL fallback', async () => {
    h = makeHarness({ mailerConfigured: false, publicEmail: 'hr@cheekycheese.tech' })
    expect(await rejection(h)).toEqual({
      status: 503,
      body: {
        statusCode: 503,
        code: 'CONTACT_FORM_UNAVAILABLE',
        params: { email: 'hr@cheekycheese.tech' },
        message: 'The form is temporarily unavailable. Email us at hr@cheekycheese.tech',
      },
    })
  })

  it('no ADMIN recipients → coded 502, logged, mailer never called', async () => {
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    try {
      h = makeHarness({ admins: [] })
      expect(await rejection(h)).toEqual(SEND_FAILED)
      expect(h.mailer.send).not.toHaveBeenCalled()
      expect(errorSpy.mock.calls).toEqual([
        ['submit(): no ADMIN recipients found in DB — cannot deliver contact request'],
      ])
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('happy path: sends once to every ADMIN email, reply_to = the visitor email', async () => {
    const result = await h.svc.submit(VALID_FIELDS, '1.2.3.4')
    expect(result).toEqual({ ok: true })
    expect(h.mailer.send).toHaveBeenCalledTimes(1)
    const input = h.mailer.send.mock.calls[0]![0] as SendEmailInput
    expect(input.to).toEqual(['admin1@cheekycheese.tech', 'admin2@cheekycheese.tech'])
    expect(input.replyTo).toBe('ivan@example.com')
    expect(input.subject).toContain('Ivan Petrenko')
    expect(input.text).toContain(VALID_FIELDS.message)
  })

  it('sends one letter per recipient locale, each in its own language, visitor text as typed', async () => {
    h = makeHarness({
      admins: [
        { email: 'uk@cheekycheese.tech', locale: 'uk' },
        { email: 'en@cheekycheese.tech', locale: 'en' },
        { email: 'none@cheekycheese.tech', locale: null },
      ],
    })
    await h.svc.submit({ ...VALID_FIELDS, company: 'Acme Inc' }, '1.2.3.4')
    const inputs = h.mailer.send.mock.calls.map(([input]) => input as SendEmailInput)
    expect(inputs).toEqual([
      {
        to: ['uk@cheekycheese.tech', 'none@cheekycheese.tech'],
        subject: 'Заявка з сайту — Ivan Petrenko, Acme Inc',
        text: `Ім’я: Ivan Petrenko\nКомпанія: Acme Inc\nEmail: ivan@example.com\n\n${VALID_FIELDS.message}`,
        html: `<p><strong>Ім’я:</strong> Ivan Petrenko</p>\n<p><strong>Компанія:</strong> Acme Inc</p>\n<p><strong>Email:</strong> ivan@example.com</p>\n<p><strong>Повідомлення:</strong></p>\n<p>${VALID_FIELDS.message}</p>`,
        replyTo: 'ivan@example.com',
      },
      {
        to: ['en@cheekycheese.tech'],
        subject: 'Website request — Ivan Petrenko, Acme Inc',
        text: `Name: Ivan Petrenko\nCompany: Acme Inc\nEmail: ivan@example.com\n\n${VALID_FIELDS.message}`,
        html: `<p><strong>Name:</strong> Ivan Petrenko</p>\n<p><strong>Company:</strong> Acme Inc</p>\n<p><strong>Email:</strong> ivan@example.com</p>\n<p><strong>Message:</strong></p>\n<p>${VALID_FIELDS.message}</p>`,
        replyTo: 'ivan@example.com',
      },
    ])
  })

  it.each([
    ['uk', "Заявка з сайту — O'Neil <b>", 'Ім’я', 'Повідомлення'],
    ['en', "Website request — O'Neil <b>", 'Name', 'Message'],
  ])(
    'the whole %s letter without a company: every visitor value escaped, line breaks kept',
    async (locale, subject, nameLabel, messageLabel) => {
      h = makeHarness({ admins: [{ email: 'admin@cheekycheese.tech', locale }] })
      await h.svc.submit(
        {
          ...VALID_FIELDS,
          name: "O'Neil <b>",
          email: "o'neil@example.com",
          message: 'First line <i>\nsecond line & more\n\nthe end',
        },
        '1.2.3.4',
      )
      expect(h.mailer.send.mock.calls).toEqual([
        [
          {
            to: ['admin@cheekycheese.tech'],
            subject,
            text: `${nameLabel}: O'Neil <b>\nEmail: o'neil@example.com\n\nFirst line <i>\nsecond line & more\n\nthe end`,
            html: `<p><strong>${nameLabel}:</strong> O&#39;Neil &lt;b&gt;</p>\n<p><strong>Email:</strong> o&#39;neil@example.com</p>\n<p><strong>${messageLabel}:</strong></p>\n<p>First line &lt;i&gt;<br />second line &amp; more<br /><br />the end</p>`,
            replyTo: "o'neil@example.com",
          },
        ],
      ])
    },
  )

  it('escapes the company name too', async () => {
    await h.svc.submit({ ...VALID_FIELDS, company: '<img src=x> & "Co"' }, '1.2.3.4')
    const input = h.mailer.send.mock.calls[0]![0] as SendEmailInput
    expect(input.html).toContain(
      '<p><strong>Компанія:</strong> &lt;img src=x&gt; &amp; &quot;Co&quot;</p>',
    )
    expect(input.html).not.toContain('<img')
  })

  // The catalog hides a wrong source text at run time; the source is what the next extract writes into it.
  it.each(Object.entries(CONTACT_EMAIL_MESSAGES))(
    'the source text of %s is its uk catalog entry',
    (_key, descriptor) => {
      const uk = createI18n('uk')
      const values = { name: 'Ivan', company: 'Acme' }
      expect(uk._('not.in.the.catalog', values, { message: descriptor.message })).toBe(
        renderMessage(uk, descriptor, values),
      )
    },
  )

  it('asks for active ADMIN users only, so an archived one gets no letter', async () => {
    await h.svc.submit(VALID_FIELDS, '1.2.3.4')
    expect(h.recipientsWhere()).toEqual({
      sql: '("users"."role" = $1 and "users"."archived_at" is null)',
      params: ['ADMIN'],
    })
  })

  describe('one letter per locale, and the provider refuses some', () => {
    const TWO_LOCALES = [
      { email: 'uk@cheekycheese.tech', locale: 'uk' },
      { email: 'en@cheekycheese.tech', locale: 'en' },
    ]
    /** The provider refuses the letters to these addresses. */
    const refusing = (...refused: string[]) =>
      makeHarness({
        admins: TWO_LOCALES,
        sendImpl: async ({ to }) => {
          if (refused.includes(to[0]!)) throw new Error(`Resend API HTTP 500: ${to[0]}`)
        },
      })
    const failure = (locale: string) => ({
      source: 'API',
      message: 'Contact form email delivery failed after retries',
      route: '/api/public/contact',
      meta: { reason: 'Resend API HTTP 500', locale },
    })

    it.each([
      ['uk', 'uk@cheekycheese.tech'],
      ['en', 'en@cheekycheese.tech'],
    ])(
      'the %s letter fails, the other is accepted → success, the failure is logged',
      async (locale, address) => {
        const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
        try {
          h = refusing(address)
          await expect(h.svc.submit(VALID_FIELDS, '1.2.3.4')).resolves.toEqual({ ok: true })
          expect(h.telemetry.recordError.mock.calls).toEqual([[failure(locale)]])
          expect(errorSpy.mock.calls).toEqual([
            [`submit(): the ${locale} letter was not delivered: Resend API HTTP 500`],
          ])
        } finally {
          errorSpy.mockRestore()
        }
      },
    )

    it('every letter fails → coded 502, one telemetry error per letter', async () => {
      h = refusing('uk@cheekycheese.tech', 'en@cheekycheese.tech')
      expect(await rejection(h)).toEqual(SEND_FAILED)
      expect(h.telemetry.recordError.mock.calls).toEqual([[failure('uk')], [failure('en')]])
    })

    it('a telemetry write that fails does not turn an accepted request into an error', async () => {
      h = refusing('uk@cheekycheese.tech')
      h.telemetry.recordError.mockRejectedValue(new Error('db down'))
      await expect(h.svc.submit(VALID_FIELDS, '1.2.3.4')).resolves.toEqual({ ok: true })
    })

    it('every letter fails and so does every telemetry write → still the coded 502', async () => {
      h = refusing('uk@cheekycheese.tech', 'en@cheekycheese.tech')
      h.telemetry.recordError.mockRejectedValue(new Error('db down'))
      expect(await rejection(h)).toEqual(SEND_FAILED)
    })
  })

  it('subject without a company has no trailing separator; braces in a name stay as typed', async () => {
    await h.svc.submit({ ...VALID_FIELDS, name: "O'Neil {company}" }, '1.2.3.4')
    const input = h.mailer.send.mock.calls[0]![0] as SendEmailInput
    expect(input.subject).toBe("Заявка з сайту — O'Neil {company}")
    expect(input.text).not.toContain('Компанія')
  })

  it('subject includes the company name when provided', async () => {
    await h.svc.submit({ ...VALID_FIELDS, company: 'Acme Inc' }, '1.2.3.4')
    const input = h.mailer.send.mock.calls[0]![0] as SendEmailInput
    expect(input.subject).toBe('Заявка з сайту — Ivan Petrenko, Acme Inc')
    expect(input.text).toContain('Компанія: Acme Inc')
    expect(input.html).toContain('Acme Inc')
  })

  it('sanitizes CRLF out of name/company/email before they reach subject/replyTo (header-injection defense)', async () => {
    // The injection primitive is the literal CR/LF character starting a NEW
    // header line — "Bcc:" as plain text on the SAME line is harmless (no
    // mail client interprets it as a header once the newline is gone), so
    // this asserts the actual security property (no raw CR/LF reaches the
    // header-adjacent fields), not that the word "Bcc" itself disappears.
    await h.svc.submit(
      {
        ...VALID_FIELDS,
        name: 'Ivan\r\nBcc: attacker@evil.example',
        company: 'Acme\nInc',
        email: 'ivan@example.com', // Zod .email() rejects a literal CRLF-embedded address anyway
      },
      '1.2.3.4',
    )
    const input = h.mailer.send.mock.calls[0]![0] as SendEmailInput
    // `subject`/`replyTo` are single-value fields — no legitimate `\n` at
    // all, so a bare no-CRLF assertion is exact here.
    expect(input.subject).not.toMatch(/[\r\n]/)
    expect(input.replyTo).not.toMatch(/[\r\n]/)
    // `html` legitimately joins several `<p>` lines with `\n` (this
    // service's OWN template, not user input) — so instead of asserting
    // "no \n anywhere", assert the name line itself is a SINGLE line: the
    // raw CRLF the visitor submitted is gone (collapsed to a space), "Bcc:"
    // surviving as ordinary text on ONE line is expected and not itself
    // dangerous (the injection primitive is the newline, not the substring).
    const nameLine = input.html.split('\n').find((line) => line.includes('Ivan'))
    expect(nameLine).toContain('Ivan Bcc: attacker@evil.example')
    expect(nameLine).not.toMatch(/[\r\n]/)
  })

  it('escapes HTML in the message body so it cannot inject markup into the ADMIN mail client', async () => {
    await h.svc.submit(
      { ...VALID_FIELDS, message: 'Hello <script>alert(1)</script> "quoted" & stuff' },
      '1.2.3.4',
    )
    const input = h.mailer.send.mock.calls[0]![0] as SendEmailInput
    expect(input.html).not.toContain('<script>')
    expect(input.html).toContain('&lt;script&gt;')
    expect(input.html).toContain('&quot;quoted&quot;')
    expect(input.html).toContain('&amp;')
    // The plain-text body is untouched (no HTML-escaping needed there).
    expect(input.text).toContain('<script>alert(1)</script>')
  })

  it('retries once on a transient send failure, then succeeds', async () => {
    let calls = 0
    h = makeHarness({
      sendImpl: async () => {
        calls++
        if (calls === 1) throw new Error('Resend API HTTP 500')
      },
    })
    const result = await h.svc.submit(VALID_FIELDS, '1.2.3.4')
    expect(result).toEqual({ ok: true })
    expect(h.mailer.send).toHaveBeenCalledTimes(2)
    expect(h.telemetry.recordError).not.toHaveBeenCalled()
  })

  it('exhausts retries → coded 502 + logs a telemetry error (no PII)', async () => {
    h = makeHarness({
      sendImpl: async () => {
        throw new Error('Resend API HTTP 500: boom')
      },
    })
    expect(await rejection(h)).toEqual(SEND_FAILED)
    expect(h.mailer.send).toHaveBeenCalledTimes(2)
    expect(h.telemetry.recordError).toHaveBeenCalledTimes(1)
    const call = h.telemetry.recordError.mock.calls[0]![0]
    expect(call.source).toBe('API')
    expect(call.route).toBe('/api/public/contact')
    expect(JSON.stringify(call)).not.toContain(VALID_FIELDS.email)
    expect(JSON.stringify(call)).not.toContain(VALID_FIELDS.name)
  })

  it('keeps the provider body snippet out of both the attempt log and telemetry', async () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    try {
      h = makeHarness({
        sendImpl: async () => {
          throw new Error('Resend API HTTP 422: {"message":"Invalid `to`: rejected@example.com"}')
        },
      })
      expect(await rejection(h)).toEqual(SEND_FAILED)

      expect(warnSpy.mock.calls.map(([message]) => message)).toEqual([
        'submit(): Resend send attempt 1/2 failed: Resend API HTTP 422',
        'submit(): Resend send attempt 2/2 failed: Resend API HTTP 422',
      ])
      expect(h.telemetry.recordError.mock.calls[0]![0].meta).toEqual({
        reason: 'Resend API HTTP 422',
        locale: 'uk',
      })
    } finally {
      warnSpy.mockRestore()
    }
  })
})
