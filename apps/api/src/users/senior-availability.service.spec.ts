/**
 * Unit spec for `SeniorAvailabilityService` (PR #1337 CR-L): the viewer → target rule, the read
 * mapping and the audited write, against a fake DB. The same rule on a real DB is pinned by
 * `senior-availability-rbac.integration.spec.ts`; the HTTP guard chain by
 * `senior-availability.controller.integration.spec.ts`.
 */
import { ForbiddenException, HttpException } from '@nestjs/common'
import { eq, sql, type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { seniorAvailability, users } from '../database/schema'
import { ZodError } from 'zod'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatabaseService } from '../database/database.service'
import type { AuditLogService } from './audit-log.service'
import { SeniorAvailabilityService, toAvailabilityDto } from './senior-availability.service'
import { getManagerScope, isExclusivelyMine } from '../common/manager-scope'
import { lockExclusiveForManager } from '../common/manager-write-lock'
import { loadUserById } from './user-read.util'

vi.mock('./user-read.util', () => ({ loadUserById: vi.fn() }))
vi.mock('../common/manager-scope', () => ({ getManagerScope: vi.fn(), isExclusivelyMine: vi.fn() }))
vi.mock('../common/manager-write-lock', () => ({ lockExclusiveForManager: vi.fn() }))

const dialect = new PgDialect()

/** The row `lockExclusiveForManager` returns for a senior still an active SENIOR. */
const LOCKED_SENIOR = { role: 'SENIOR', archivedAt: null }

const ADMIN = '5a110014-0000-4000-bb00-0000000000a1'
const SEN_A = '5a110014-0000-4000-bb00-0000000000a2'
const SEN_B = '5a110014-0000-4000-bb00-0000000000a3'
const HR = '5a110014-0000-4000-bb00-0000000000a4'
const MGR = '5a110014-0000-4000-bb00-0000000000a6'
const SEN_GONE = '5a110014-0000-4000-bb00-0000000000a8'

type Role = 'ADMIN' | 'SENIOR' | 'HR' | 'JUNIOR' | 'MANAGER'
const PEOPLE: Record<string, { id: string; role: Role; archivedAt: Date | null }> = {
  [ADMIN]: { id: ADMIN, role: 'ADMIN', archivedAt: null },
  [SEN_A]: { id: SEN_A, role: 'SENIOR', archivedAt: null },
  [SEN_B]: { id: SEN_B, role: 'SENIOR', archivedAt: null },
  [HR]: { id: HR, role: 'HR', archivedAt: null },
  [MGR]: { id: MGR, role: 'MANAGER', archivedAt: null },
  [SEN_GONE]: { id: SEN_GONE, role: 'SENIOR', archivedAt: new Date('2026-10-01T00:00:00Z') },
}

let storedRows: { status: 'FREE' | 'BUSY'; availableFrom: string | null }[]
const inserted: unknown[] = []
const upsertSet: unknown[] = []
const record = vi.fn()

function fakeConn() {
  return {
    // projects like SQL does: only the selected columns come back
    select: (cols: Record<string, unknown>) => ({
      from: () => ({
        where: () => {
          const rows = Promise.resolve(
            storedRows.map((r) =>
              Object.fromEntries(Object.keys(cols).map((k) => [k, r[k as keyof typeof r]])),
            ),
          )
          // a `.for('update')` lock reads the same rows
          return Object.assign(rows, { for: () => rows })
        },
      }),
    }),
    insert: () => ({
      values: (v: unknown) => {
        inserted.push(v)
        return {
          onConflictDoUpdate: (o: { set: unknown }) => {
            upsertSet.push(o.set)
            return Promise.resolve()
          },
        }
      },
    }),
  }
}

function makeService(tx: unknown = fakeConn()) {
  const conn = fakeConn()
  const db = {
    db: { ...conn, transaction: (cb: (tx: unknown) => Promise<unknown>) => cb(tx) },
  } as unknown as DatabaseService
  return new SeniorAvailabilityService(db, { record } as unknown as AuditLogService)
}

const outcome = async (run: () => Promise<unknown>) => {
  try {
    return { ok: await run() }
  } catch (e) {
    if (e instanceof ZodError) return 'zod'
    if (e instanceof HttpException) return e.getStatus()
    throw e
  }
}

beforeEach(() => {
  vi.mocked(loadUserById).mockReset()
  vi.mocked(loadUserById).mockImplementation((_db, id) =>
    Promise.resolve(PEOPLE[id] as Awaited<ReturnType<typeof loadUserById>>),
  )
  storedRows = []
  inserted.length = 0
  upsertSet.length = 0
  record.mockReset()
  // the MANAGER reads SEN_A, SEN_B, HR and SEN_GONE; only SEN_A (and SEN_GONE) are exclusively his
  vi.mocked(getManagerScope).mockReset()
  vi.mocked(getManagerScope).mockResolvedValue({
    readableUserIds: new Set([SEN_A, SEN_B, HR, SEN_GONE]),
  })
  vi.mocked(isExclusivelyMine).mockReset()
  vi.mocked(isExclusivelyMine).mockImplementation((_db, _mgr, id) =>
    Promise.resolve(id === SEN_A || id === SEN_GONE),
  )
  vi.mocked(lockExclusiveForManager).mockReset()
  vi.mocked(lockExclusiveForManager).mockResolvedValue(LOCKED_SENIOR)
})

describe('toAvailabilityDto', () => {
  it('no row is null; BUSY drops any day; FREE keeps its day; FREE without a day is null', () => {
    expect(toAvailabilityDto(undefined)).toBeNull()
    expect(toAvailabilityDto({ status: 'BUSY', availableFrom: '2026-11-01' })).toEqual({
      status: 'BUSY',
    })
    expect(toAvailabilityDto({ status: 'FREE', availableFrom: '2026-11-01' })).toEqual({
      status: 'FREE',
      availableFrom: '2026-11-01',
    })
    expect(toAvailabilityDto({ status: 'FREE', availableFrom: null })).toBeNull()
  })
})

describe('SeniorAvailabilityService.get', () => {
  it('SENIOR → self reads the stored value', async () => {
    storedRows = [{ status: 'FREE', availableFrom: '2026-11-01' }]
    expect(await makeService().get(SEN_A, SEN_A)).toEqual({
      status: 'FREE',
      availableFrom: '2026-11-01',
    })
  })

  it('ADMIN → an active senior reads it; never set is null', async () => {
    expect(await makeService().get(ADMIN, SEN_B)).toBeNull()
  })

  it.each([
    ['SENIOR → another senior', SEN_A, SEN_B],
    ['HR → a senior', HR, SEN_B],
    ['HR → self', HR, HR],
    ['an unknown viewer', '5a110014-0000-4000-bb00-0000000000ee', SEN_A],
  ])('%s: 403, decided before the target is read', async (_what, viewer, target) => {
    expect(await outcome(() => makeService().get(viewer, target))).toBe(403)
    expect(vi.mocked(loadUserById)).toHaveBeenCalledTimes(1)
  })

  it('an archived viewer is refused even on self', async () => {
    vi.mocked(loadUserById).mockResolvedValue({
      ...PEOPLE[SEN_A],
      archivedAt: new Date('2026-10-01T00:00:00Z'),
    } as Awaited<ReturnType<typeof loadUserById>>)
    await expect(makeService().get(SEN_A, SEN_A)).rejects.toBeInstanceOf(ForbiddenException)
  })

  it.each([
    ['a non-senior', HR],
    ['a missing user', '5a110014-0000-4000-bb00-0000000000ff'],
  ])('ADMIN → %s: 404', async (_what, target) => {
    expect(await outcome(() => makeService().get(ADMIN, target))).toBe(404)
  })

  it('ADMIN → an archived senior: 404', async () => {
    vi.mocked(loadUserById).mockImplementation((_db, id) =>
      Promise.resolve(
        (id === SEN_B
          ? { ...PEOPLE[SEN_B], archivedAt: new Date('2026-10-01T00:00:00Z') }
          : PEOPLE[id]) as Awaited<ReturnType<typeof loadUserById>>,
      ),
    )
    expect(await outcome(() => makeService().get(ADMIN, SEN_B))).toBe(404)
  })
})

describe('SeniorAvailabilityService.set', () => {
  it('SENIOR → self FREE: upserts the day and audits the change with the senior as actor', async () => {
    const free = { status: 'FREE', availableFrom: '2026-12-01' }
    expect(await outcome(() => makeService().set(SEN_A, SEN_A, free))).toEqual({ ok: free })
    expect(inserted).toEqual([{ userId: SEN_A, status: 'FREE', availableFrom: '2026-12-01' }])
    expect(upsertSet[0]).toMatchObject({ status: 'FREE', availableFrom: '2026-12-01' })
    // an update stamps the row with the database clock
    expect((upsertSet[0] as { updatedAt: unknown }).updatedAt).toEqual(sql`now()`)
    expect(record).toHaveBeenCalledTimes(1)
    expect(record.mock.calls[0]![0]).toEqual({
      actorId: SEN_A,
      targetId: SEN_A,
      action: 'availability_change',
      changes: { availability: { before: null, after: free } },
    })
    // inside the write's transaction, never a bare connection
    expect(record.mock.calls[0]![1]).toBeDefined()
  })

  it('ADMIN → another senior BUSY: the day is cleared and the ADMIN is the audited actor', async () => {
    storedRows = [{ status: 'FREE', availableFrom: '2026-11-01' }]
    await makeService().set(ADMIN, SEN_B, { status: 'BUSY' })
    expect(inserted).toEqual([{ userId: SEN_B, status: 'BUSY', availableFrom: null }])
    expect(upsertSet[0]).toMatchObject({ status: 'BUSY', availableFrom: null })
    expect(record.mock.calls[0]![0]).toEqual({
      actorId: ADMIN,
      targetId: SEN_B,
      action: 'availability_change',
      changes: {
        availability: {
          before: { status: 'FREE', availableFrom: '2026-11-01' },
          after: { status: 'BUSY' },
        },
      },
    })
  })

  it('an ADMIN impersonating a senior is the audited actor, and the row is marked', async () => {
    await makeService().set(SEN_A, SEN_A, { status: 'BUSY' }, ADMIN)
    expect(record.mock.calls[0]![0]).toEqual({
      actorId: ADMIN,
      targetId: SEN_A,
      action: 'availability_change',
      changes: {
        availability: { before: null, after: { status: 'BUSY' } },
        __impersonation: { before: null, after: true },
      },
    })
  })

  it('saving the value already stored writes no audit row', async () => {
    storedRows = [{ status: 'BUSY', availableFrom: null }]
    await makeService().set(SEN_A, SEN_A, { status: 'BUSY' })
    expect(inserted).toHaveLength(1)
    expect(record).not.toHaveBeenCalled()
  })

  it('a forbidden viewer: 403, nothing written or audited', async () => {
    expect(await outcome(() => makeService().set(HR, SEN_B, { status: 'BUSY' }))).toBe(403)
    expect(inserted).toEqual([])
    expect(record).not.toHaveBeenCalled()
  })

  it('a malformed body is refused before any read', async () => {
    expect(await outcome(() => makeService().set(SEN_A, SEN_A, { status: 'FREE' }))).toBe('zod')
    expect(vi.mocked(loadUserById)).not.toHaveBeenCalled()
    expect(inserted).toEqual([])
  })
})

describe('SeniorAvailabilityService — MANAGER (issue #1615 group 2, owner 2026-12-10)', () => {
  it('reads a senior in his read scope, exclusive or not', async () => {
    storedRows = [{ status: 'BUSY', availableFrom: null }]
    expect(await makeService().get(MGR, SEN_A)).toEqual({ status: 'BUSY' })
    expect(await makeService().get(MGR, SEN_B)).toEqual({ status: 'BUSY' })
    expect(vi.mocked(getManagerScope)).toHaveBeenCalledWith(expect.anything(), MGR)
    expect(vi.mocked(isExclusivelyMine)).not.toHaveBeenCalled()
  })

  it.each([
    ['a senior outside his read scope', '5a110014-0000-4000-bb00-0000000000a9'],
    ['a non-senior he reads', HR],
    ['an archived senior he reads', SEN_GONE],
    ['a missing user', '5a110014-0000-4000-bb00-0000000000ff'],
  ])('read of %s: 403 (no 404, existence stays hidden)', async (_what, target) => {
    if (target === '5a110014-0000-4000-bb00-0000000000a9') {
      vi.mocked(loadUserById).mockImplementation((_db, id) =>
        Promise.resolve(
          (id === target ? { id, role: 'SENIOR', archivedAt: null } : PEOPLE[id]) as Awaited<
            ReturnType<typeof loadUserById>
          >,
        ),
      )
    }
    expect(await outcome(() => makeService().get(MGR, target))).toBe(403)
  })

  it('sets his exclusive senior, audited with him as the actor', async () => {
    expect(await makeService().set(MGR, SEN_A, { status: 'BUSY' })).toEqual({ status: 'BUSY' })
    expect(vi.mocked(isExclusivelyMine)).toHaveBeenCalledWith(expect.anything(), MGR, SEN_A)
    expect(vi.mocked(getManagerScope)).not.toHaveBeenCalled()
    expect(inserted).toHaveLength(1)
    expect(record.mock.calls[0]![0]).toMatchObject({ actorId: MGR, targetId: SEN_A })
  })

  it.each([
    ['a senior he reads but shares', SEN_B],
    ['a non-senior', HR],
    ['an archived senior, even an exclusive one', SEN_GONE],
    ['a missing user', '5a110014-0000-4000-bb00-0000000000ff'],
  ])('write to %s: 403, nothing written or audited', async (_what, target) => {
    expect(await outcome(() => makeService().set(MGR, target, { status: 'BUSY' }))).toBe(403)
    expect(inserted).toEqual([])
    expect(record).not.toHaveBeenCalled()
  })

  it('CR-H-1: a MANAGER write locks the senior on the transaction handle, before the row is read', async () => {
    const calls: string[] = []
    const tx = {
      ...fakeConn(),
      select: (cols: Record<string, unknown>) => (calls.push('read'), fakeConn().select(cols)),
    }
    vi.mocked(lockExclusiveForManager).mockImplementation(async (handle, actor, id) => {
      calls.push(
        (handle as unknown) === tx && actor.id === MGR && actor.role === 'MANAGER' && id === SEN_A
          ? 'lock'
          : 'lock:?',
      )
      return LOCKED_SENIOR
    })
    expect(await makeService(tx).set(MGR, SEN_A, { status: 'BUSY' })).toEqual({ status: 'BUSY' })
    expect(calls).toEqual(['lock', 'read'])
    expect(inserted).toHaveLength(1)
  })

  it.each([
    ['no longer a senior', { role: 'HR', archivedAt: null }],
    ['archived meanwhile', { role: 'SENIOR', archivedAt: new Date('2026-10-01T00:00:00Z') }],
    ['gone', undefined],
  ])('CR-H-1: the locked row %s: 403, nothing written or audited', async (_what, locked) => {
    vi.mocked(lockExclusiveForManager).mockResolvedValue(locked)
    expect(await outcome(() => makeService().set(MGR, SEN_A, { status: 'BUSY' }))).toBe(403)
    expect(inserted).toEqual([])
    expect(record).not.toHaveBeenCalled()
  })

  it('CR-H-1: exclusivity lost under the lock: the 403 propagates, nothing written', async () => {
    vi.mocked(lockExclusiveForManager).mockRejectedValue(new ForbiddenException())
    expect(await outcome(() => makeService().set(MGR, SEN_A, { status: 'BUSY' }))).toBe(403)
    expect(inserted).toEqual([])
    expect(record).not.toHaveBeenCalled()
  })

  it.each([
    ['ADMIN → a senior', ADMIN, SEN_B],
    ['SENIOR → self', SEN_A, SEN_A],
  ])(
    'CR-M-2: %s locks the senior `users` row FOR UPDATE on the tx handle before the read, no MANAGER lock',
    async (_what, viewer, target) => {
      const calls: string[] = []
      let lockCols: Record<string, unknown> | undefined
      const tx = {
        ...fakeConn(),
        select: (cols: Record<string, unknown>) => ({
          from: (table: unknown) => ({
            where: (cond: unknown) => {
              const rows = fakeConn().select(cols).from().where()
              if (table === seniorAvailability) calls.push('read')
              return Object.assign(rows, {
                for: (mode: string) => {
                  lockCols = cols
                  const locksTarget =
                    table === users &&
                    mode === 'update' &&
                    JSON.stringify(dialect.sqlToQuery(cond as SQL)) ===
                      JSON.stringify(dialect.sqlToQuery(eq(users.id, target)))
                  calls.push(locksTarget ? 'lock' : 'lock:?')
                  return rows
                },
              })
            },
          }),
        }),
      }
      await makeService(tx).set(viewer, target, { status: 'BUSY' })
      expect(calls).toEqual(['lock', 'read'])
      expect(lockCols).toEqual({ id: users.id })
      expect(vi.mocked(lockExclusiveForManager)).not.toHaveBeenCalled()
      expect(inserted).toHaveLength(1)
    },
  )

  it('an archived MANAGER is refused before any scope is read', async () => {
    vi.mocked(loadUserById).mockResolvedValue({
      ...PEOPLE[MGR],
      archivedAt: new Date('2026-10-01T00:00:00Z'),
    } as Awaited<ReturnType<typeof loadUserById>>)
    expect(await outcome(() => makeService().get(MGR, SEN_A))).toBe(403)
    expect(vi.mocked(getManagerScope)).not.toHaveBeenCalled()
  })
})
