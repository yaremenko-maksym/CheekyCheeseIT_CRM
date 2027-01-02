/**
 * Unit tests for AuditInterceptor — no DB, no NestJS runtime.
 *
 * Strategy: mock AuditLogService and UsersService with vi.fn(), then call
 * `intercept()` directly and await the Observable the handler emits.
 * The tests verify point 2: when legalFullName changes, two audit records are
 * written — one `legal_name_change` and one generic action — and both carry
 * the redacted token (point 1 enforced by the real AuditLogService.diff).
 */
import { describe, expect, it, vi, beforeEach, type Mock } from 'vitest'
import { DrizzleQueryError } from 'drizzle-orm'
import { of, lastValueFrom, throwError } from 'rxjs'
import { HttpException, HttpStatus, type CallHandler, type ExecutionContext } from '@nestjs/common'
import type { Reflector } from '@nestjs/core'
import { apiError } from '../api-error'
import { captureRejection } from '../testing/capture-rejection'
import { AuditInterceptor } from './audit.interceptor'
import { AuditLogService, REDACTED_TOKEN } from '../../users/audit-log.service'
import type { AuditChange } from '@crm/shared'

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeUser(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-uuid',
    email: 'test@example.com',
    displayName: 'Test User',
    role: 'SENIOR',
    legalFullName: 'Іваненко Іван',
    phone: null,
    telegram: null,
    googleId: 'gid',
    walletUsdtErc20: null,
    walletUsdtLabel: null,
    bankUahRecipient: null,
    bankUahIban: null,
    bankUahRnokpp: null,
    bankUahBankName: null,
    ...overrides,
  }
}

function makeExecutionContext(userId: string, targetId?: string): ExecutionContext {
  const request = {
    user: { id: userId, role: 'ADMIN' },
    params: targetId ? { id: targetId } : {},
  }
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => ({}),
  } as unknown as ExecutionContext
}

function makeCallHandler(): CallHandler {
  return { handle: () => of('response') }
}

// ── Setup ─────────────────────────────────────────────────────────────────────

describe('AuditInterceptor — legal_name_change (point 2)', () => {
  let interceptor: AuditInterceptor
  let auditLogService: AuditLogService
  let usersService: { findById: ReturnType<typeof vi.fn> }
  let reflector: Reflector
  let recordSpy: Mock<AuditLogService['record']>

  beforeEach(() => {
    recordSpy = vi.fn<AuditLogService['record']>().mockResolvedValue(undefined)

    // Use the real AuditLogService.diff to get correct PII-redaction (point 1)
    // but mock only the DB-dependent `record()` method.
    auditLogService = new AuditLogService(null as never)
    auditLogService.record = recordSpy

    usersService = { findById: vi.fn() }

    reflector = {
      get: vi.fn().mockReturnValue('profile_edit'),
    } as unknown as Reflector

    interceptor = new AuditInterceptor(reflector, auditLogService, usersService as never)
  })

  it('writes two records when legalFullName changes: legal_name_change then generic', async () => {
    const before = makeUser({ legalFullName: 'Іваненко Іван' })
    const after = makeUser({ legalFullName: 'Петренко Петро' })

    usersService.findById
      .mockResolvedValueOnce(before) // snapshot before
      .mockResolvedValueOnce(after) // snapshot after

    const ctx = makeExecutionContext('actor-uuid', 'user-uuid')
    const observable = await interceptor.intercept(ctx, makeCallHandler())
    await lastValueFrom(observable)

    expect(recordSpy).toHaveBeenCalledTimes(2)

    // First call: dedicated legal_name_change
    const firstCall = recordSpy.mock.calls[0]![0] as {
      action: string
      changes: Record<string, AuditChange>
    }
    expect(firstCall.action).toBe('legal_name_change')
    expect(firstCall.changes).toHaveProperty('legalFullName')
    // Values must be redacted (point 1 enforced by real diff())
    expect(firstCall.changes['legalFullName']!.before).toBe(REDACTED_TOKEN)
    expect(firstCall.changes['legalFullName']!.after).toBe(REDACTED_TOKEN)

    // Second call: generic profile_edit
    const secondCall = recordSpy.mock.calls[1]![0] as {
      action: string
      changes: Record<string, AuditChange>
    }
    expect(secondCall.action).toBe('profile_edit')
    expect(secondCall.changes).toHaveProperty('legalFullName')
    expect(secondCall.changes['legalFullName']!.before).toBe(REDACTED_TOKEN)
    expect(secondCall.changes['legalFullName']!.after).toBe(REDACTED_TOKEN)
  })

  it('writes only one record when legalFullName does NOT change', async () => {
    const before = makeUser({ displayName: 'Old Name', legalFullName: 'Іваненко Іван' })
    const after = makeUser({ displayName: 'New Name', legalFullName: 'Іваненко Іван' })

    usersService.findById.mockResolvedValueOnce(before).mockResolvedValueOnce(after)

    const ctx = makeExecutionContext('actor-uuid', 'user-uuid')
    const observable = await interceptor.intercept(ctx, makeCallHandler())
    await lastValueFrom(observable)

    expect(recordSpy).toHaveBeenCalledTimes(1)
    const call = recordSpy.mock.calls[0]![0] as { action: string }
    expect(call.action).toBe('profile_edit')
  })

  it('writes zero records when nothing changed', async () => {
    const user = makeUser()
    usersService.findById.mockResolvedValueOnce(user).mockResolvedValueOnce(user)

    const ctx = makeExecutionContext('actor-uuid', 'user-uuid')
    const observable = await interceptor.intercept(ctx, makeCallHandler())
    await lastValueFrom(observable)

    // record() early-returns on empty changes — it is never called
    expect(recordSpy).not.toHaveBeenCalled()
  })

  it('skips interception when no action decorator found', async () => {
    ;(reflector.get as ReturnType<typeof vi.fn>).mockReturnValue(undefined)

    usersService.findById.mockResolvedValue(makeUser())

    const ctx = makeExecutionContext('actor-uuid', 'user-uuid')
    const observable = await interceptor.intercept(ctx, makeCallHandler())
    await lastValueFrom(observable)

    expect(recordSpy).not.toHaveBeenCalled()
  })

  // ── LOW-5: warn log when @AuditLog set but targetId unresolvable ──────────

  it('LOW-5: logs a warning when @AuditLog action is set but targetId cannot be resolved', async () => {
    // Route has @AuditLog decorator but params.id is missing and actor is absent —
    // simulates a misconfigured handler (e.g. route missing :id param).
    const request = {
      user: undefined as undefined,
      params: {} as Record<string, string>,
    }
    const ctx = {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => ({}),
    } as unknown as ExecutionContext

    const warnSpy = vi.spyOn(interceptor['logger'], 'warn').mockImplementation(() => {})

    const observable = await interceptor.intercept(ctx, makeCallHandler())
    await lastValueFrom(observable)

    // Must have logged a warning about misconfiguration
    expect(warnSpy).toHaveBeenCalledOnce()
    expect(warnSpy.mock.calls[0]![0]).toContain('@AuditLog')
    expect(warnSpy.mock.calls[0]![0]).toContain('targetId could not be resolved')
    // record() must not have been called — audit skip
    expect(recordSpy).not.toHaveBeenCalled()
  })

  it('legal_name_change entry contains ONLY legalFullName in its changes map', async () => {
    const before = makeUser({ legalFullName: 'Іваненко Іван', displayName: 'Same' })
    const after = makeUser({ legalFullName: 'Петренко Петро', displayName: 'Same' })

    usersService.findById.mockResolvedValueOnce(before).mockResolvedValueOnce(after)

    const ctx = makeExecutionContext('actor-uuid', 'user-uuid')
    const observable = await interceptor.intercept(ctx, makeCallHandler())
    await lastValueFrom(observable)

    const firstCall = recordSpy.mock.calls[0]![0] as {
      action: string
      changes: Record<string, AuditChange>
    }
    expect(firstCall.action).toBe('legal_name_change')
    expect(Object.keys(firstCall.changes)).toEqual(['legalFullName'])
  })

  // ── MED-3: best-effort audit — record() failure must not propagate ────────

  it('MED-3: returns response even when record() throws (best-effort audit)', async () => {
    // Simulate DB outage: record() always rejects
    recordSpy.mockRejectedValue(new Error('DB connection lost'))

    const before = makeUser({ displayName: 'Old Name' })
    const after = makeUser({ displayName: 'New Name' })

    usersService.findById.mockResolvedValueOnce(before).mockResolvedValueOnce(after)

    // Spy on logger.error to verify the error is logged (not silently swallowed)
    const loggerErrorSpy = vi.spyOn(interceptor['logger'], 'error').mockImplementation(() => {})

    const ctx = makeExecutionContext('actor-uuid', 'user-uuid')
    const observable = await interceptor.intercept(ctx, makeCallHandler())

    // Must resolve without throwing even though record() failed
    const result = await lastValueFrom(observable)
    expect(result).toBe('response')

    // Error must be logged loudly
    expect(loggerErrorSpy).toHaveBeenCalledOnce()
    expect(loggerErrorSpy.mock.calls[0]![0]).toContain('Failed to persist audit record')
  })

  it('a failed audit insert is logged through the shared log helpers, without parameter values', async () => {
    const cause = Object.assign(new Error('null value: private-value'), {
      name: 'PostgresError',
      code: '23502',
      detail: 'Failing row contains (private-value).',
      table_name: 'audit_log',
    })
    recordSpy.mockRejectedValue(
      new DrizzleQueryError('insert into "audit_log" values ($1)', ['private-value'], cause),
    )
    usersService.findById
      .mockResolvedValueOnce(makeUser({ displayName: 'Old Name' }))
      .mockResolvedValueOnce(makeUser({ displayName: 'New Name' }))
    const logged = vi.spyOn(interceptor['logger'], 'error').mockImplementation(() => undefined)

    const ctx = makeExecutionContext('actor-uuid', 'user-uuid')
    expect(await lastValueFrom(await interceptor.intercept(ctx, makeCallHandler()))).toBe(
      'response',
    )

    expect(logged).toHaveBeenCalledOnce()
    const [message, stack] = logged.mock.calls[0]! as [string, string]
    expect(message).toMatch(
      /^\[AuditInterceptor\] Failed to persist audit record for target=user-uuid action=profile_edit\. .*23502/,
    )
    expect(stack).toMatch(/^Error\n\s+at /)
    expect(message + stack).not.toContain('private-value')
  })

  // ── MED (security-audit authz-hardening): impersonation attribution ───────
  //
  // Under impersonation, req.user (the JWT payload — see jwt.guard.ts) carries
  // `id` = the TARGET being impersonated and `impersonatorId` = the real ADMIN
  // operator. Before the fix, actorId was always `actor?.id` — so every action
  // an admin performed WHILE impersonating was attributed to the victim, not
  // the admin. The fix corrects actorId to the real operator and marks the
  // row so it is distinguishable from a real self-edit by the target.

  it('IMPERSONATION: actorId is the ORIGINAL ADMIN (impersonatorId), not the impersonated target', async () => {
    const before = makeUser({ displayName: 'Old Name' })
    const after = makeUser({ displayName: 'New Name' })
    usersService.findById.mockResolvedValueOnce(before).mockResolvedValueOnce(after)

    // req.user.id = the impersonated TARGET; impersonatorId = the real admin.
    const request = {
      user: { id: 'target-uuid', role: 'SENIOR', impersonatorId: 'admin-uuid' },
      params: { id: 'user-uuid' },
    }
    const ctx = {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => ({}),
    } as unknown as ExecutionContext

    const observable = await interceptor.intercept(ctx, makeCallHandler())
    await lastValueFrom(observable)

    expect(recordSpy).toHaveBeenCalledTimes(1)
    const call = recordSpy.mock.calls[0]![0] as { actorId: string | null }
    // The row must be attributed to the REAL operator (the admin), not the
    // impersonated victim ('target-uuid').
    expect(call.actorId).toBe('admin-uuid')
  })

  it('IMPERSONATION: changes carry an impersonation flag so the row is distinguishable from a real self-edit', async () => {
    const before = makeUser({ displayName: 'Old Name' })
    const after = makeUser({ displayName: 'New Name' })
    usersService.findById.mockResolvedValueOnce(before).mockResolvedValueOnce(after)

    const request = {
      user: { id: 'target-uuid', role: 'SENIOR', impersonatorId: 'admin-uuid' },
      params: { id: 'user-uuid' },
    }
    const ctx = {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => ({}),
    } as unknown as ExecutionContext

    const observable = await interceptor.intercept(ctx, makeCallHandler())
    await lastValueFrom(observable)

    const call = recordSpy.mock.calls[0]![0] as { changes: Record<string, AuditChange> }
    expect(call.changes).toHaveProperty('__impersonation')
    expect(call.changes['__impersonation']).toEqual({ before: null, after: true })
  })

  it('REGRESSION: a normal (non-impersonated) actor gets actorId=actor.id and NO impersonation flag', async () => {
    const before = makeUser({ displayName: 'Old Name' })
    const after = makeUser({ displayName: 'New Name' })
    usersService.findById.mockResolvedValueOnce(before).mockResolvedValueOnce(after)

    // makeExecutionContext's request.user has no impersonatorId.
    const ctx = makeExecutionContext('actor-uuid', 'user-uuid')
    const observable = await interceptor.intercept(ctx, makeCallHandler())
    await lastValueFrom(observable)

    const call = recordSpy.mock.calls[0]![0] as {
      actorId: string | null
      changes: Record<string, AuditChange>
    }
    expect(call.actorId).toBe('actor-uuid')
    expect(call.changes).not.toHaveProperty('__impersonation')
  })

  it.each([
    ['before', undefined, makeUser()],
    ['after', makeUser(), undefined],
  ])('the row read %s the write is missing: the answer stands, no row', async (_name, b, a) => {
    usersService.findById.mockResolvedValueOnce(b).mockResolvedValueOnce(a)
    const observable = await interceptor.intercept(
      makeExecutionContext('actor-uuid', 'user-uuid'),
      makeCallHandler(),
    )
    expect(await lastValueFrom(observable)).toBe('response')
    expect(recordSpy).not.toHaveBeenCalled()
  })

  it.each([
    ['no session user', undefined, null, {}],
    [
      'an impersonating admin',
      { id: 'user-uuid', role: 'SENIOR', impersonatorId: 'admin-uuid' },
      'admin-uuid',
      { __impersonation: { before: null, after: true } },
    ],
  ])('a legal name change by %s: both rows carry the actor', async (_name, user, actorId, flag) => {
    usersService.findById
      .mockResolvedValueOnce(makeUser({ legalFullName: 'Іваненко Іван' }))
      .mockResolvedValueOnce(makeUser({ legalFullName: 'Петренко Петро' }))
    const ctx = makeExecutionContext('actor-uuid', 'user-uuid')
    ctx.switchToHttp().getRequest<{ user: unknown }>().user = user
    await lastValueFrom(await interceptor.intercept(ctx, makeCallHandler()))

    const changes = {
      legalFullName: { before: REDACTED_TOKEN, after: REDACTED_TOKEN },
      ...flag,
    }
    expect(recordSpy.mock.calls).toEqual([
      [{ actorId, targetId: 'user-uuid', action: 'legal_name_change', changes }],
      [{ actorId, targetId: 'user-uuid', action: 'profile_edit', changes }],
    ])
  })

  describe('the handler answers USER_SAVED_VIEW_UNAVAILABLE (#1880)', () => {
    const saved = apiError('USER_SAVED_VIEW_UNAVAILABLE', HttpStatus.INTERNAL_SERVER_ERROR)
    const run = async (err: unknown, user?: Record<string, unknown>) => {
      const ctx = makeExecutionContext('actor-uuid', 'user-uuid')
      if (user) ctx.switchToHttp().getRequest<{ user: unknown }>().user = user
      const observable = await interceptor.intercept(ctx, { handle: () => throwError(() => err) })
      return captureRejection(() => lastValueFrom(observable))
    }
    const edited = () =>
      usersService.findById
        .mockResolvedValueOnce(makeUser({ role: 'JUNIOR' }))
        .mockResolvedValueOnce(makeUser({ role: 'HR' }))

    it('the interceptor also records the row for this code and rethrows it unchanged', async () => {
      edited()
      expect(await run(saved)).toBe(saved)
      expect(recordSpy).toHaveBeenCalledExactlyOnceWith({
        actorId: 'actor-uuid',
        targetId: 'user-uuid',
        action: 'profile_edit',
        changes: { role: { before: 'JUNIOR', after: 'HR' } },
      })
    })

    it('the row carries the original admin and the flag under impersonation', async () => {
      edited()
      const user = { id: 'user-uuid', role: 'SENIOR', impersonatorId: 'admin-uuid' }
      expect(await run(saved, user)).toBe(saved)
      expect(recordSpy).toHaveBeenCalledExactlyOnceWith({
        actorId: 'admin-uuid',
        targetId: 'user-uuid',
        action: 'profile_edit',
        changes: {
          role: { before: 'JUNIOR', after: 'HR' },
          __impersonation: { before: null, after: true },
        },
      })
    })

    it.each([
      ['another code', apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)],
      ['a text response', new HttpException('USER_SAVED_VIEW_UNAVAILABLE', 500)],
      ['a plain error', new Error('boom')],
      ['a foreign value with the same code', { code: 'USER_SAVED_VIEW_UNAVAILABLE' }],
    ])('%s: rethrown, no second read and no row', async (_name, err) => {
      edited()
      expect(await run(err)).toBe(err)
      expect(usersService.findById).toHaveBeenCalledOnce()
      expect(recordSpy).not.toHaveBeenCalled()
    })
  })

  describe('the read of the target after the write fails', () => {
    const saved = apiError('USER_SAVED_VIEW_UNAVAILABLE', HttpStatus.INTERNAL_SERVER_ERROR)
    const flag = { __impersonation: { before: null, after: true } }

    it.each([
      ['the answer of the handler', undefined, 'admin-uuid', flag],
      ['the answer of the handler', undefined, 'actor-uuid', {}],
      ['the saved-view error', saved, 'admin-uuid', flag],
      ['the saved-view error', saved, 'actor-uuid', {}],
    ])('the caller gets %s, the row says so (%#)', async (_name, err, actorId, extra) => {
      usersService.findById
        .mockResolvedValueOnce(makeUser())
        .mockRejectedValueOnce(new Error('private-value'))
      const logged = vi.spyOn(interceptor['logger'], 'error').mockImplementation(() => undefined)
      const ctx = makeExecutionContext('actor-uuid', 'user-uuid')
      if (actorId === 'admin-uuid') {
        ctx.switchToHttp().getRequest<{ user: unknown }>().user = {
          id: 'user-uuid',
          role: 'SENIOR',
          impersonatorId: actorId,
        }
      }
      const handle = () => (err ? throwError(() => err) : of('response'))
      const observable = await interceptor.intercept(ctx, { handle })

      expect(await lastValueFrom(observable).catch((e: unknown) => e)).toBe(err ?? 'response')
      expect(recordSpy).toHaveBeenCalledExactlyOnceWith({
        actorId,
        targetId: 'user-uuid',
        action: 'profile_edit',
        changes: { __afterUnread: { before: null, after: true }, ...extra },
      })
      expect(logged).toHaveBeenCalledOnce()
      const [message, stack] = logged.mock.calls[0]! as [string, string]
      expect(message).toBe(
        '[AuditInterceptor] User write saved, but its state after the write could not be read (action=profile_edit).',
      )
      expect(stack).toMatch(/^Error\n\s+at /)
      expect(stack).not.toContain('private-value')
    })
  })
})
