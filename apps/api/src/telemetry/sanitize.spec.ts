import { describe, expect, it } from 'vitest'
import { sanitizeAndTruncate, sanitizeNullable, sanitizeText } from './sanitize'

describe('sanitizeText', () => {
  it('redacts a Bearer token', () => {
    const result = sanitizeText('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abc.def')
    expect(result).toBe('Authorization: [redacted]')
    expect(result).not.toContain('eyJ')
  })

  it('redacts a cookie header value', () => {
    const result = sanitizeText('Cookie: jwt=abc123; session=xyz789; other=1')
    expect(result).not.toContain('abc123')
    expect(result).toContain('[redacted]')
  })

  it('sec MED (review round 1): redacts EVERY pair in a multi-section Cookie header, not just up to the first ";"', () => {
    // Browsers always send every cookie on ONE `Cookie:` line, `; `-joined —
    // a real JWT session cookie is very likely to land AFTER the first `;`.
    const result = sanitizeText(
      'Cookie: jwt=eyJhbGciOiJIUzI1NiJ9.payload.sig; sessionid=s3cr3t; other=1',
    )
    expect(result).not.toContain('eyJhbGciOiJIUzI1NiJ9')
    expect(result).not.toContain('sessionid')
    expect(result).not.toContain('s3cr3t')
    expect(result).not.toContain(';')
  })

  it('sec MED: a multi-line message only redacts the Cookie line, not the following unrelated line', () => {
    const input = 'Cookie: jwt=secretvalue; sessionid=abc\nUnrelated next line stays intact'
    const result = sanitizeText(input)
    expect(result).not.toContain('secretvalue')
    expect(result).not.toContain('sessionid')
    expect(result).toContain('Unrelated next line stays intact')
  })

  it('redacts a password field (and its "password" keyword) in several notations', () => {
    expect(sanitizeText('password="hunter2"')).toBe('[redacted]')
    expect(sanitizeText("password='hunter2'")).toBe('[redacted]')
    expect(sanitizeText('password=hunter2')).toBe('[redacted]')
    expect(sanitizeText('password: hunter2')).toBe('[redacted]')
  })

  it('is case-insensitive', () => {
    expect(sanitizeText('BEARER abc123')).toBe('[redacted]')
    expect(sanitizeText('COOKIE: a=b')).toContain('[redacted]')
  })

  it('leaves ordinary error text untouched', () => {
    const message = "TypeError: Cannot read properties of undefined (reading 'id')"
    expect(sanitizeText(message)).toBe(message)
  })

  it('redacts multiple occurrences in the same string', () => {
    const result = sanitizeText('Bearer tok1 ... Bearer tok2')
    expect(result).toBe('[redacted] ... [redacted]')
  })

  it('redacts every e-mail address and keeps the text around it', () => {
    expect(sanitizeText('to=<ivan.petrenko@example.com>, cc olena@example.co.uk failed')).toBe(
      'to=<[redacted]>, cc [redacted] failed',
    )
  })

  it('keeps an npm package path, which has an @ but is no address', () => {
    const frame = 'at run (/app/node_modules/.pnpm/@nestjs+core@11.2.8/node_modules/x.js:1:2)'
    expect(sanitizeText(frame)).toBe(frame)
  })
})

describe('sanitizeNullable', () => {
  it('passes null through', () => {
    expect(sanitizeNullable(null)).toBeNull()
  })

  it('passes undefined through', () => {
    expect(sanitizeNullable(undefined)).toBeUndefined()
  })

  it('sanitizes a real string', () => {
    expect(sanitizeNullable('Bearer secret')).toBe('[redacted]')
  })
})

describe('sanitizeText — a percent-encoded address', () => {
  it('is redacted inside a URL', () => {
    expect(sanitizeText(`GET /invite?to=ivan.petrenko%2Bcrm%40example.com&x=1 failed`)).toBe(
      'GET /invite?to=[redacted]&x=1 failed',
    )
  })

  it('leaves other percent-encoded text alone', () => {
    expect(sanitizeText('GET /files/a%20b%2Fc.pdf failed')).toBe('GET /files/a%20b%2Fc.pdf failed')
  })

  it('stays linear on a long run without an address', () => {
    const run = 'a'.repeat(200_000)
    const startedAt = performance.now()
    expect(sanitizeText(run)).toBe(run)
    expect(performance.now() - startedAt).toBeLessThan(2_000)
  })
})

describe('sanitizeAndTruncate', () => {
  it('truncates after sanitizing so a secret straddling the boundary is still redacted', () => {
    const input = `${'x'.repeat(10)}Bearer supersecrettoken`
    const result = sanitizeAndTruncate(input, 15)
    expect(result).not.toContain('supersecrettoken')
    expect(result.length).toBeLessThanOrEqual(15)
  })

  it('drops a surrogate pair the cut would split, and keeps one that fits', () => {
    expect(sanitizeAndTruncate('ab\u{1F600}cd', 3)).toBe('ab')
    expect(sanitizeAndTruncate('ab\u{1F600}cd', 4)).toBe('ab\u{1F600}')
    // a client that cut its own message in the middle of a pair
    expect(sanitizeAndTruncate('ab\uD83D', 10)).toBe('ab')
  })

  it.each([
    ['a lone low surrogate at the start', '\uDE00ab'],
    ['a lone high surrogate in the middle', 'a\uD83Db'],
    ['two high surrogates in a row', 'ab\uD83D\uD83D'],
    ['a NUL', 'a\0b'],
  ])('drops %s', (_name, input) => {
    expect(sanitizeAndTruncate(input, 10)).toBe('ab')
  })

  it('redacts a secret that a NUL splits', () => {
    expect(sanitizeAndTruncate('pass\0word=hunter2', 50)).toBe('[redacted]')
  })

  it('does not truncate a string shorter than maxLength', () => {
    expect(sanitizeAndTruncate('short message', 500)).toBe('short message')
  })

  it('truncates a long, non-sensitive string to exactly maxLength', () => {
    const result = sanitizeAndTruncate('x'.repeat(600), 500)
    expect(result.length).toBe(500)
  })
})
