/**
 * Escapes text that goes into the HTML of an email.
 *
 * It used to exist as two character-for-character identical copies: in
 * `ContactService` (the message from a visitor of the form) and in
 * `PersonalEmailInviteMailerService` (a name typed by an admin). Position 7a added a
 * third consumer (notification emails), and a third copy would have made divergence a
 * matter of time: it is enough for one of them to forget the apostrophe once, and only
 * the recipient's email client would know.
 *
 * The order of replacements matters: `&` goes FIRST, otherwise the `&lt;` already
 * inserted is escaped again and the reader sees `&amp;lt;`.
 */
declare const escapedHtmlBrand: unique symbol

/**
 * A string that is safe to insert into the HTML of an email with no further
 * escaping — either because it went through `escapeHtml`, or because the author
 * explicitly vouched for it through `trustedHtml`.
 *
 * It replaces a plain `string` in `EmailBlock.html` / `EmailLayoutInput.footer`
 * (SR-L-8, security-review PR #673 round 2): before that change the helper took a raw
 * string, and a slip by a third caller (a forgotten `escapeHtml` on user data) would
 * have been silent — the compiler did not see it, and the recipient's email client
 * would have been the first to. The brand turns "forgot to escape" into a type error
 * instead of an incident.
 */
export type EscapedHtml = string & { readonly [escapedHtmlBrand]: true }

export function escapeHtml(value: string): EscapedHtml {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;') as EscapedHtml
}

/**
 * Marks a string as already safe for HTML — WITHOUT running it through
 * `escapeHtml`.
 *
 * Only for literal markup that a developer writes in the code of the email itself
 * (the button, the `<strong>` in the invite's disclaimer, static body lines) — NEVER
 * for a string that came from a request, from the database or from a substitution of
 * user data: `escapeHtml` exists for those, and since this change the compiler no
 * longer lets its omission pass silently (SR-L-8).
 */
export function trustedHtml(value: string): EscapedHtml {
  return value as EscapedHtml
}

/**
 * A sentence with one emphasized phrase: `phrase` is wrapped in `<strong>` at its
 * FIRST occurrence, and both the text around it and the phrase itself are escaped
 * (`escapeHtml`) — only this helper adds markup.
 *
 * Why this and not "two catalog messages on either side of the tag": word order
 * differs between uk and en, and a sentence cut into fragments would fix one order for
 * both languages. Here the sentence is rendered whole, and the phrase is a known
 * catalog message, so finding it in the finished string is deterministic.
 *
 * If the phrase is not found (or is empty), the result is the escaped sentence without
 * the tag and without an exception: an email with an unemphasized disclaimer is better
 * than an email that was not sent.
 */
export function emphasize(sentence: string, phrase: string): EscapedHtml {
  const at = phrase === '' ? -1 : sentence.indexOf(phrase)
  if (at === -1) return escapeHtml(sentence)
  const before = escapeHtml(sentence.slice(0, at))
  const middle = escapeHtml(phrase)
  const after = escapeHtml(sentence.slice(at + phrase.length))
  return trustedHtml(`${before}<strong>${middle}</strong>${after}`)
}
