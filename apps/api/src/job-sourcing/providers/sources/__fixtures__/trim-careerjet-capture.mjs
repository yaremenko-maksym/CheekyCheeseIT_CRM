// Trims the 2026-12-26 Careerjet capture: JSON.parse, whole-record selection by position (a job
// carries no id), redaction inside string values, JSON.stringify, prettier. Never a byte cut.
//   node trim-careerjet-capture.mjs <raw>/careerjet.json careerjet/query-smoke.json 1 3 9
// The raw capture is NOT committed; its sha256 is in the provenance.
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as prettier from 'prettier'

const [src, out, ...positions] = process.argv.slice(2)
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
// A phone: optional +, then digit groups joined by space, dot, dash or parentheses, 9+ digits total.
const PHONE = /\+?\(?\d{1,4}\)?(?:[ .-]\(?\d{2,4}\)?){2,5}/g
// The opaque token of a tracking URL is issued to this publisher account, so it is replaced by a
// URL-safe placeholder that stays distinct per record.
const TRACKING = /^(https:\/\/jobviewtrack\.com\/v2\/)[A-Za-z0-9_-]+$/
const found = []
const scrub = (v) => {
  if (typeof v !== 'string') return v
  return v
    .replace(EMAIL, () => (found.push('email'), 'redacted@example.invalid'))
    .replace(PHONE, (m) => {
      if (m.replace(/\D/g, '').length < 9) return m
      found.push('phone')
      return '<PHONE_REDACTED>'
    })
}
const root = JSON.parse(readFileSync(src, 'utf8'))
const jobs = positions.map((p) => {
  const job = root.jobs[Number(p)]
  if (!job) throw new Error(`no record at ${p}`)
  if (!TRACKING.test(job.url)) throw new Error(`unexpected url shape at ${p}`)
  const clean = Object.fromEntries(
    Object.entries(job).map(([k, v]) => [k, k === 'url' ? v : scrub(v)]),
  )
  return { ...clean, url: job.url.replace(TRACKING, `$1CAREERJET_TRACKING_REDACTED_${p}`) }
})
// The pre-commit hook runs prettier over committed JSON, so `fileSha256` must hash prettier output.
const options = (await prettier.resolveConfig(fileURLToPath(import.meta.url))) ?? {}
writeFileSync(
  out,
  await prettier.format(`${JSON.stringify({ ...root, jobs }, null, 2)}\n`, {
    ...options,
    filepath: out,
  }),
)
console.log(JSON.stringify(found))
