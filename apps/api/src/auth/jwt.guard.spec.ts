import type { ExecutionContext } from '@nestjs/common'
import { UnauthorizedException } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { JwtService } from '@nestjs/jwt'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UsersService } from '../users/users.service'
import { JwtAuthGuard } from './jwt.guard'
import { IS_PUBLIC_KEY } from './public.decorator'

// ── Test helpers ────────────────────────────────────────────────────────────

const TEST_SECRET = 'test-secret-32-chars-minimum-xx'

function makeCtx(cookies: Record<string, string> = {}, isPublic = false): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ cookies }),
    }),
    getHandler: () => ({ isPublic }),
    getClass: () => ({ isPublic: false }),
  } as unknown as ExecutionContext
}

function makeReflector(isPublic = false): Reflector {
  return {
    getAllAndOverride: (key: unknown) => (key === IS_PUBLIC_KEY ? isPublic : undefined),
  } as unknown as Reflector
}

// ── Original tests (regression pins — must stay green) ──────────────────────

describe('JwtAuthGuard — original behavior (regression)', () => {
  const jwtService = new JwtService({ secret: TEST_SECRET })

  it('throws when no cookie present', async () => {
    const guard = new JwtAuthGuard(jwtService, makeReflector(false), undefined)
    await expect(guard.canActivate(makeCtx())).rejects.toThrow(UnauthorizedException)
  })

  it('throws when token is invalid', async () => {
    const guard = new JwtAuthGuard(jwtService, makeReflector(false), undefined)
    await expect(guard.canActivate(makeCtx({ jwt: 'bad.token.here' }))).rejects.toThrow(
      UnauthorizedException,
    )
  })

  it('returns true and attaches user for a valid token (no UsersService — fallback to payload role)', async () => {
    // Use a valid UUID in the payload to pass jwtPayloadSchema validation.
    const payload = {
      id: '00000000-0000-0000-0000-000000000001',
      email: 'a@b.com',
      role: 'ADMIN',
    }
    const token = jwtService.sign(payload)
    const request: Record<string, unknown> = { cookies: { jwt: token } }
    const ctx = {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => ({}),
      getClass: () => ({}),
    } as unknown as ExecutionContext
    // No UsersService provided → guard sets req.user directly from payload
    const guard = new JwtAuthGuard(jwtService, makeReflector(false), undefined)
    await expect(guard.canActivate(ctx)).resolves.toBe(true)
    expect((request.user as Record<string, unknown>)['id']).toBe(
      '00000000-0000-0000-0000-000000000001',
    )
  })

  it('bypasses verification when handler is marked @Public()', async () => {
    const guard = new JwtAuthGuard(jwtService, makeReflector(true), undefined)
    // No cookie present — would normally 401. With @Public() it returns true.
    await expect(guard.canActivate(makeCtx())).resolves.toBe(true)
  })
})

// ── AC3 — algorithm allowlist + payload re-validation ───────────────────────
// jwt.verify() must reject tokens with unexpected algorithm and malformed
// payloads. These tests cover the security hardening introduced in
// fix/auth-hardening (SEC-17).

describe('JwtAuthGuard — AC3: algorithm allowlist + payload schema validation', () => {
  const jwtService = new JwtService({ secret: TEST_SECRET })

  it('rejects a token signed with none algorithm (alg confusion)', async () => {
    // Craft a token with alg:none by manipulating the header.
    // The jsonwebtoken library (used under the hood by @nestjs/jwt) throws when
    // algorithms allowlist is ['HS256'] and the token header says alg=none.
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
    const body = Buffer.from(
      JSON.stringify({
        id: '00000000-0000-0000-0000-000000000001',
        email: 'a@b.com',
        role: 'ADMIN',
      }),
    ).toString('base64url')
    const noneToken = `${header}.${body}.`

    const guard = new JwtAuthGuard(jwtService, makeReflector(false), undefined)
    await expect(guard.canActivate(makeCtx({ jwt: noneToken }))).rejects.toThrow(
      UnauthorizedException,
    )
  })

  it('rejects a payload that does not match jwtPayloadSchema (missing role)', async () => {
    // Token signed correctly but payload missing role field → schema validation fails.
    const badPayload = { id: '00000000-0000-0000-0000-000000000001', email: 'a@b.com' }
    const token = jwtService.sign(badPayload)
    const guard = new JwtAuthGuard(jwtService, makeReflector(false), undefined)
    await expect(guard.canActivate(makeCtx({ jwt: token }))).rejects.toThrow(UnauthorizedException)
  })

  it('rejects a cached token whose role is the retired ACCOUNTANT (plan PR 1d) and accepts HR', async () => {
    const id = '00000000-0000-0000-0000-000000000001'
    const guard = new JwtAuthGuard(jwtService, makeReflector(false), undefined)
    const stale = jwtService.sign({ id, email: 'a@b.com', role: 'ACCOUNTANT' })
    await expect(guard.canActivate(makeCtx({ jwt: stale }))).rejects.toThrow(UnauthorizedException)
    const valid = jwtService.sign({ id, email: 'a@b.com', role: 'HR' })
    await expect(guard.canActivate(makeCtx({ jwt: valid }))).resolves.toBe(true)
  })

  it('rejects a payload with invalid UUID id', async () => {
    const badPayload = { id: 'not-a-uuid', email: 'a@b.com', role: 'ADMIN' }
    const token = jwtService.sign(badPayload)
    const guard = new JwtAuthGuard(jwtService, makeReflector(false), undefined)
    await expect(guard.canActivate(makeCtx({ jwt: token }))).rejects.toThrow(UnauthorizedException)
  })

  it('rejects a payload with invalid email', async () => {
    const badPayload = {
      id: '00000000-0000-0000-0000-000000000001',
      email: 'not-email',
      role: 'ADMIN',
    }
    const token = jwtService.sign(badPayload)
    const guard = new JwtAuthGuard(jwtService, makeReflector(false), undefined)
    await expect(guard.canActivate(makeCtx({ jwt: token }))).rejects.toThrow(UnauthorizedException)
  })

  it('accepts a fully valid HS256 token with correct schema', async () => {
    const payload = { id: '00000000-0000-0000-0000-000000000001', email: 'a@b.com', role: 'ADMIN' }
    const token = jwtService.sign(payload)
    const request: Record<string, unknown> = { cookies: { jwt: token } }
    const ctx = {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => ({}),
      getClass: () => ({}),
    } as unknown as ExecutionContext
    const guard = new JwtAuthGuard(jwtService, makeReflector(false), undefined)
    await expect(guard.canActivate(ctx)).resolves.toBe(true)
  })
})

// ── AC2 — fresh role from DB + archived user rejection ──────────────────────
// After JWT verify, guard must re-read role from DB (with cache TTL) and
// reject archived users even if their JWT is still valid.

describe('JwtAuthGuard — AC2: DB role re-hydration + archived user rejection', () => {
  const jwtService = new JwtService({ secret: TEST_SECRET })

  function makeCtxWithRequest(cookies: Record<string, string>): {
    ctx: ExecutionContext
    request: Record<string, unknown>
  } {
    const request: Record<string, unknown> = { cookies }
    const ctx = {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => ({}),
      getClass: () => ({}),
    } as unknown as ExecutionContext
    return { ctx, request }
  }

  it('uses fresh role from DB when UsersService is provided (stale role in token overridden)', async () => {
    // Token says JUNIOR; DB says SENIOR — guard must store SENIOR in req.user.role.
    const tokenPayload = {
      id: '00000000-0000-0000-0000-000000000001',
      email: 'a@b.com',
      role: 'JUNIOR',
    }
    const token = jwtService.sign(tokenPayload)
    const { ctx, request } = makeCtxWithRequest({ jwt: token })

    const mockUsersService = {
      findById: vi.fn().mockResolvedValue({
        id: '00000000-0000-0000-0000-000000000001',
        email: 'a@b.com',
        role: 'SENIOR',
        archivedAt: null,
      }),
    } as unknown as UsersService

    const guard = new JwtAuthGuard(jwtService, makeReflector(false), mockUsersService)
    await expect(guard.canActivate(ctx)).resolves.toBe(true)
    const user = request.user as Record<string, unknown>
    expect(user['role']).toBe('SENIOR')
    expect(user['id']).toBe('00000000-0000-0000-0000-000000000001')
  })

  it('throws 401 when user is archived (archivedAt set) even with valid JWT', async () => {
    const tokenPayload = {
      id: '00000000-0000-0000-0000-000000000002',
      email: 'b@b.com',
      role: 'SENIOR',
    }
    const token = jwtService.sign(tokenPayload)
    const { ctx } = makeCtxWithRequest({ jwt: token })

    const mockUsersService = {
      findById: vi.fn().mockResolvedValue({
        id: '00000000-0000-0000-0000-000000000002',
        email: 'b@b.com',
        role: 'SENIOR',
        archivedAt: new Date('2026-01-01'),
      }),
    } as unknown as UsersService

    const guard = new JwtAuthGuard(jwtService, makeReflector(false), mockUsersService)
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException)
  })

  it('throws 401 when user is not found in DB (deleted after token issue)', async () => {
    const tokenPayload = {
      id: '00000000-0000-0000-0000-000000000003',
      email: 'c@b.com',
      role: 'ADMIN',
    }
    const token = jwtService.sign(tokenPayload)
    const { ctx } = makeCtxWithRequest({ jwt: token })

    const mockUsersService = {
      findById: vi.fn().mockResolvedValue(undefined),
    } as unknown as UsersService

    const guard = new JwtAuthGuard(jwtService, makeReflector(false), mockUsersService)
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException)
  })

  it('falls back to payload role gracefully when UsersService is absent (undefined)', async () => {
    // When no UsersService injected, guard still works using payload role.
    const payload = {
      id: '00000000-0000-0000-0000-000000000001',
      email: 'a@b.com',
      role: 'ADMIN',
    }
    const token = jwtService.sign(payload)
    const { ctx, request } = makeCtxWithRequest({ jwt: token })

    const guard = new JwtAuthGuard(jwtService, makeReflector(false), undefined)
    await expect(guard.canActivate(ctx)).resolves.toBe(true)
    const user = request.user as Record<string, unknown>
    expect(user['role']).toBe('ADMIN')
  })

  it('cache: does not call UsersService twice within cache TTL (same user, same guard instance)', async () => {
    const tokenPayload = {
      id: '00000000-0000-0000-0000-000000000001',
      email: 'a@b.com',
      role: 'JUNIOR',
    }
    const token = jwtService.sign(tokenPayload)

    const mockFindById = vi.fn().mockResolvedValue({
      id: '00000000-0000-0000-0000-000000000001',
      email: 'a@b.com',
      role: 'SENIOR',
      archivedAt: null,
      locale: 'en',
    })
    const mockUsersService = { findById: mockFindById } as unknown as UsersService

    const guard = new JwtAuthGuard(jwtService, makeReflector(false), mockUsersService)

    // Two requests back-to-back with the same token.
    let lastRequest: Record<string, unknown> = {}
    for (let i = 0; i < 2; i++) {
      const { ctx, request } = makeCtxWithRequest({ jwt: token })
      await expect(guard.canActivate(ctx)).resolves.toBe(true)
      lastRequest = request
    }

    // DB should only be called once (second hit comes from in-memory cache).
    expect(mockFindById).toHaveBeenCalledTimes(1)

    // SR-M-1 (security-review PR #693 round 1): the SECOND call is served
    // from the cache-HIT branch — assert its `request.user` still carries
    // the real role AND locale, not just that `canActivate` resolved `true`.
    // Without this, a mutant that empties the cache-hit branch's return
    // object entirely is invisible to this test (it still resolves `true`
    // and `findById` is still called exactly once either way).
    const cacheHitUser = lastRequest['user'] as Record<string, unknown>
    expect(cacheHitUser['role']).toBe('SENIOR')
    expect(cacheHitUser['locale']).toBe('en')
    expect(cacheHitUser['id']).toBe('00000000-0000-0000-0000-000000000001')
  })

  it('throws 401 on cache-HIT when user was archived within TTL (archivedAt in cached entry)', async () => {
    // Scenario: user is archived AFTER the first request caches their record.
    // The cache entry now has archivedAt set. A subsequent request (cache-HIT)
    // must still be rejected — not served the cached role.
    const tokenPayload = {
      id: '00000000-0000-0000-0000-000000000004',
      email: 'd@b.com',
      role: 'SENIOR',
    }
    const token = jwtService.sign(tokenPayload)

    // First request: DB returns archivedAt set (user was archived).
    const mockFindById = vi.fn().mockResolvedValue({
      id: '00000000-0000-0000-0000-000000000004',
      email: 'd@b.com',
      role: 'SENIOR',
      archivedAt: new Date('2026-07-01'),
    })
    const mockUsersService = { findById: mockFindById } as unknown as UsersService
    const guard = new JwtAuthGuard(jwtService, makeReflector(false), mockUsersService)

    // First call — cache miss → DB hit → archivedAt stored in cache → 401.
    const { ctx: ctx1 } = makeCtxWithRequest({ jwt: token })
    await expect(guard.canActivate(ctx1)).rejects.toThrow(UnauthorizedException)

    // Second call — cache HIT (entry still within TTL) → must also 401.
    // DB should NOT be called again (the cache-HIT path handles rejection).
    const { ctx: ctx2 } = makeCtxWithRequest({ jwt: token })
    await expect(guard.canActivate(ctx2)).rejects.toThrow(UnauthorizedException)

    // Only 1 DB call — the second rejection came from the cache.
    expect(mockFindById).toHaveBeenCalledTimes(1)
  })
})

// ── SR-H-6 (security-review PR #623 round 5): per-row session revocation ──
// A session opened through a PERSONAL `user_emails` row must stop working
// the moment that row is revoked (changePersonalEmail deletes it, or a
// future writer flips canLogin false) — not merely stop new logins. See
// `JwtPayload.userEmailId`'s own doc (`@crm/shared`) for the full mechanism.

describe('JwtAuthGuard — SR-H-6: per-row session revocation via userEmailId', () => {
  const jwtService = new JwtService({ secret: TEST_SECRET })

  function makeCtxWithRequest(cookies: Record<string, string>): {
    ctx: ExecutionContext
    request: Record<string, unknown>
  } {
    const request: Record<string, unknown> = { cookies }
    const ctx = {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => ({}),
      getClass: () => ({}),
    } as unknown as ExecutionContext
    return { ctx, request }
  }

  function baseUsersServiceStub(overrides: Partial<UsersService> = {}): UsersService {
    return {
      findById: vi.fn().mockResolvedValue({
        id: '00000000-0000-0000-0000-00000000000a',
        role: 'JUNIOR',
        archivedAt: null,
      }),
      findUserEmailById: vi
        .fn()
        .mockResolvedValue({ id: 'aaaaaaaa-0000-4000-8000-000000000001', canLogin: true }),
      ...overrides,
    } as unknown as UsersService
  }

  it('accepts a session whose userEmailId row still allows login', async () => {
    const payload = {
      id: '00000000-0000-0000-0000-00000000000a',
      email: 'a@b.com',
      role: 'JUNIOR',
      userEmailId: 'aaaaaaaa-0000-4000-8000-000000000001',
    }
    const token = jwtService.sign(payload)
    const { ctx } = makeCtxWithRequest({ jwt: token })
    const guard = new JwtAuthGuard(jwtService, makeReflector(false), baseUsersServiceStub())
    await expect(guard.canActivate(ctx)).resolves.toBe(true)
  })

  it('rejects a session whose userEmailId row was revoked (canLogin: false) — the row still exists', async () => {
    const payload = {
      id: '00000000-0000-0000-0000-00000000000a',
      email: 'a@b.com',
      role: 'JUNIOR',
      userEmailId: 'aaaaaaaa-0000-4000-8000-000000000001',
    }
    const token = jwtService.sign(payload)
    const { ctx } = makeCtxWithRequest({ jwt: token })
    const mockUsersService = baseUsersServiceStub({
      findUserEmailById: vi
        .fn()
        .mockResolvedValue({ id: 'aaaaaaaa-0000-4000-8000-000000000001', canLogin: false }),
    })
    const guard = new JwtAuthGuard(jwtService, makeReflector(false), mockUsersService)
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException)
  })

  it('rejects a session whose userEmailId row no longer exists at all (changePersonalEmail DELETEs the row, not just flips a flag)', async () => {
    const payload = {
      id: '00000000-0000-0000-0000-00000000000a',
      email: 'a@b.com',
      role: 'JUNIOR',
      userEmailId: 'aaaaaaaa-0000-4000-8000-000000000001',
    }
    const token = jwtService.sign(payload)
    const { ctx } = makeCtxWithRequest({ jwt: token })
    const mockUsersService = baseUsersServiceStub({
      findUserEmailById: vi.fn().mockResolvedValue(undefined),
    })
    const guard = new JwtAuthGuard(jwtService, makeReflector(false), mockUsersService)
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException)
  })

  it('skips the check entirely when the token names no address (no user_emails lookup at all)', async () => {
    const payload = {
      id: '00000000-0000-0000-0000-00000000000a',
      email: 'a@b.com',
      role: 'JUNIOR',
      // No userEmailId.
    }
    const token = jwtService.sign(payload)
    const { ctx } = makeCtxWithRequest({ jwt: token })
    const mockFindUserEmailById = vi.fn()
    const mockUsersService = baseUsersServiceStub({ findUserEmailById: mockFindUserEmailById })
    const guard = new JwtAuthGuard(jwtService, makeReflector(false), mockUsersService)
    await expect(guard.canActivate(ctx)).resolves.toBe(true)
    expect(mockFindUserEmailById).not.toHaveBeenCalled()
  })

  it('cache: does not call findUserEmailById twice within TTL for the same userEmailId', async () => {
    const payload = {
      id: '00000000-0000-0000-0000-00000000000a',
      email: 'a@b.com',
      role: 'JUNIOR',
      userEmailId: 'aaaaaaaa-0000-4000-8000-000000000001',
    }
    const token = jwtService.sign(payload)
    const mockFindUserEmailById = vi
      .fn()
      .mockResolvedValue({ id: 'aaaaaaaa-0000-4000-8000-000000000001', canLogin: true })
    const mockUsersService = baseUsersServiceStub({ findUserEmailById: mockFindUserEmailById })
    const guard = new JwtAuthGuard(jwtService, makeReflector(false), mockUsersService)

    for (let i = 0; i < 2; i++) {
      const { ctx } = makeCtxWithRequest({ jwt: token })
      await expect(guard.canActivate(ctx)).resolves.toBe(true)
    }
    expect(mockFindUserEmailById).toHaveBeenCalledTimes(1)
  })

  // mutation-gate closure (round 5): a fresh guard's cache starts EMPTY —
  // `this.userEmailCache.get(...)` returns `undefined` on the very first
  // call. Kills the `cachedEmail && cachedEmail.expiresAt > Date.now()` →
  // `true` ConditionalExpression mutant: under that mutant the `if` branch
  // is taken unconditionally and reads `.canLogin` off `undefined`, which
  // throws — turning this `resolves` assertion into a rejection.
  it('cache: a cold cache (no prior entry at all) still resolves — does not assume a cache entry exists', async () => {
    const payload = {
      id: '00000000-0000-0000-0000-00000000000a',
      email: 'a@b.com',
      role: 'JUNIOR',
      userEmailId: 'aaaaaaaa-0000-4000-8000-000000000002',
    }
    const token = jwtService.sign(payload)
    const { ctx } = makeCtxWithRequest({ jwt: token })
    const mockUsersService = baseUsersServiceStub({
      findUserEmailById: vi
        .fn()
        .mockResolvedValue({ id: 'aaaaaaaa-0000-4000-8000-000000000002', canLogin: true }),
    })
    const guard = new JwtAuthGuard(jwtService, makeReflector(false), mockUsersService)
    await expect(guard.canActivate(ctx)).resolves.toBe(true)
  })

  // mutation-gate closure (round 5): kills the `expiresAt > Date.now()` →
  // `expiresAt >= Date.now()` EqualityOperator mutant. At the EXACT
  // instant a cache entry expires, real code (`>`) treats it as expired
  // and re-fetches; the mutant (`>=`) treats the same instant as still
  // valid and skips the fetch — same boundary-testing pattern this file
  // already uses for `acceptPersonalEmailInvite`'s own `<` vs `<=`.
  it('cache: an entry expiring at the EXACT current instant is treated as expired, not reused (kills the `>` → `>=` mutant)', async () => {
    const payload = {
      id: '00000000-0000-0000-0000-00000000000a',
      email: 'a@b.com',
      role: 'JUNIOR',
      userEmailId: 'aaaaaaaa-0000-4000-8000-000000000003',
    }
    const token = jwtService.sign(payload)
    const mockFindUserEmailById = vi
      .fn()
      .mockResolvedValue({ id: 'aaaaaaaa-0000-4000-8000-000000000003', canLogin: true })
    const mockUsersService = baseUsersServiceStub({ findUserEmailById: mockFindUserEmailById })
    const guard = new JwtAuthGuard(jwtService, makeReflector(false), mockUsersService)

    const start = new Date('2026-01-01T00:00:00.000Z')
    vi.useFakeTimers()
    try {
      vi.setSystemTime(start)
      const { ctx: ctx1 } = makeCtxWithRequest({ jwt: token })
      await expect(guard.canActivate(ctx1)).resolves.toBe(true)
      expect(mockFindUserEmailById).toHaveBeenCalledTimes(1)

      // Advance to the EXACT millisecond the cached entry's expiresAt
      // (start + 60_000ms — CACHE_TTL_MS) equals `Date.now()`.
      vi.setSystemTime(new Date(start.getTime() + 60_000))
      const { ctx: ctx2 } = makeCtxWithRequest({ jwt: token })
      await expect(guard.canActivate(ctx2)).resolves.toBe(true)
      // Real code: `expiresAt > now` → `now > now` → false → NOT reused →
      // second DB call. The `>=` mutant would keep this at 1.
      expect(mockFindUserEmailById).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('two concurrent sessions for the SAME user through DIFFERENT rows do not share a cache verdict (WORK row valid, PERSONAL row revoked)', async () => {
    // Regression pin for CachedUserEmail's own doc: a userId-keyed cache
    // would let the first (valid) session's cached verdict answer for the
    // second (revoked) session too. Keying by userEmailId instead prevents
    // that — this test fails loudly if that keying regresses.
    const workPayload = {
      id: '00000000-0000-0000-0000-00000000000a',
      email: 'a@b.com',
      role: 'JUNIOR',
      userEmailId: 'aaaaaaaa-0000-4000-8000-0000000000aa',
    }
    const personalPayload = {
      id: '00000000-0000-0000-0000-00000000000a',
      email: 'a@b.com',
      role: 'JUNIOR',
      userEmailId: 'aaaaaaaa-0000-4000-8000-0000000000bb',
    }
    const workToken = jwtService.sign(workPayload)
    const personalToken = jwtService.sign(personalPayload)

    const mockFindUserEmailById = vi
      .fn()
      .mockImplementation((id: string) =>
        Promise.resolve(
          id === 'aaaaaaaa-0000-4000-8000-0000000000aa'
            ? { id, canLogin: true }
            : { id, canLogin: false },
        ),
      )
    const mockUsersService = baseUsersServiceStub({ findUserEmailById: mockFindUserEmailById })
    const guard = new JwtAuthGuard(jwtService, makeReflector(false), mockUsersService)

    const { ctx: workCtx } = makeCtxWithRequest({ jwt: workToken })
    await expect(guard.canActivate(workCtx)).resolves.toBe(true)

    const { ctx: personalCtx } = makeCtxWithRequest({ jwt: personalToken })
    await expect(guard.canActivate(personalCtx)).rejects.toThrow(UnauthorizedException)
  })
})

// ── #458: production accepts only `__Host-jwt` ────────────────────────────
//
// A plain `jwt` cookie can be planted from any sibling subdomain of the
// registrable domain (XSS on the landing, subdomain takeover, MITM on a
// plain-http sibling), so production must never honor it. The bounded
// production fallback to the plain name ended 2026-08-07 and was removed.
// Outside production the plain `jwt` name is the only name issued (`__Host-`
// needs HTTPS), so it must keep authenticating there.
describe('JwtAuthGuard — #458: production rejects the plain jwt cookie name', () => {
  const jwtService = new JwtService({ secret: TEST_SECRET })
  const originalNodeEnv = process.env.NODE_ENV

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv
  })

  function makeCtxWithRequest(cookies: Record<string, string>): ExecutionContext {
    const request: Record<string, unknown> = { cookies }
    return {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => ({}),
      getClass: () => ({}),
    } as unknown as ExecutionContext
  }

  it('PROD: a valid token sent only under the plain `jwt` name is rejected with 401', async () => {
    process.env.NODE_ENV = 'production'

    const payload = { id: '00000000-0000-0000-0000-000000000006', email: 'f@b.com', role: 'ADMIN' }
    const token = jwtService.sign(payload)
    const ctx = makeCtxWithRequest({ jwt: token })

    const guard = new JwtAuthGuard(jwtService, makeReflector(false), undefined)
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException)
  })

  it('PROD: a valid plain `jwt` does not rescue an invalid __Host-jwt (401)', async () => {
    process.env.NODE_ENV = 'production'
    const payload = { id: '00000000-0000-0000-0000-000000000009', email: 'i@b.com', role: 'ADMIN' }
    const ctx = makeCtxWithRequest({
      '__Host-jwt': 'not-a-valid-token',
      jwt: jwtService.sign(payload),
    })

    const guard = new JwtAuthGuard(jwtService, makeReflector(false), undefined)
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException)
  })

  it('PROD: __Host-jwt authenticates', async () => {
    process.env.NODE_ENV = 'production'

    const payload = { id: '00000000-0000-0000-0000-000000000007', email: 'g@b.com', role: 'ADMIN' }
    const token = jwtService.sign(payload)
    const ctx = makeCtxWithRequest({ '__Host-jwt': token })

    const guard = new JwtAuthGuard(jwtService, makeReflector(false), undefined)
    await expect(guard.canActivate(ctx)).resolves.toBe(true)
  })

  it('DEV/TEST: a request with no cookie jar at all is a 401, not a TypeError', async () => {
    process.env.NODE_ENV = 'test'
    const request: Record<string, unknown> = {}
    const ctx = {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => ({}),
      getClass: () => ({}),
    } as unknown as ExecutionContext

    const guard = new JwtAuthGuard(jwtService, makeReflector(false), undefined)
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException)
  })

  it('DEV/TEST: the plain `jwt` cookie authenticates (it is the only name issued there)', async () => {
    process.env.NODE_ENV = 'test'

    const payload = { id: '00000000-0000-0000-0000-000000000008', email: 'h@b.com', role: 'ADMIN' }
    const token = jwtService.sign(payload)
    const ctx = makeCtxWithRequest({ jwt: token })

    const guard = new JwtAuthGuard(jwtService, makeReflector(false), undefined)
    await expect(guard.canActivate(ctx)).resolves.toBe(true)
  })
})

describe('JwtAuthGuard: an impersonated session depends on the ADMIN behind it', () => {
  const jwtService = new JwtService({ secret: TEST_SECRET })
  const TARGET = { id: '00000000-0000-4000-8000-00000000000a', role: 'JUNIOR', archivedAt: null }
  const ADMIN = { id: '00000000-0000-4000-8000-00000000000b', role: 'ADMIN', archivedAt: null }
  const ADMIN_EMAIL_ID = 'aaaaaaaa-0000-4000-8000-000000000001'

  function setup(
    admin: object | undefined,
    { canLogin = true, emailId = ADMIN_EMAIL_ID as string | null } = {},
  ) {
    const findById = vi.fn((id: string) => Promise.resolve(id === TARGET.id ? TARGET : admin))
    const findUserEmailById = vi.fn().mockResolvedValue({ id: ADMIN_EMAIL_ID, canLogin })
    const token = jwtService.sign({
      id: TARGET.id,
      email: 'target@b.com',
      role: TARGET.role,
      impersonatorId: ADMIN.id,
      impersonatorUserEmailId: emailId ?? undefined,
    })
    const guard = new JwtAuthGuard(jwtService, makeReflector(false), {
      findById,
      findUserEmailById,
    } as unknown as UsersService)
    return {
      findById,
      findUserEmailById,
      activate: () => guard.canActivate(makeCtx({ jwt: token })),
    }
  }

  it('goes on while the ADMIN is active, with one lookup per user inside the cache time', async () => {
    const { activate, findById, findUserEmailById } = setup(ADMIN)
    await expect(activate()).resolves.toBe(true)
    await expect(activate()).resolves.toBe(true)
    expect(findById.mock.calls).toEqual([[TARGET.id], [ADMIN.id]])
    expect(findUserEmailById.mock.calls).toEqual([[ADMIN_EMAIL_ID]])
  })

  it.each([
    ['archived', { ...ADMIN, archivedAt: new Date('2026-12-01T00:00:00Z') }],
    ['demoted', { ...ADMIN, role: 'SENIOR' }],
    ['deleted', undefined],
  ])('is refused on every request once the ADMIN is %s', async (_case, admin) => {
    const { activate } = setup(admin)
    await expect(activate()).rejects.toThrow(UnauthorizedException)
    await expect(activate()).rejects.toThrow(UnauthorizedException)
  })

  it('is refused once a demotion of the ADMIN is a full cache time old', async () => {
    vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z') })
    try {
      const { activate, findById } = setup(ADMIN)
      await expect(activate()).resolves.toBe(true)
      findById.mockImplementation((id) =>
        Promise.resolve(id === TARGET.id ? TARGET : { ...ADMIN, role: 'SENIOR' }),
      )
      vi.advanceTimersByTime(59_999)
      await expect(activate()).resolves.toBe(true)
      vi.advanceTimersByTime(1)
      await expect(activate()).rejects.toThrow(UnauthorizedException)
    } finally {
      vi.useRealTimers()
    }
  })

  it('looks up no address when the token names none', async () => {
    const { activate, findUserEmailById } = setup(ADMIN, { emailId: null })
    await expect(activate()).resolves.toBe(true)
    expect(findUserEmailById).not.toHaveBeenCalled()
  })

  it('is refused once the address the ADMIN signed in with may not log in', async () => {
    const { activate } = setup(ADMIN, { canLogin: false })
    await expect(activate()).rejects.toThrow(UnauthorizedException)
  })
})
