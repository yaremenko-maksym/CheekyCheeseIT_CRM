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

  // The real messages of the engine the API runs on, not a copy of their wording.
  it.each([
    ['a short text', 'Ivan Petrenko'],
    ['the start of a long text', '{"name":Ivan Petrenko, "city":"Kyiv", "note":"a long tail"}'],
    ['the middle of a long text', `{"a":"${'x'.repeat(60)}","name":Ivan Petrenko, "city":"Kyiv"}`],
    ['a text with quotes of its own', '["Ivan",,"Petrenko"]'],
    ['a snippet with a password in it', '{"password":Ivan Petrenko}'],
  ])('redacts the text JSON.parse quotes: %s', (_name, text) => {
    let message = ''
    try {
      JSON.parse(text)
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toMatch(/Ivan|Petr/)
    expect(sanitizeText(message)).toMatch(/^Unexpected .*\[redacted\]$/)
    expect(sanitizeText(message)).not.toMatch(/Ivan|Petr|name|note/)
  })

  it.each(['undefined', '[object Object]'])(
    'keeps the fixed text that names the cause: %s',
    (text) => {
      const message = `"${text}" is not valid JSON`
      expect(sanitizeText(message)).toBe(message)
    },
  )

  it('redacts the word Safari quotes from a text that is not JSON', () => {
    expect(sanitizeText('SyntaxError: JSON Parse error: Unexpected identifier "Ivan"')).toBe(
      'SyntaxError: JSON Parse error: Unexpected identifier [redacted]',
    )
  })

  it('keeps a quoted name in an error that is not about JSON', () => {
    const message = 'relation "candidates" does not exist, "x" is not valid'
    expect(sanitizeText(message)).toBe(message)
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

describe('sanitizeText: an invite link', () => {
  const token = '0123456789abcdef'.repeat(4)

  it.each([
    [
      'inside a longer text',
      `GET https://app.example.test/api/auth/invite/${token}?x=1 failed`,
      'GET https://app.example.test/api/auth/invite/[redacted]?x=1 failed',
    ],
    [
      'every one of several, also without a space between them',
      `/api/auth/invite/${token},/api/auth/invite/${token} then /api/auth/invite/${token}`,
      '/api/auth/invite/[redacted],/api/auth/invite/[redacted] then /api/auth/invite/[redacted]',
    ],
    [
      'percent-encoded, in either case',
      `/login?next=%2Fapi%2Fauth%2Finvite%2F${token}&a=1 %2fapi%2fauth%2finvite%2f${token}`,
      '/login?next=%2Fapi%2Fauth%2Finvite%2F[redacted]&a=1 %2fapi%2fauth%2finvite%2f[redacted]',
    ],
    [
      'one encoded character, which the router decodes, next to a plain link',
      `/api/auth/%69nvite/${token} /api/auth/invite/%30${token.slice(1)} /api/auth/invite/${token}`,
      '/api/auth/%69nvite/[redacted] /api/auth/invite/[redacted] /api/auth/invite/[redacted]',
    ],
    [
      'a plain link; other encoded text stays as it was',
      `/api/auth/invite/${token}?next=%2Fcb`,
      '/api/auth/invite/[redacted]?next=%2Fcb',
    ],
    [
      'in another letter case, encoded and plain',
      `%2FApi%2FAuth%2FInvite%2F${token} /API/auth/Invite/${token.toUpperCase()}`,
      '%2FApi%2FAuth%2FInvite%2F[redacted] /API/auth/Invite/[redacted]',
    ],
  ])('loses its one-time token: %s', (_name, input, expected) => {
    expect(sanitizeText(input)).toBe(expected)
  })

  // PR #1811, SR-M-1: the link was redacted by decoding the whole text, which cut the next secret.
  it.each([
    ['password=correct%20horse%26battery', '[redacted]'],
    ['token=abc%2Ctail', '[redacted]'],
    ['auth=Bearer abc%20tail', 'auth=[redacted]'],
  ])('an encoded link does not shorten the next secret: %s', (secret, expected) => {
    expect(sanitizeText(`/login?next=%2Fapi%2Fauth%2Finvite%2F${token}&${secret}`)).toBe(
      `/login?next=%2Fapi%2Fauth%2Finvite%2F[redacted]&${expected}`,
    )
  })

  it('keeps a hash that is no invite token', () => {
    const text = `GET /api/documents/${token} and /api/auth/invite/abc123 failed`
    expect(sanitizeText(text)).toBe(text)
  })
})

describe('sanitizeText: Basic credentials, a bare JWT, token and API key pairs', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln-bmF0_dXJl'

  it.each([
    ['Authorization: Basic dXNlcjpwYXNz failed', 'Authorization: [redacted] failed'],
    // "john:s3cret", "admin:secret", and the shortest one, "user:"
    ['basic  am9objpzM2NyZXQ=, retry', '[redacted], retry'],
    ['BASIC YWRtaW46c2VjcmV0', '[redacted]'],
    [`Basic:${jwt} failed`, 'Basic:[redacted] failed'],
    ['Basic dXNlcjo=', '[redacted]'],

    [jwt, '[redacted]'],
    [`session ${jwt} rejected, then "${jwt}"`, 'session [redacted] rejected, then "[redacted]"'],
    [`/cb?session%3D${jwt}&x=1`, '/cb?session%3D[redacted]&x=1'],
    ['unsigned eyJhbGciOiJub25lIn0.eyJzdWIiOiIxIn0. refused', 'unsigned [redacted] refused'],

    ['GET /cb?token=hunter&x=1 failed', 'GET /cb?[redacted]&x=1 failed'],
    ['GET /cb?access_token=%2Bab.c-d&x=1', 'GET /cb?access_[redacted]&x=1'],
    ['/login?next=%2Fcb%3Ftoken%3Dhunter', '/login?next=%2Fcb%3F[redacted]'],
    ['api_key=k, apiKey=/k; api-key=+k APIKEY=-k', '[redacted], [redacted]; [redacted] [redacted]'],
    ['{"accessToken":"hunter","x":1}', '{"access[redacted]","x":1}'],
    ["{ 'token'  :  'hunter' }", "{ '[redacted]' }"],
    ['{\\"token\\":\\"hunter\\"}', '{\\"[redacted]\\"}'],
    ['{\\\\"token\\\\":\\\\"hunter\\\\"}', '{\\\\"[redacted]\\\\"}'],
    ['token = "hunter"', '[redacted]"'],
    ['x-api-key: abcdefg1 sent', 'x-[redacted] sent'],
    ['token  =  1abcdefg', '[redacted]'],
    ['Incorrect API key: sk-ab/c+12.rest', 'Incorrect [redacted]'],

    ['Basic "dXNlcjpwYXNz" sent', '[redacted]" sent'],
    ["Basic: 'dXNlcjpwYXNz'", "[redacted]'"],
    ['{\\"Basic\\":\\"dXNlcjpwYXNz\\"}', '{\\"[redacted]\\"}'],
    ['auth=Basic%20dXNlcjpwYXNz&x=1', 'auth=[redacted]&x=1'],
    ['Basic%3A%22dXNlcjpwYXNz%22', '[redacted]%22'],
    ['password: Basic dXNlcjpwYXNz sent', '[redacted] sent'],
    ['?q=%22password%22%3A%22hunter%22 sent', '?q=%22[redacted] sent'],
    ['?q=password%3Dhunter%27 sent', '?q=[redacted] sent'],
    ['?q=password%27%20hunter sent', '?q=[redacted] sent'],

    // A Google access token: the dot stands in its first 8 characters.
    ['access_token: ya29.a0Af sent', 'access_[redacted] sent'],
    ['access_token: abcdefghijklmnopqrst sent', 'access_[redacted] sent'],
    ['token=.secret123 {"token":"$ecret"}', '[redacted] {"[redacted]"}'],
    ['?q=%7B%22token%22%3A%22hunter%22 sent', '?q=%7B%22[redacted] sent'],
    ['?q=%22token%22%3A%20%22hunter sent', '?q=%22[redacted] sent'],
    [
      'client_secret=hunter access-key=k accessKey: "k"',
      'client_[redacted] [redacted] [redacted]"',
    ],
    // Only the whole word is a literal.
    ['token=nullable token=trueish', '[redacted] [redacted]'],
    // Ten digits are more than a count.
    ['{"cookieCount":1234567890}', '{"[redacted]'],
  ])('redacts %s', (input, expected) => {
    expect(sanitizeText(input)).toBe(expected)
  })

  it.each([
    'Basic plan is not available',
    'basic auth failed',
    'Basic Authentication failed, BASIC AUTHENTICATION failed',
    'Basic iOS support',
    'WWW-Authenticate: Basic realm="CRM"',
    'Nest 11.2.8 at recording-media.service.spec.ts:12:3 and keyJs.min.map',
    'token expired',
    'api key missing',
    'Unexpected token < in JSON at position 0',
    'Unexpected token = in JSON at position 12',
    'Unexpected token : in JSON at position 12',
    'Unexpected token \'<\', "<!DOCTYPE "... is not valid JSON',
    'invalid token: expected string, received undefined',
    'Unexpected token: line 12, column 3',
    'unsupported token: ES2022x',
    'apiKey: Required',
    '{"token":null,"max_tokens":40960000}',
    '(token) => token === expected && token=>next',
    'token=undefined, csrfToken=null&token=true {"token":"false"} token=null',
    'token==expected token=[object Object]',
    'invalid token: a string of 19 chars',
    'invalid token: abcdefghijklmnopqrs',
    '{"cookiesEnabled":true,"cookieCount":3,"hasCookies":false}',
    '{"cookieCount":12,"cookieBytes":123456789}',
  ])('keeps %s', (text) => {
    expect(sanitizeText(text)).toBe(text)
  })
})

describe('sanitizeText: every pattern stays linear', () => {
  const LENGTH = 200_000
  const fill = (part: string) => part.repeat(LENGTH / part.length)

  it.each([
    ['invite links', fill(`/api/auth/invite/${'a'.repeat(64)} `)],
    ['invite paths without a token', fill('/api/auth/invite/')],
    ['encoded invite paths', fill('%2Fapi%2Fauth%2Finvite%2F')],
    ['Basic, a long word', `Basic ${fill('a')}`],
    ['Basic, spaces', `Basic${fill(' ')}`],
    ['Basic, repeated', fill('Basic ')],
    ['JWT starts in one run', fill('eyJ-')],
    ['JWT starts after a dot', fill('eyJa.')],
    ['encoded JWT starts', fill('%3DeyJa')],
    ['token, spaces', `token${fill(' ')}`],
    ['token, spaces after the colon', `token:${fill(' ')}`],
    ['token, backslashes', `token${fill('\\')}`],
    ['token, backslashes after the colon', `token:${fill('\\')}`],
    ['token, a long word', `token:${fill('a')}`],
    ['token, repeated', fill('token')],
    ['token, repeated with a colon', fill('token:')],
    ['API key, repeated', fill('api-key-')],
    ['token, encoded spaces', `token%22%3A${fill('%20')}`],
    ['Basic, encoded spaces', `Basic${fill('%20')}`],
    ['password, spaces', `password${fill(' ')}`],
    ['password, encoded quotes', `password${fill('%22')}`],
    ['cookie flags in one word', `${fill('cookie')}":true}`],
    ['cookie flags', fill('"cookie":1,')],
  ])('%s', (_name, input) => {
    const startedAt = performance.now()
    sanitizeText(input)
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
