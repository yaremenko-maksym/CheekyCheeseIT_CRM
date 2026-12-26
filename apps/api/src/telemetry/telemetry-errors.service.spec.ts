import { describe, expect, it } from 'vitest'
import type { DatabaseService } from '../database/database.service'
import { computeFingerprint } from './fingerprint'
import {
  MESSAGE_MAX_LENGTH,
  META_VALUE_MAX_LENGTH,
  STACK_MAX_LENGTH,
  TELEMETRY_ERRORS_CAP_REACHED_MESSAGE,
  TELEMETRY_ERRORS_ROW_CAP,
  TelemetryErrorsService,
} from './telemetry-errors.service'

/**
 * Unit tests for the orchestration around the upsert (sanitize/truncate/
 * fingerprint + the exact `.values()`/`.onConflictDoUpdate()` shape passed to
 * Drizzle) AND the row-cap budget (task-telemetry-caps — mirrors
 * `csp-reports.service.spec.ts`'s own row-cap tests). The ACTUAL Postgres
 * upsert semantics (count++, RESOLVED→NEW regression, unique-by-fingerprint
 * grouping, real cap enforcement) can only be proven against a real Postgres
 * — see `telemetry.integration.spec.ts` (AC2/AC3/AC4 + row-cap section).
 */

interface InsertCall {
  values?: unknown
  onConflict?: { target: unknown; set: Record<string, unknown> }
}

/**
 * `opts.existingRows`/`opts.rowCount` drive the two SELECTs `recordError`
 * now issues before every upsert (`isNewFingerprint` / `getApproxRowCount`)
 * — same discriminate-by-`fields`-shape pattern as
 * `csp-reports.service.spec.ts`'s own `makeDb`. Defaults (`[]`/`0`) keep
 * every PRE-EXISTING test in this file passing unchanged: every fingerprint
 * looks "new", and the row count is always comfortably under the cap.
 */
function makeDb(opts: { existingRows?: unknown[]; rowCount?: number } = {}): {
  db: DatabaseService
  calls: InsertCall[]
} {
  const calls: InsertCall[] = []
  const existingRows = opts.existingRows ?? []
  const rowCount = opts.rowCount ?? 0
  const db = {
    db: {
      select: (fields: Record<string, unknown>) => ({
        from: () => {
          if ('count' in fields) {
            // getApproxRowCount() — `.select({count}).from(table)`, no further chain.
            return Promise.resolve([{ count: rowCount }])
          }
          // isNewFingerprint() — `.select({id}).from(table).where(...).limit(1)`.
          return {
            where: () => ({
              limit: async () => existingRows,
            }),
          }
        },
      }),
      insert: (_table: unknown) => {
        const call: InsertCall = {}
        calls.push(call)
        return {
          values: (v: unknown) => {
            call.values = v
            return {
              onConflictDoUpdate: (o: { target: unknown; set: Record<string, unknown> }) => {
                call.onConflict = o
                return Promise.resolve(undefined)
              },
            }
          },
        }
      },
    },
  }
  return { db: db as unknown as DatabaseService, calls }
}

describe('TelemetryErrorsService.recordError', () => {
  it('inserts with the computed fingerprint, count=1, status=NEW', async () => {
    const { db, calls } = makeDb()
    const svc = new TelemetryErrorsService(db)

    await svc.recordError({ source: 'WEB', message: 'boom', stack: 'at foo (a.js:1:1)' })

    const expectedFingerprint = computeFingerprint({
      source: 'WEB',
      message: 'boom',
      stack: 'at foo (a.js:1:1)',
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.values).toMatchObject({
      fingerprint: expectedFingerprint,
      source: 'WEB',
      message: 'boom',
      count: 1,
      status: 'NEW',
    })
  })

  it('groups one failure under one fingerprint whatever value its message quotes', async () => {
    const { db, calls } = makeDb()
    const svc = new TelemetryErrorsService(db)
    const stack = 'at parse (a.js:1:1)'
    for (const message of [
      `Unexpected token 'P', "{"name":Petro K"... is not valid JSON`,
      `Unexpected token 'P', "{"name":Pavlo S"... is not valid JSON`,
      'Unexpected end of JSON input',
    ]) {
      await svc.recordError({ source: 'API', message, stack })
    }

    const [first, second, other] = calls.map((call) => call.values as { fingerprint: string })
    expect(second!.fingerprint).toBe(first!.fingerprint)
    expect(other!.fingerprint).not.toBe(first!.fingerprint)
  })

  it('sanitizes AND truncates message/stack before storing', async () => {
    const { db, calls } = makeDb()
    const svc = new TelemetryErrorsService(db)

    await svc.recordError({
      source: 'API',
      message: `Bearer sekrit-token-1234 broke ${'x'.repeat(MESSAGE_MAX_LENGTH)}`,
      stack: `Bearer another-sekrit ${'y'.repeat(STACK_MAX_LENGTH)}`,
    })

    const values = calls[0]!.values as { message: string; stack: string }
    expect(values.message).not.toContain('sekrit-token-1234')
    expect(values.message.length).toBeLessThanOrEqual(MESSAGE_MAX_LENGTH)
    expect(values.stack).not.toContain('another-sekrit')
    expect(values.stack.length).toBeLessThanOrEqual(STACK_MAX_LENGTH)
  })

  it('redacts and bounds every meta value, on insert and on the conflict update', async () => {
    const { db, calls } = makeDb()
    const svc = new TelemetryErrorsService(db)

    await svc.recordError({
      source: 'API',
      message: 'boom',
      meta: {
        reason: `no mailbox for ivan.petrenko@example.com ${'z'.repeat(10_000)}`,
        nested: { to: ['olena@example.com'], text: 'n'.repeat(10_000) },
        status: 502,
        retried: false,
        cause: null,
      },
    })

    const { meta } = calls[0]!.values as { meta: Record<string, unknown> }
    expect(JSON.stringify(meta)).not.toContain('@example.com')
    expect(meta.reason).toMatch(/^no mailbox for \[redacted\] z+$/)
    expect(meta.reason).toHaveLength(META_VALUE_MAX_LENGTH)
    expect(meta.nested).toMatch(/^\{"to":\["\[redacted\]"\],"text":"n+$/)
    expect(meta.nested).toHaveLength(META_VALUE_MAX_LENGTH)
    expect(meta).toMatchObject({ status: 502, retried: false, cause: null })
    expect(calls[0]!.onConflict!.set.meta).toEqual(meta)
  })

  it('drops the value of a key that names a secret, at any depth, and redacts an address used as a key', async () => {
    const { db, calls } = makeDb()
    const svc = new TelemetryErrorsService(db)

    await svc.recordError({
      source: 'API',
      message: 'boom',
      meta: {
        password: 'hunter2',
        refreshToken: 'bare-value-1',
        'X-Api-Key': 42,
        apikey: 'bare-value-3',
        nested: { list: [{ clientSecret: 'bare-value-2', kept: 'plain' }] },
        'ivan.petrenko@example.com': 'bounced',
        type: 'PROJECT_CONFIRM_REQUIRED',
      },
    })

    expect((calls[0]!.values as { meta: unknown }).meta).toEqual({
      password: '[redacted]',
      refreshToken: '[redacted]',
      'X-Api-Key': '[redacted]',
      apikey: '[redacted]',
      nested: '{"list":[{"clientSecret":"[redacted]","kept":"plain"}]}',
      '[redacted]': 'bounced',
      type: 'PROJECT_CONFIRM_REQUIRED',
    })
  })

  it.each([
    ...['password', 'passphrase', 'passwd', 'passcode', 'pass', 'pwd', 'userPwd', 'otp'],
    ...['token', 'accessToken', 'ACCESS_TOKEN', 'clientSecret', 'Authorization', 'set-cookie'],
    ...[
      'auth',
      'basic_auth',
      'bearer',
      'jwt',
      'credentials',
      'sessionId',
      'session_id',
      'session id',
      'sessionid',
    ],
    ...[
      'apikey',
      'apiKey',
      'api_key',
      'api-key',
      'api key',
      'api.key',
      'privateKey',
      'private_key',
      'accessKey',
      'AWSAccessKey',
      'OTPCode',
      'userOTPCode',
    ],
  ])('drops the value of the key %s', async (key) => {
    const { db, calls } = makeDb()

    await new TelemetryErrorsService(db).recordError({
      source: 'API',
      message: 'boom',
      meta: { nested: { [key]: 'bare-value' }, [key]: 123456 },
    })

    // Not by key: the text redaction rewrites a few of these names as well.
    const { meta } = calls[0]!.values as { meta: Record<string, unknown> }
    expect(meta.nested).toContain('[redacted]')
    expect(JSON.stringify(meta)).not.toMatch(/bare-value|123456/)
  })

  it('keeps a harmless value whose key only looks like a secret name', async () => {
    const { db, calls } = makeDb()
    const meta = {
      ...{ author: 'plain', compass: 'north', bypass: 'x', authority: 'y' },
      ...{ sessionIdle: 5, tokenCount: 5, maxTokens: 800, tokenExpired: true, keyboard: 'uk' },
    }
    // A text under a counting name, and a number whose name does not end in one, can be a secret.
    const dropped = { otpSent: 'z', tokens: 'plain', countToken: 5 }

    await new TelemetryErrorsService(db).recordError({
      source: 'API',
      message: 'boom',
      meta: { ...meta, ...dropped },
    })

    expect((calls[0]!.values as { meta: unknown }).meta).toEqual({
      ...meta,
      ...{ otpSent: '[redacted]', tokens: '[redacted]', countToken: '[redacted]' },
    })
  })

  // PR #1811, SR-L-2: the word split cuts these names, so the name as it is counts too.
  it.each(['JWTs', 'TOKENs', 'SECRETs', 'PASSWORDs', 'APIKEYs', 'PAssword', 'SEcret'])(
    'drops the value of the key %s, in capitals with a small ending or the other way round',
    async (key) => {
      const { db, calls } = makeDb()

      await new TelemetryErrorsService(db).recordError({
        source: 'API',
        message: 'boom',
        meta: { nested: { [key]: 'bare-value' }, [key]: 'bare-value' },
      })

      const { meta } = calls[0]!.values as { meta: Record<string, unknown> }
      expect(meta[key]).toBe('[redacted]')
      expect(JSON.stringify(meta)).not.toContain('bare-value')
    },
  )

  it('gives an equal key the next free number, whichever entry comes first', async () => {
    const { db, calls } = makeDb()
    const addresses = { 'a@example.com': 1, 'b@example.com': 2 }

    for (const meta of [
      { ...addresses, '[redacted] (2)': 3 },
      { '[redacted] (2)': 3, ...addresses, 'c@example.com': 4 },
    ]) {
      await new TelemetryErrorsService(db).recordError({ source: 'API', message: 'boom', meta })
    }

    expect(calls.map((call) => (call.values as { meta: unknown }).meta)).toEqual([
      { '[redacted]': 1, '[redacted] (2)': 2, '[redacted] (2) (2)': 3 },
      { '[redacted] (2)': 3, '[redacted]': 1, '[redacted] (3)': 2, '[redacted] (4)': 4 },
    ])
  })

  it('keeps every entry: a flag about cookies, two address keys, two keys with one long prefix', async () => {
    const { db, calls } = makeDb()
    const long = 'k'.repeat(META_VALUE_MAX_LENGTH)

    await new TelemetryErrorsService(db).recordError({
      source: 'API',
      message: 'boom',
      meta: {
        cookiesEnabled: true,
        ctx: { cookiesEnabled: true, cookieCount: 3, step: 4 },
        ...{ 'a@example.com': 1, 'b@example.com': 2, 'c@example.com': 3 },
        ...{ [`${long}a`]: 4, [`${long}b`]: 5 },
      },
    })

    expect((calls[0]!.values as { meta: unknown }).meta).toEqual({
      cookiesEnabled: true,
      ctx: '{"cookiesEnabled":true,"cookieCount":3,"step":4}',
      ...{ '[redacted]': 1, '[redacted] (2)': 2, '[redacted] (3)': 3 },
      ...{ [long]: 4, [`${long} (2)`]: 5 },
    })
  })

  it('checks the keys of an object that is already JSON text, at any depth', async () => {
    const { db, calls } = makeDb()
    const body = JSON.stringify({ pwd: 'bare-value', step: 1 })

    await new TelemetryErrorsService(db).recordError({
      source: 'API',
      message: 'boom',
      meta: {
        body: ` ${body}`,
        list: `[${body}]`,
        nested: { body },
        broken: '{"step":',
        plain: '1',
        quoted: '"[1]"',
      },
    })

    expect((calls[0]!.values as { meta: unknown }).meta).toEqual({
      body: '{"pwd":"[redacted]","step":1}',
      list: '[{"pwd":"[redacted]","step":1}]',
      nested: '{"body":{"pwd":"[redacted]","step":1}}',
      broken: '{"step":',
      plain: '1',
      // JSON text of a string, not of an object or array: stored as it came.
      quoted: '"[1]"',
    })
  })

  it('redacts a JWT at the start of a line inside a nested value', async () => {
    const { db, calls } = makeDb()

    await new TelemetryErrorsService(db).recordError({
      source: 'API',
      message: 'boom',
      meta: { nested: { body: 'line\neyJhbGciOiJub25lIn0.eyJzdWIiOiIxIn0.c2ln' } },
    })

    expect((calls[0]!.values as { meta: unknown }).meta).toEqual({
      nested: '{"body":"line\\n[redacted]"}',
    })
  })

  it('stores the record when JSON cannot hold one of the meta values', async () => {
    const { db, calls } = makeDb()
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    let deep: unknown = 'bottom'
    for (let i = 0; i < 100_000; i++) deep = [deep]

    await new TelemetryErrorsService(db).recordError({
      source: 'API',
      message: 'boom',
      meta: {
        cyclic,
        deep,
        big: 1n,
        nestedBig: { n: 1n },
        'ke\0y\uD83D': 'a\uDE00b',
        kept: 'plain',
      },
    })

    expect((calls[0]!.values as { meta: unknown }).meta).toEqual({
      cyclic: '[not serializable]',
      deep: '[not serializable]',
      big: '[not serializable]',
      nestedBig: '[not serializable]',
      key: 'ab',
      kept: 'plain',
    })
  })

  it('stores stack as null when omitted', async () => {
    const { db, calls } = makeDb()
    const svc = new TelemetryErrorsService(db)

    await svc.recordError({ source: 'WEB', message: 'boom' })

    expect((calls[0]!.values as { stack: unknown }).stack).toBeNull()
  })

  it('defaults route/userId/userRole to null and meta to {} when omitted', async () => {
    const { db, calls } = makeDb()
    const svc = new TelemetryErrorsService(db)

    await svc.recordError({ source: 'WEB', message: 'boom' })

    expect(calls[0]!.values).toMatchObject({
      route: null,
      userId: null,
      userRole: null,
      meta: {},
    })
  })

  it('sec HIGH (review round 1): strips a query string from a client-submitted route before storing', async () => {
    const { db, calls } = makeDb()
    const svc = new TelemetryErrorsService(db)

    await svc.recordError({
      source: 'WEB',
      message: 'boom',
      route: '/auth/google/callback?code=secret-oauth-code&state=csrf-state-value',
    })

    const values = calls[0]!.values as { route: string }
    expect(values.route).toBe('/auth/google/callback')
    expect(values.route).not.toContain('code=')
    expect(values.route).not.toContain('secret-oauth-code')
  })

  it('passes through route/userId/userRole/meta when provided', async () => {
    const { db, calls } = makeDb()
    const svc = new TelemetryErrorsService(db)

    await svc.recordError({
      source: 'WEB',
      message: 'boom',
      route: '/finance',
      userId: '11111111-1111-4111-8111-111111111111',
      userRole: 'SENIOR',
      meta: { ua: 'Mozilla/5.0', viewport: '1920x1080' },
    })

    expect(calls[0]!.values).toMatchObject({
      route: '/finance',
      userId: '11111111-1111-4111-8111-111111111111',
      userRole: 'SENIOR',
      meta: { ua: 'Mozilla/5.0', viewport: '1920x1080' },
    })
  })

  it('targets the fingerprint column for onConflictDoUpdate and sets count/lastSeen/status', async () => {
    const { db, calls } = makeDb()
    const svc = new TelemetryErrorsService(db)

    await svc.recordError({ source: 'WEB', message: 'boom' })

    const onConflict = calls[0]!.onConflict!
    expect(onConflict.set).toHaveProperty('count')
    expect(onConflict.set).toHaveProperty('lastSeen')
    expect(onConflict.set).toHaveProperty('status')
  })
})

// task-telemetry-caps — row-cap budget (mirrors csp-reports.service.spec.ts).
describe('TelemetryErrorsService.recordError — row-cap budget', () => {
  it('AC1: refuses a NEW fingerprint once the row cap is reached, but records the fixed cap-reached signal instead of the rejected occurrence', async () => {
    const { db, calls } = makeDb({ existingRows: [], rowCount: TELEMETRY_ERRORS_ROW_CAP })
    const svc = new TelemetryErrorsService(db)

    await svc.recordError({
      source: 'WEB',
      message: 'attacker-controlled unique error signature #12345',
    })

    const expectedCapFingerprint = computeFingerprint({
      source: 'API',
      message: TELEMETRY_ERRORS_CAP_REACHED_MESSAGE,
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.values).toMatchObject({
      fingerprint: expectedCapFingerprint,
      message: TELEMETRY_ERRORS_CAP_REACHED_MESSAGE,
      count: 1,
    })
    const values = calls[0]!.values as { message: string }
    expect(values.message).not.toContain('attacker-controlled')
  })

  it('AC1: still allows count++ on an EXISTING fingerprint once the row cap is reached', async () => {
    const { db, calls } = makeDb({
      existingRows: [{ id: 'existing-row-id' }],
      rowCount: TELEMETRY_ERRORS_ROW_CAP,
    })
    const svc = new TelemetryErrorsService(db)

    await svc.recordError({ source: 'WEB', message: 'boom, already tracked' })

    expect(calls).toHaveLength(1)
    expect(calls[0]!.values).toMatchObject({ message: 'boom, already tracked' })
    expect(calls[0]!.onConflict).toBeDefined()
  })

  it('allows a new fingerprint when the row count is comfortably under the cap', async () => {
    const { db, calls } = makeDb({ existingRows: [], rowCount: TELEMETRY_ERRORS_ROW_CAP - 1 })
    const svc = new TelemetryErrorsService(db)

    await svc.recordError({ source: 'WEB', message: 'boom' })

    expect(calls).toHaveLength(1)
    expect(calls[0]!.values).toMatchObject({ message: 'boom' })
  })

  it('AC2: the cap-reached signal always targets the SAME fixed fingerprint — repeated rejections dedupe via onConflictDoUpdate, never flooding the table', async () => {
    const { db, calls } = makeDb({ existingRows: [], rowCount: TELEMETRY_ERRORS_ROW_CAP })
    const svc = new TelemetryErrorsService(db)

    await svc.recordError({ source: 'WEB', message: 'unique error A' })
    await svc.recordError({ source: 'API', message: 'unique error B, totally different text' })

    expect(calls).toHaveLength(2)
    const fp1 = (calls[0]!.values as { fingerprint: string }).fingerprint
    const fp2 = (calls[1]!.values as { fingerprint: string }).fingerprint
    expect(fp1).toBe(fp2)
    expect(calls[0]!.onConflict).toBeDefined()
    expect(calls[1]!.onConflict).toBeDefined()
  })
})
