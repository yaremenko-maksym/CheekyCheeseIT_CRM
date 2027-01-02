/**
 * The frame of an outgoing email — one frame for every email the CRM sends.
 *
 * Spec §12 ("Email clients are not browsers"): tables instead of blocks, inline
 * styles instead of classes, a `viewport` meta and `max-width:480px`, because people
 * read email on a phone, where a fixed width causes horizontal scrolling. None of
 * this can be checked without sending an email, so the markup lives in ONE place and
 * is pinned by verbatim snapshots at both callers.
 *
 * **Why a shared module and not a copy.** The personal-email invite
 * (`personal-email-invite-mailer.service.ts`) and the notification emails
 * (`notification-email-copy.ts`) built the same table in two copies (SPEC-M-2,
 * spec-review PR #673 round 1: the task required "move the email frame into a shared
 * helper and reuse it, do not copy it"). The cost of a copy is not the extra lines.
 * "Our emails look like they come from one sender" is the property §12 builds
 * deliverability on, and with two copies it would hold only while both files were
 * edited in sync.
 *
 * **Escaping is the caller's job, and this is deliberate.** The helper takes the
 * paragraph as ready HTML: the invite needs a `<strong>` inside its last line, and
 * the notification emails need `escapeHtml` on every substitution. A helper that did
 * the escaping itself would make the first impossible; a helper that takes ready HTML
 * leaves the decision where it is known what is being substituted. Both callers are
 * covered by a test that substitutes a `<script>`.
 *
 * **The slot takes `EscapedHtml`, not a raw `string` (SR-L-8, security-review
 * PR #673 round 2).** Before that change `html: string` accepted anything, and a
 * third caller that forgot `escapeHtml` on user data would have learned about it only
 * from the recipient's email client. `EscapedHtml` is a brand: it comes either from
 * `escapeHtml(value)` (data) or from `trustedHtml(value)` (literal markup written by
 * a developer — the button, the `<strong>` in the disclaimer). A bare string in place
 * of `html`/`footer` no longer compiles.
 */
import type { Locale } from '@crm/shared'
import { escapeHtml, type EscapedHtml } from './escape-html'

/** An email paragraph and the gap BELOW it, in pixels. */
export interface EmailBlock {
  /**
   * HTML of the line that is already safe: `escapeHtml` for data, `trustedHtml` for
   * literal markup (see the file header).
   */
  html: EscapedHtml
  spaceAfter: number
}

export interface EmailLayoutInput {
  /** Paragraphs BEFORE the button, top to bottom. */
  blocks: readonly EmailBlock[]
  /** The only button of the email — §11: "One button per email". */
  button: { href: string; label: string }
  /**
   * A paragraph AFTER the button, with a gap above it. The invite needs it (the
   * "if you received this email by mistake…" disclaimer); notification emails have none.
   */
  footer?: EscapedHtml
  /**
   * The email's language — the value of the `<html lang>` attribute (a locale code, not
   * text). Required and without a default: a caller that forgot the recipient's locale
   * must fail typecheck, not send an email with the wrong `lang`.
   */
  lang: Locale
}

function paragraph(html: string, margin: string): string {
  return `              <p style="margin:${margin};font-size:16px;line-height:24px;color:#18181b;">
                ${html}
              </p>`
}

/**
 * Build the whole email.
 *
 * `href` and the button label are escaped HERE. Unlike paragraphs, they never contain
 * markup by definition, and the address comes from data (a link to the subject) and
 * goes into an attribute, where a quote breaks the markup.
 */
export function renderEmailLayout(input: EmailLayoutInput): string {
  const paragraphs = input.blocks
    .map((b) => paragraph(b.html, `0 0 ${b.spaceAfter}px 0`))
    .join('\n')
  const footer = input.footer === undefined ? '' : `\n${paragraph(input.footer, '24px 0 0 0')}`

  return `<!DOCTYPE html>
<html lang="${input.lang}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
</head>
<body style="margin:0;padding:0;background-color:#f4f4f5;font-family:Arial,Helvetica,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f4f5;padding:32px 0;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background-color:#ffffff;border-radius:8px;overflow:hidden;">
          <tr>
            <td style="padding:32px 32px 24px 32px;">
${paragraphs}
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="border-radius:6px;background-color:#18181b;">
                    <a href="${escapeHtml(input.button.href)}" style="display:inline-block;padding:12px 24px;font-size:15px;color:#ffffff;text-decoration:none;font-weight:bold;">${escapeHtml(input.button.label)}</a>
                  </td>
                </tr>
              </table>${footer}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`
}
