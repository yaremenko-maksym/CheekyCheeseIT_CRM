// Trims the 2026-11-29 keyed captures: JSON.parse, whole-record selection, regex redaction of
// e-mail addresses and separator-bearing phone numbers inside string values, JSON.stringify,
// prettier. Never a byte cut. Run from this directory, once per source:
//   node trim-captures-2026-11-29.mjs <raw>/web3career.json web3career/api-v1-smoke.json web3 156564 156563 156556
//   node trim-captures-2026-11-29.mjs <raw>/findwork.json findwork/jobs-smoke.json findwork Mr2AxEM nY7lwqM np25gxM
//   node trim-captures-2026-11-29.mjs <raw>/adzuna.json adzuna/search-smoke.json adzuna 5982654388 5982540539 5982533188
// The raw captures are NOT committed; their sha256 (the file as handed over) is in each provenance.
// The Adzuna `utm_source=<ADZUNA_APP_ID>` placeholder was already in the handed-over capture.
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as prettier from 'prettier'

const [src, out, kind, ...ids] = process.argv.slice(2)
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
// A phone: optional +, then digit groups joined by space, dot, dash or parentheses, 9+ digits total.
const PHONE = /\+?\(?\d{1,4}\)?(?:[ .-]\(?\d{2,4}\)?){2,5}/g
// The Web3.career referral suffix after `__` in `/r/<job>__<ref>` is the same on every job of the
// account, so it is treated as account-tied and replaced, whatever its value, by a URL-safe
// placeholder (angle brackets would reach the observation percent-encoded).
const WEB3_REF = /(web3\.career\/r\/[A-Za-z0-9]+)__[A-Za-z0-9_-]+/g
const found = []
const scrub = (v) => {
  if (typeof v === 'string') {
    let s = v.replace(EMAIL, (m) => (found.push(['email', m]), 'redacted@example.invalid'))
    s = s.replace(PHONE, (m) => {
      if (m.replace(/\D/g, '').length < 9) return m
      found.push(['phone', m])
      return '<PHONE_REDACTED>'
    })
    if (kind === 'web3') s = s.replace(WEB3_REF, '$1__WEB3CAREER_REF_REDACTED')
    return s
  }
  if (Array.isArray(v)) return v.map(scrub)
  if (v && typeof v === 'object')
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x)]))
  return v
}
const root = JSON.parse(readFileSync(src, 'utf8'))
const pick = (arr) =>
  ids.map((id) => {
    const r = arr.find((x) => String(x.id) === id)
    if (!r) throw new Error(`no record ${id}`)
    return r
  })
let trimmed
if (kind === 'web3') trimmed = root.map((el) => (Array.isArray(el) ? pick(el) : el))
else trimmed = { ...root, results: pick(root.results) }
if (kind === 'adzuna') {
  // `adref` is a signed (JWT-shaped) reference the adapter never reads: replaced by a placeholder.
  trimmed.results = trimmed.results.map((r) =>
    'adref' in r ? { ...r, adref: '<ADZUNA_ADREF_REDACTED>' } : r,
  )
}
trimmed = scrub(trimmed)
// The pre-commit hook runs prettier over committed JSON, so `fileSha256` must hash prettier output.
// The repo config, wherever `out` points.
const options = (await prettier.resolveConfig(fileURLToPath(import.meta.url))) ?? {}
writeFileSync(
  out,
  await prettier.format(`${JSON.stringify(trimmed, null, 2)}\n`, { ...options, filepath: out }),
)
console.log(JSON.stringify(found.map(([k]) => k)))
