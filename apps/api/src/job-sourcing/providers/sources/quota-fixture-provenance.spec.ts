import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isIPv6 } from 'node:net'
import { describe, expect, it } from 'vitest'
import { readProvenance } from '../../../test/fixture-provenance'

/**
 * The provenance contract (`phase3-common.md`) for the Task 3.5b fixtures. Separate from
 * `fixture-provenance.spec.ts` because that one belongs to Task 3.1 and asserts "200 and a raw hash
 * different from the file's" for every fixture it lists. Task 3.7 builds the manifest from these
 * files, so the shape is a contract. The keyed sources' hand-written unit examples were replaced by
 * the captures of the owner's controlled smoke (2026-11-16); the edge cases those examples held now
 * live, built, in each provider's own spec.
 */

const ROOT = join(__dirname, '__fixtures__')
const SHA256_OF_NOTHING = createHash('sha256').update('').digest('hex')
const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

const read = (provider: string, name: string, ext: string) =>
  readFileSync(join(ROOT, provider, `${name}${ext}`))
// Item 321: the shared loose schema/reader; the ISO-ms rule this suite used to bake into its own
// copy is kept as an assertion on top of it.
const provenance = (provider: string, name: string) => {
  const p = readProvenance(provider, `${name}.provenance.json`)
  expect(p.fetchedAt).toMatch(ISO_MS)
  expect(p.termsCheckedAt).toMatch(ISO_MS)
  return p
}
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

/** provider, fixture name, the Date header of the response (the provenance `fetchedAt`). */
const KEYED_CAPTURES = [
  ['jooble', 'search-smoke', '2026-11-16T21:55:10.000Z'],
  ['jsearch', 'search-v2-smoke', '2026-11-16T21:55:13.000Z'],
  ['reed', 'search-smoke', '2026-11-16T21:55:13.000Z'],
  ['theirstack', 'jobs-search-smoke', '2026-11-16T21:55:16.000Z'],
] as const

describe('the smoke captures of the keyed sources (run 43964860057)', () => {
  it.each(KEYED_CAPTURES)(
    '%s/%s: exact shape, hash of the committed bytes, a 200 really received',
    (provider, name, fetchedAt) => {
      const p = provenance(provider, name)
      expect(sha(read(provider, name, '.json'))).toBe(p.fileSha256)
      expect(p.httpStatus).toBe(200)
      expect(p.fetchedAt).toBe(fetchedAt)
      // A trimmed capture is not the bytes received, and neither is a hash of nothing.
      expect(p.rawSha256).not.toBe(p.fileSha256)
      expect(p.rawSha256).not.toBe(SHA256_OF_NOTHING)
      expect(p.permission).toBe('KEY_REQUIRED')
      expect(p.trimmedBy.startsWith('node trim-keyed-captures.mjs ')).toBe(true)
      expect(p.trimmedBy).toContain('never a byte cut')
      expect(p.notes.startsWith('SENTINEL: ')).toBe(false)
      expect(p.notes).toContain('run 43964860057, ONE request per source')
    },
  )

  it.each(KEYED_CAPTURES)('%s/%s: the terms were read after the capture', (provider, name) => {
    const p = provenance(provider, name)
    expect(p.termsCheckedAt > p.fetchedAt).toBe(true)
    expect(p.termsCheckedAt.startsWith('2026-11-16T2')).toBe(true)
  })

  it.each(KEYED_CAPTURES)('%s/%s holds no e-mail address', (provider, name) => {
    const text = read(provider, name, '.json').toString('utf8')
    const emails = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? []
    expect(emails.filter((e) => e !== 'redacted@example.invalid')).toEqual([])
  })

  it.each(KEYED_CAPTURES)('%s/%s links no personal profile', (provider, name) => {
    expect(read(provider, name, '.json').toString('utf8')).not.toMatch(/linkedin\.com\/in\//i)
  })

  it('the Jooble ids are JSON numbers written in full, not objects or rounded values', () => {
    const text = read('jooble', 'search-smoke', '.json').toString('utf8')
    expect(text).not.toContain('rawJSON')
    expect([...text.matchAll(/"id": (-?\d+)/g)].map((m) => m[1])).toEqual([
      '-5099382229872932738',
      '2083652208344264241',
      '989127253638554666',
      '1519120455502217169',
      '8634624336844439840',
    ])
  })

  it('each capture sits alone in its directory with its provenance', () => {
    for (const [provider, name] of KEYED_CAPTURES) {
      expect(readdirSync(join(ROOT, provider)).sort()).toEqual([
        `${name}.json`,
        `${name}.provenance.json`,
      ])
    }
  })
})

/** provider, fixture name, the provenance `fetchedAt` (the handed-over file's modification time). */
const SMOKE_2026_11_29 = [
  ['adzuna', 'search-smoke', '2026-11-29T13:50:53.000Z'],
  ['findwork', 'jobs-smoke', '2026-11-29T14:37:37.000Z'],
  ['web3career', 'api-v1-smoke', '2026-11-29T13:50:52.000Z'],
] as const

describe('the smoke captures of 2026-11-29 from the production server', () => {
  it.each(SMOKE_2026_11_29)(
    '%s/%s: exact shape, hash of the committed bytes, a 200 really received',
    (provider, name, fetchedAt) => {
      const p = provenance(provider, name)
      expect(sha(read(provider, name, '.json'))).toBe(p.fileSha256)
      expect(p.httpStatus).toBe(200)
      expect(p.fetchedAt).toBe(fetchedAt)
      expect(p.rawSha256).not.toBe(p.fileSha256)
      expect(p.rawSha256).not.toBe(SHA256_OF_NOTHING)
      expect(p.permission).toBe('KEY_REQUIRED')
      expect(p.trimmedBy.startsWith('node trim-captures-2026-11-29.mjs ')).toBe(true)
      expect(p.trimmedBy).toContain('never a byte cut')
      expect(p.notes.startsWith('SENTINEL: ')).toBe(false)
      expect(p.notes).toContain(
        'the controlled authenticated smoke of 2026-11-29 from the production server',
      )
      expect(p.termsCheckedAt > p.fetchedAt).toBe(true)
    },
  )

  // Both the capture and its provenance: the provenance `url` is where a credential would really sit.
  // The careerjet capture of 2026-12-26 is under the same content guards.
  const SMOKE_FILES = [...SMOKE_2026_11_29, ['careerjet', 'query-smoke']].flatMap(
    ([provider, name]) =>
      ['.json', '.provenance.json'].map((ext) => [
        `${provider}/${name}${ext}`,
        provider,
        name,
        ext,
      ]),
  ) as Array<[string, string, string, string]>
  const text = (provider: string, name: string, ext: string) =>
    read(provider, name, ext).toString('utf8')
  const valuesOf = (s: string, re: RegExp) => [...s.matchAll(re)].map((m) => m[1])
  // The trim script's PHONE rule (no + needed), its separators widened by the no-break space,
  // raw or HTML-escaped (&nbsp;).
  const PHONE_GROUPED = /\+?\(?\d{1,4}\)?(?:(?:[ \u00a0.-]|&nbsp;)\(?\d{2,4}\)?){2,5}/g
  // A + number in any grouping, unbroken included: + then 9+ digits among separators.
  const PHONE_PLUS = /\+\d(?:[\d \u00a0.()-]|&nbsp;){7,}\d/g
  const phonesIn = (t: string) =>
    [...(t.match(PHONE_GROUPED) ?? []), ...(t.match(PHONE_PLUS) ?? [])].filter(
      (m) => m.replace(/\D/g, '').length >= 9,
    )
  // A credential parameter (also after &amp; or a percent-encoded ?) whose value is not exactly
  // [REDACTED].
  const CREDENTIAL_PARAM =
    /(?:[?&]|%3F)(?:amp;)?(?:token|access_token|app_id|app_key|api_key|apikey|api-key|key)(?:=|%3D)(?!\[REDACTED\](?:[&"'\s]|$))/im
  const TOKEN_HEADER = /\bToken\s+[0-9a-f]{20,}/i
  const BEARER = /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/i
  // The ref runs to the end of the link, so a placeholder with anything after it is not the placeholder.
  const WEB3_REF = /web3\.career\/r\/[^\s"/]*?__([^\s"&?#]+)/g

  it('the guard patterns catch what they are for, and not dates or ids', () => {
    for (const phone of [
      '+44 20 79460958',
      '+380671234567',
      '+38 (067)1234567',
      '+1 (415)555-2671',
      '067\u00a0123\u00a04567',
      '+44\u00a020\u00a07946\u00a00958',
      '067&nbsp;123&nbsp;4567',
      '+44&nbsp;20&nbsp;7946&nbsp;0958',
      '050 123 4567',
    ])
      expect(phonesIn(`"x ${phone} y"`), phone).not.toEqual([])
    for (const clean of [
      '2026-11-29T14:37:37.000Z',
      '"id": "5982654388"',
      'Fri, 20 Nov 2026',
      'since 2019&nbsp;12 roles',
    ])
      expect(phonesIn(clean), clean).toEqual([])
    for (const leak of [
      '?app_id=abc123',
      '&amp;app_key=abc123',
      '?API_KEY=abc',
      '&key=abc',
      '?Token=abc',
      '?token=[REDACTED]x',
      '?access_token=abc',
      '&apikey=abc',
      '?api-key=abc',
      '%3Fkey=abc',
      '%3fapi_key%3Dabc',
    ])
      expect(leak, leak).toMatch(CREDENTIAL_PARAM)
    for (const ok of [
      '?token=[REDACTED]',
      '?app_id=[REDACTED]&app_key=[REDACTED]"',
      '?monkey=1',
      '?access_token=[REDACTED]',
      '%3Fapikey=[REDACTED]&x=1',
      '?keyword=rust',
    ])
      expect(ok, ok).not.toMatch(CREDENTIAL_PARAM)
    expect('Authorization: Token 0123456789abcdef0123').toMatch(TOKEN_HEADER)
    expect('Authorization: Token <token>').not.toMatch(TOKEN_HEADER)
    expect('Authorization: Bearer abcdefgh12345678').toMatch(BEARER)
    expect('Authorization: Bearer <token>').not.toMatch(BEARER)
    expect('a Bearer short1').not.toMatch(BEARER)
    expect(valuesOf('https://web3.career/r/a-b_c__XYZ"', WEB3_REF)).toEqual(['XYZ'])
    expect(valuesOf('https://web3.career/r/a__WEB3CAREER_REF_REDACTED%41"', WEB3_REF)).not.toEqual([
      'WEB3CAREER_REF_REDACTED',
    ])
    expect(valuesOf('https://web3.career/r/a__WEB3CAREER_REF_REDACTED?x=1', WEB3_REF)).toEqual([
      'WEB3CAREER_REF_REDACTED',
    ])
  })

  it.each(SMOKE_FILES)('%s holds no e-mail address and no phone number', (_, p, n, ext) => {
    const t = text(p, n, ext)
    const emails = t.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? []
    expect(emails.filter((e) => e !== 'redacted@example.invalid')).toEqual([])
    expect(phonesIn(t)).toEqual([])
  })

  it.each(SMOKE_FILES)(
    '%s links no personal profile and carries no credential or signed token',
    (_, p, n, ext) => {
      const t = text(p, n, ext)
      expect(t).not.toMatch(/linkedin\.com\/in\//i)
      expect(t).not.toMatch(CREDENTIAL_PARAM)
      expect(t).not.toMatch(TOKEN_HEADER)
      expect(t).not.toMatch(BEARER)
      expect(t).not.toMatch(/eyJ[A-Za-z0-9_-]{8,}\./)
    },
  )

  it.each(SMOKE_FILES)(
    '%s carries the account-tied values only as placeholders',
    (_, p, n, ext) => {
      const t = text(p, n, ext)
      for (const v of valuesOf(t, /utm_source=([^&"\s]*)/g)) expect(v).toBe('<ADZUNA_APP_ID>')
      for (const v of valuesOf(t, /"adref": "([^"]*)"/g)) expect(v).toBe('<ADZUNA_ADREF_REDACTED>')
      for (const v of valuesOf(t, WEB3_REF)) expect(v).toBe('WEB3CAREER_REF_REDACTED')
    },
  )

  it('the placeholders are really there, so the guard above is not read over nothing', () => {
    const adzuna = text('adzuna', 'search-smoke', '.json')
    expect(valuesOf(adzuna, /utm_source=([^&"\s]*)/g)).toHaveLength(3)
    expect(valuesOf(adzuna, /"adref": "([^"]*)"/g)).toHaveLength(3)
    const web3 = text('web3career', 'api-v1-smoke', '.json')
    expect(valuesOf(web3, WEB3_REF)).toHaveLength(3)
  })

  it('each capture replaced its hand-written example and sits alone with its provenance', () => {
    for (const [provider, name] of SMOKE_2026_11_29) {
      expect(readdirSync(join(ROOT, provider)).sort()).toEqual([
        `${name}.json`,
        `${name}.provenance.json`,
      ])
    }
  })
})

/** Every IPv6 address in a text. A clock time such as `12:24:11` is not one. */
const ipv6In = (text: string) =>
  (text.match(/[0-9a-f.]*:[0-9a-f.:]*/gi) ?? [])
    .map((token) => token.replace(/\.+$/, ''))
    .filter((token) => isIPv6(token))

describe('the Careerjet capture of 2026-12-26 from the production server', () => {
  const file = (ext: string) => read('careerjet', 'query-smoke', ext).toString('utf8')

  it('exact shape, hash of the committed bytes, a 200 really received', () => {
    const p = provenance('careerjet', 'query-smoke')
    expect(sha(read('careerjet', 'query-smoke', '.json'))).toBe(p.fileSha256)
    expect(p.httpStatus).toBe(200)
    expect(p.fetchedAt).toBe('2026-12-26T12:24:11.000Z')
    expect(p.rawSha256).toBe('0a0cf6861b9cd4fb4090e2c8df62c7f8d99a8ca213599a851709cc81bcc3533b')
    expect(p.permission).toBe('KEY_REQUIRED')
    expect(p.trimmedBy.startsWith('node trim-careerjet-capture.mjs ')).toBe(true)
    expect(p.trimmedBy).toContain('never a byte cut')
    expect(p.notes.startsWith('SENTINEL: ')).toBe(false)
  })

  it('holds no server address and no tracking token, and replaced the hand-written example', () => {
    expect(provenance('careerjet', 'query-smoke').url).toContain(
      '&user_ip=[REDACTED]&user_agent=[REDACTED]',
    )
    expect(file('.json') + file('.provenance.json')).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/)
    expect(ipv6In(file('.json') + file('.provenance.json'))).toEqual([])
    expect(ipv6In('at 12:24:11 from 2001:db8::1.')).toEqual(['2001:db8::1'])
    const jobs = (JSON.parse(file('.json')) as { jobs: Array<{ url: string }> }).jobs
    expect(jobs.map((j) => j.url)).toEqual(
      [1, 3, 9].map((n) => `https://jobviewtrack.com/v2/CAREERJET_TRACKING_REDACTED_${n}`),
    )
    expect(readdirSync(join(ROOT, 'careerjet')).sort()).toEqual([
      'query-smoke.json',
      'query-smoke.provenance.json',
    ])
  })
})
