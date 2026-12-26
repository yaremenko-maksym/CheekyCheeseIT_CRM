/**
 * Manager-role plan PR 3, part 2a: the MANAGER user-write gates, unit doubles for the mutation gate.
 * The real-DB proof is `users.manager-writes.rbac.integration.spec.ts`.
 */
import { HttpException } from '@nestjs/common'
import { getTableName, type Table } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { compileWhere } from '../finance/__test-helpers__/drizzle-where-introspection'
import { isExclusivelyMine } from '../common/manager-scope'
import {
  assertActorMayWriteUser,
  assertArchiveCascadeInScope,
  assertManagerDropRoleChange,
  assertManagerEditableFields,
  assertManagerMayWriteUser,
  assertUnarchiveCascadeInScope,
  isCascadeInScope,
  isUnarchiveCascadeInScope,
  lockAndAssertActorMayWriteUser,
} from './manager-user-writes'

vi.mock('../common/manager-scope', () => ({ isExclusivelyMine: vi.fn() }))
const exclusive = vi.mocked(isExclusivelyMine)

const MGR = 'mgr-1'
const D = new Date('2026-11-01T00:00:00.000Z')

function refusal(fn: () => unknown): { status: number; code: unknown } {
  try {
    fn()
  } catch (e) {
    const err = e as HttpException
    return { status: err.getStatus(), code: (err.getResponse() as { code?: unknown }).code }
  }
  throw new Error('expected a refusal')
}

async function asyncRefusal(p: Promise<unknown>): Promise<{ status: number; code: unknown }> {
  try {
    await p
  } catch (e) {
    const err = e as HttpException
    return { status: err.getStatus(), code: (err.getResponse() as { code?: unknown }).code }
  }
  throw new Error('expected a refusal')
}

type Call = { from?: string; join?: string; on?: string; fields: string[]; where?: string }

function fakeDb(rows: { team?: unknown[]; member?: unknown[]; owned?: unknown[] }) {
  const calls: Call[] = []
  const params: Record<string, unknown[]> = {}
  const select = (fields: Record<string, unknown>) => {
    const c: Call = { fields: Object.keys(fields) }
    calls.push(c)
    const b = {
      from(t: Table) {
        c.from = getTableName(t)
        return b
      },
      innerJoin(t: Table, on: unknown) {
        c.join = getTableName(t)
        c.on = compileWhere(on).sql
        return b
      },
      where(w: unknown) {
        const compiled = compileWhere(w)
        c.where = compiled.sql
        params[c.from ?? ''] = compiled.params
        return b
      },
      then(res: (v: unknown[]) => unknown) {
        if (c.from === 'team_members') return Promise.resolve(rows.team ?? []).then(res)
        if (c.from === 'project_members') return Promise.resolve(rows.member ?? []).then(res)
        return Promise.resolve(rows.owned ?? []).then(res)
      },
    }
    return b
  }
  return { db: { db: { select } } as never, calls, params }
}

beforeEach(() => exclusive.mockReset())

describe('assertManagerEditableFields', () => {
  it('the allowed profile and default fields pass', () => {
    expect(() =>
      assertManagerEditableFields({
        displayName: 'X',
        role: 'HR',
        telegram: null,
        phone: null,
        avatarUrl: null,
        avatarDocumentId: null,
        techStack: null,
        technicalRoles: [],
        seniorSharePercent: 30,
        dropSharePercent: 5,
        monthlySalary: 700,
        salaryCurrency: 'USDT',
        legalFullName: 'Legal Name',
        registrationAddress: null,
        expectedUpdatedAt: '2026-02-01T10:00:00.000Z',
      }),
    ).not.toThrow()
  })

  it.each([
    'email',
    'paymentMethod',
    'walletUsdtErc20',
    'walletUsdtLabel',
    'bankUahRecipient',
    'bankUahIban',
    'bankUahRnokpp',
    'bankUahBankName',
    'hrIds',
    'accountantId',
    'aKeyAddedLater',
  ])('%s is 403 MANAGER_FIELD_FORBIDDEN, also when null', (key) => {
    expect(refusal(() => assertManagerEditableFields({ displayName: 'X', [key]: null }))).toEqual({
      status: 403,
      code: 'MANAGER_FIELD_FORBIDDEN',
    })
  })

  it('a forbidden key that is present but undefined is ignored', () => {
    expect(() => assertManagerEditableFields({ email: undefined })).not.toThrow()
  })
})

describe('assertManagerMayWriteUser', () => {
  it('exclusively his: passes, asked with his id and the target', async () => {
    exclusive.mockResolvedValueOnce(true)
    await assertManagerMayWriteUser({} as never, MGR, 'u-1')
    expect(exclusive).toHaveBeenCalledWith({}, MGR, 'u-1')
  })

  it('not his: 403 MANAGER_USER_NOT_EXCLUSIVE', async () => {
    exclusive.mockResolvedValueOnce(false)
    expect(await asyncRefusal(assertManagerMayWriteUser({} as never, MGR, 'u-1'))).toEqual({
      status: 403,
      code: 'MANAGER_USER_NOT_EXCLUSIVE',
    })
  })
})

describe('isCascadeInScope', () => {
  it('every row a live team / project of his', () => {
    expect(isCascadeInScope(MGR, [])).toBe(true)
    expect(isCascadeInScope(MGR, [{ managerId: MGR, archivedAt: null }])).toBe(true)
    expect(
      isCascadeInScope(MGR, [
        { managerId: MGR, archivedAt: null },
        { managerId: 'mgr-2', archivedAt: null },
      ]),
    ).toBe(false)
    expect(isCascadeInScope(MGR, [{ managerId: null, archivedAt: null }])).toBe(false)
    expect(isCascadeInScope(MGR, [{ managerId: MGR, archivedAt: D }])).toBe(false)
  })
})

describe('assertArchiveCascadeInScope', () => {
  it('reads the three row kinds the cascade touches, with their predicates', async () => {
    exclusive.mockResolvedValueOnce(true)
    const h = fakeDb({ team: [{ managerId: MGR, archivedAt: null }] })
    await assertArchiveCascadeInScope(h.db, MGR, 'u-1')
    const team = h.calls.find((c) => c.from === 'team_members')
    expect(team).toEqual({
      fields: ['managerId', 'archivedAt'],
      from: 'team_members',
      join: 'teams',
      on: '"teams"."id" = "team_members"."team_id"',
      where: '("team_members"."user_id" = $1 and "team_members"."left_at" is null)',
    })
    const member = h.calls.find((c) => c.from === 'project_members')
    expect(member).toEqual({
      fields: ['managerId', 'archivedAt'],
      from: 'project_members',
      join: 'projects',
      on: '"projects"."id" = "project_members"."project_id"',
      where: '("project_members"."user_id" = $1 and "project_members"."left_at" is null)',
    })
    const owned = h.calls.find((c) => c.from === 'projects')
    expect(owned).toEqual({
      fields: ['managerId', 'archivedAt'],
      from: 'projects',
      where:
        '(("projects"."senior_id" = $1 or "projects"."drop_id" = $2) and "projects"."archived_at" is null)',
    })
    expect(exclusive).toHaveBeenCalledWith(h.db, MGR, 'u-1')
  })

  it.each([
    ['a foreign team membership', { team: [{ managerId: 'mgr-2', archivedAt: null }] }],
    ['a membership of his archived team', { team: [{ managerId: MGR, archivedAt: D }] }],
    ['a membership of a foreign project', { member: [{ managerId: 'mgr-2', archivedAt: null }] }],
    ['a live project of no manager he seniors', { owned: [{ managerId: null, archivedAt: null }] }],
  ])('%s: 403 MANAGER_ARCHIVE_OUT_OF_SCOPE before the exclusivity read', async (_l, rows) => {
    const h = fakeDb(rows)
    expect(await asyncRefusal(assertArchiveCascadeInScope(h.db, MGR, 'u-1'))).toEqual({
      status: 403,
      code: 'MANAGER_ARCHIVE_OUT_OF_SCOPE',
    })
    expect(exclusive).not.toHaveBeenCalled()
  })

  it('cascade in scope but the user is not his: 403 MANAGER_USER_NOT_EXCLUSIVE', async () => {
    exclusive.mockResolvedValueOnce(false)
    const h = fakeDb({})
    expect(await asyncRefusal(assertArchiveCascadeInScope(h.db, MGR, 'u-1'))).toEqual({
      status: 403,
      code: 'MANAGER_USER_NOT_EXCLUSIVE',
    })
  })
})

describe('assertActorMayWriteUser (review round 1, CR-M-2)', () => {
  it('a MANAGER actor: the exclusivity gate runs with his id', async () => {
    exclusive.mockResolvedValueOnce(true)
    await assertActorMayWriteUser({} as never, { id: MGR, role: 'MANAGER' }, 'u-1')
    expect(exclusive).toHaveBeenCalledWith({}, MGR, 'u-1')
  })

  it('a MANAGER actor on a user not his: 403', async () => {
    exclusive.mockResolvedValueOnce(false)
    expect(
      await asyncRefusal(assertActorMayWriteUser({} as never, { id: MGR, role: 'MANAGER' }, 'u-1')),
    ).toEqual({ status: 403, code: 'MANAGER_USER_NOT_EXCLUSIVE' })
  })

  it('an ADMIN actor: no gate', async () => {
    await assertActorMayWriteUser({} as never, { id: 'adm', role: 'ADMIN' }, 'u-1')
    expect(exclusive).not.toHaveBeenCalled()
  })
})

// Review round 2 on PR #1559 (SR-L-1): the in-transaction re-check locks the target row first.
describe('lockAndAssertActorMayWriteUser', () => {
  function lockTx(rows: unknown[] = [{ role: 'DROP' }]) {
    const steps: string[] = []
    const b = {
      from(t: Table) {
        steps.push(`from ${getTableName(t)}`)
        return b
      },
      where(w: unknown) {
        const c = compileWhere(w)
        steps.push(`where ${c.sql} ${JSON.stringify(c.params)}`)
        return b
      },
      for(mode: string) {
        steps.push(`for ${mode}`)
        return Promise.resolve(rows)
      },
    }
    const tx = {
      select: (fields: Record<string, unknown>) => {
        steps.push(`select ${Object.keys(fields).join(',')}`)
        return b
      },
    }
    return { tx: tx as never, steps }
  }

  it('a MANAGER: locks the target row FOR UPDATE, then runs his scope check on the tx', async () => {
    const h = lockTx()
    exclusive.mockImplementationOnce(async () => {
      expect(h.steps).toContain('for update')
      return true
    })
    // Round 4 (SO-R3-2): the role read under the lock is what the caller's role gate sees.
    expect(await lockAndAssertActorMayWriteUser(h.tx, { id: MGR, role: 'MANAGER' }, 'u-1')).toBe(
      'DROP',
    )
    expect(h.steps).toEqual([
      'select role',
      'from users',
      expect.stringMatching(/"u-1"/),
      'for update',
    ])
    expect(exclusive).toHaveBeenCalledWith({ db: h.tx }, MGR, 'u-1')
  })

  it('a MANAGER whose scope moved under him: 403 MANAGER_USER_NOT_EXCLUSIVE', async () => {
    exclusive.mockResolvedValueOnce(false)
    expect(
      await asyncRefusal(
        lockAndAssertActorMayWriteUser(lockTx().tx, { id: MGR, role: 'MANAGER' }, 'u-1'),
      ),
    ).toEqual({ status: 403, code: 'MANAGER_USER_NOT_EXCLUSIVE' })
  })

  it('an ADMIN: no lock and no gate', async () => {
    const h = lockTx()
    expect(
      await lockAndAssertActorMayWriteUser(h.tx, { id: 'adm', role: 'ADMIN' }, 'u-1'),
    ).toBeUndefined()
    expect(h.steps).toEqual([])
    expect(exclusive).not.toHaveBeenCalled()
  })
})

describe('assertManagerDropRoleChange (owner 2026-12-01, CR-M-1)', () => {
  const manager = { id: MGR, role: 'MANAGER' } as const

  it('a MANAGER moves a drop with no live tie out of DROP: passes, reads both tie kinds', async () => {
    const h = fakeDb({})
    await assertManagerDropRoleChange(h.db, manager, 'u-1', 'DROP', 'JUNIOR')
    expect(h.calls.find((c) => c.from === 'projects')).toEqual({
      fields: ['id'],
      from: 'projects',
      where: '("projects"."drop_id" = $1 and "projects"."archived_at" is null)',
    })
    expect(h.calls.find((c) => c.from === 'team_members')).toEqual({
      fields: ['teamId'],
      from: 'team_members',
      join: 'teams',
      on: '"teams"."id" = "team_members"."team_id"',
      where:
        '("team_members"."user_id" = $1 and "team_members"."left_at" is null and "teams"."type" = $2)',
    })
    expect(h.params['team_members']).toEqual(['u-1', 'DROP'])
  })

  it.each([
    ['the drop of a live project', { owned: [{ id: 'p-1' }] }],
    ['an active member of a DROP team', { team: [{ teamId: 't-1' }] }],
  ])('%s: 409 MANAGER_DROP_ROLE_LIVE_TIES', async (_l, rows) => {
    expect(
      await asyncRefusal(
        assertManagerDropRoleChange(fakeDb(rows).db, manager, 'u-1', 'DROP', 'HR'),
      ),
    ).toEqual({ status: 409, code: 'MANAGER_DROP_ROLE_LIVE_TIES' })
  })

  it.each([
    ['an ADMIN actor', { id: 'adm', role: 'ADMIN' } as const, 'DROP', 'JUNIOR'],
    ['a user who is not a DROP', manager, 'JUNIOR', 'HR'],
    ['no role in the write', manager, 'DROP', undefined],
    ['the DROP role resubmitted', manager, 'DROP', 'DROP'],
  ] as const)('%s: no tie read, passes', async (_l, actor, from, to) => {
    const h = fakeDb({ owned: [{ id: 'p-1' }], team: [{ teamId: 't-1' }] })
    await assertManagerDropRoleChange(h.db, actor, 'u-1', from, to)
    expect(h.calls).toEqual([])
  })
})

// #1615 g3 (owner 2026-12-10): a MANAGER unarchive revives the user and his active teams, so every
// such team must be his, archived or not, and there must be at least one.
describe('isUnarchiveCascadeInScope', () => {
  it('needs at least one team, every one of them his (archived ones included)', () => {
    expect(isUnarchiveCascadeInScope(MGR, [])).toBe(false)
    expect(isUnarchiveCascadeInScope(MGR, [{ managerId: MGR }])).toBe(true)
    expect(isUnarchiveCascadeInScope(MGR, [{ managerId: MGR }, { managerId: MGR }])).toBe(true)
    expect(isUnarchiveCascadeInScope(MGR, [{ managerId: MGR }, { managerId: 'mgr-2' }])).toBe(false)
    expect(isUnarchiveCascadeInScope(MGR, [{ managerId: null }])).toBe(false)
  })
})

describe('assertUnarchiveCascadeInScope', () => {
  it("reads the user's active team memberships with their team's manager", async () => {
    const h = fakeDb({ team: [{ managerId: MGR }] })
    await expect(assertUnarchiveCascadeInScope(h.db, MGR, 'u-1')).resolves.toBeUndefined()
    expect(h.calls).toEqual([
      {
        fields: ['managerId'],
        from: 'team_members',
        join: 'teams',
        on: '"teams"."id" = "team_members"."team_id"',
        where: '("team_members"."user_id" = $1 and "team_members"."left_at" is null)',
      },
    ])
  })

  it.each([
    ['no active team', {}],
    ['a foreign team', { team: [{ managerId: 'mgr-2' }] }],
  ])('%s: 403 MANAGER_ARCHIVE_OUT_OF_SCOPE', async (_l, rows) => {
    const h = fakeDb(rows)
    expect(await asyncRefusal(assertUnarchiveCascadeInScope(h.db, MGR, 'u-1'))).toEqual({
      status: 403,
      code: 'MANAGER_ARCHIVE_OUT_OF_SCOPE',
    })
  })
})
