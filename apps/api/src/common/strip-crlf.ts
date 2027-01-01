/**
 * Removes line breaks from a value that goes into an email HEADER.
 *
 * Moved out of `contact.service.ts` (where this control appeared first, with its
 * reasoning) into a shared module when a second sender needed it — the notification
 * emails (SR-M-1, security-review PR #673 round 1). It sits next to `escape-html.ts`
 * for the same reason: a control that everyone who sends email must inherit cannot
 * live as a private function of one service.
 *
 * **Why, if Resend takes JSON and not raw SMTP.** The provider assembles the MIME
 * itself, and we do not claim to prove an injection through its API. But `\r\n` inside
 * a JSON string is exactly what a header is assembled from on the other side, and
 * slipping in an extra line that looks like a header is cheaper than proving that it
 * cannot be done. The wording in `contact.service.ts`, verbatim: «defense against
 * header-injection even though Resend's API is JSON (not raw SMTP)».
 *
 * Applied to `subject` and `reply_to` — and NOT to the email body: a line break is
 * legitimate there (the text version is made of them) and harmless.
 *
 * Collapses consecutive line breaks into ONE space and trims the edges: a subject
 * glued into "Project  Bcc: …" would read as a subject with a double space, not as a
 * header.
 */
export function stripCrlf(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}
