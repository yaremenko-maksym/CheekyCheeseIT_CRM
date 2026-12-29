import { describe, expect, it, vi } from 'vitest'
import { getTableName, type Table } from 'drizzle-orm'
import type { SessionUser } from '@crm/shared'

import { compileWhere } from '../finance/__test-helpers__/drizzle-where-introspection'
import { users } from '../database/schema'
import { ProjectMembersService } from './project-members.service'

/** The role each session user was made with: his locked `users` row answers it. */
const sessions = new Map<string, SessionUser['role']>([['real-admin', 'ADMIN']])

const user = (role: SessionUser['role'], id = 'actor-1'): SessionUser => {
  sessions.set(id, role)
  return {
    id,
    email: `${role}@test.spec`,
    displayName: role,
    avatarUrl: null,
    role,
    seniorSharePercent: 0,
    legalFullName: null,
    locale: 'en' as const,
  }
}

type Row = Record<string, unknown>

/**
 * `project` and `target` answer the reads before the transaction and, unless `locked` says what
 * changed in between (`null`: the row is gone), the same reads under the row locks.
 */
function make(
  opts: {
    project?: unknown
    target?: unknown
    activeMember?: Row
    locked?: {
      project?: Row | null
      target?: Row | null
      caller?: Row
      members?: unknown[]
      activeMembers?: unknown[]
    }
  } = {},
) {
  const projectsFind = vi.fn().mockResolvedValue(opts.project)
  const usersFind = vi.fn().mockResolvedValue(opts.target)
  const membersFind = vi.fn().mockResolvedValue(opts.activeMember)
  const insertValues = vi.fn().mockResolvedValue(undefined)
  // Each locked read as `<table> <strength> <params>`, in order, then its columns.
  const locks: string[] = []
  const lockedFields: string[][] = []
  const lockedRow = (over: Row | null | undefined, first: unknown) =>
    over === null ? [] : [{ ...(first as Row), ...over }]
  const txMembersFind = vi.fn().mockResolvedValue(undefined)
  for (const m of opts.locked?.activeMembers ?? []) txMembersFind.mockResolvedValueOnce(m)
  // `activeMember` is the row of `target` on the project, in the list read under the lock too.
  const members = opts.activeMember
    ? [{ userId: 'u1', user: opts.target, leftAt: null, ...opts.activeMember }]
    : (opts.project as Row | undefined)?.['members']
  const txMembersList = vi.fn().mockResolvedValue(opts.locked?.members ?? members)
  const whereUpdate = vi.fn().mockResolvedValue(undefined)
  const set = vi.fn().mockReturnValue({ where: whereUpdate })
  const tx = {
    insert: vi.fn().mockReturnValue({ values: insertValues }),
    update: vi.fn().mockReturnValue({ set }),
    select: (fields: Row) => ({
      from: (table: Table) => ({
        where: (where: unknown) => ({
          for: async (strength: string) => {
            const params = compileWhere(where).params.join()
            locks.push(`${getTableName(table)} ${strength} ${params}`)
            lockedFields.push(Object.keys(fields))
            if (table !== users) return lockedRow(opts.locked?.project, opts.project)
            if (params === (opts.target as Row | undefined)?.['id'])
              return lockedRow(opts.locked?.target, opts.target)
            return [{ role: sessions.get(params), archivedAt: null, ...opts.locked?.caller }]
          },
        }),
      }),
    }),
    query: { projectMembers: { findFirst: txMembersFind, findMany: txMembersList } },
  }
  const db = {
    db: {
      query: {
        projects: { findFirst: projectsFind },
        users: { findFirst: usersFind },
        projectMembers: { findFirst: membersFind },
      },
      transaction: vi.fn(async (fn: (t: unknown) => Promise<void>) => fn(tx)),
    },
  }
  const access = {
    assertHrCanManageProject: vi.fn().mockResolvedValue(undefined),
    assertManagerMayStaff: vi.fn().mockResolvedValue(undefined),
  }
  const notifications = {
    emitInTx: vi.fn(async (_tx: unknown, fn: (s: unknown) => Promise<void>) => fn({})),
    createManyInTx: vi.fn().mockResolvedValue(undefined),
  }
  const svc = new ProjectMembersService(db as never, access as never, notifications as never)
  return {
    ...{ svc, db, tx, access, notifications, insertValues, set, locks, lockedFields },
    ...{ projectsFind, usersFind, membersFind, txMembersFind, txMembersList, whereUpdate },
  }
}

const project = { id: 'p1', seniorId: 'sen-1', companyName: 'Acme', members: [] }

describe('ProjectMembersService authorization gate', () => {
  it.each(['SENIOR', 'JUNIOR'] as const)(
    'rejects %s before any db read (add + remove)',
    async (role) => {
      const h = make({ project })
      await expect(h.svc.addMember('p1', 'u1', user(role))).rejects.toMatchObject({ status: 403 })
      await expect(h.svc.removeMember('p1', 'u1', user(role))).rejects.toMatchObject({
        status: 403,
      })
      expect(h.projectsFind).not.toHaveBeenCalled()
    },
  )

  it('HR scope check runs with the project before the user lookup', async () => {
    const h = make({ project })
    h.access.assertHrCanManageProject.mockRejectedValue(new Error('SCOPE'))
    const hr = user('HR')
    await expect(h.svc.addMember('p1', 'u1', hr)).rejects.toThrow('SCOPE')
    expect(h.access.assertHrCanManageProject).toHaveBeenCalledWith(
      expect.objectContaining({ seniorId: 'sen-1' }),
      hr,
      h.db,
    )
    expect(h.usersFind).not.toHaveBeenCalled()
    await expect(h.svc.removeMember('p1', 'u1', hr)).rejects.toThrow('SCOPE')
  })
})

describe('ProjectMembersService.addMember', () => {
  it('404s on missing project / user', async () => {
    await expect(make().svc.addMember('p1', 'u1', user('ADMIN'))).rejects.toMatchObject({
      status: 404,
    })
    await expect(make({ project }).svc.addMember('p1', 'u1', user('ADMIN'))).rejects.toMatchObject({
      status: 404,
    })
  })

  it('inserts the membership and notifies the added user', async () => {
    const h = make({ project, target: { id: 'u1', role: 'HR', archivedAt: null } })
    await h.svc.addMember('p1', 'u1', user('ADMIN'))
    expect(h.insertValues).toHaveBeenCalledWith({ projectId: 'p1', userId: 'u1' })
    expect(h.notifications.createManyInTx).toHaveBeenCalledWith({}, [
      expect.objectContaining({
        userId: 'u1',
        type: 'PROJECT_MEMBER_ADDED',
        subjectType: 'PROJECT',
        subjectId: 'p1',
        data: { projectName: 'Acme' },
      }),
    ])
  })

  it('does not notify an HR who adds themself; an ADMIN acting as that HR does', async () => {
    const h = make({ project, target: { id: 'u1', role: 'HR', archivedAt: null } })
    await h.svc.addMember('p1', 'u1', user('HR', 'u1'))
    expect(h.notifications.createManyInTx).toHaveBeenLastCalledWith({}, [])
    await h.svc.addMember('p1', 'u1', { ...user('HR', 'u1'), impersonatorId: 'real-admin' })
    expect(h.notifications.createManyInTx).toHaveBeenLastCalledWith({}, [
      expect.objectContaining({ userId: 'u1' }),
    ])
  })
})

describe('ProjectMembersService.removeMember', () => {
  it('404s when project missing or member not active', async () => {
    await expect(make().svc.removeMember('p1', 'u1', user('ADMIN'))).rejects.toMatchObject({
      status: 404,
    })
    await expect(
      make({ project }).svc.removeMember('p1', 'u1', user('ADMIN')),
    ).rejects.toMatchObject({ status: 404 })
  })

  it('stamps leftAt on the active membership row', async () => {
    const h = make({
      project,
      activeMember: { id: 'm1' },
      target: { id: 'u1', role: 'JUNIOR' },
    })
    await h.svc.removeMember('p1', 'u1', user('ADMIN'))
    expect(h.set).toHaveBeenCalledWith({ leftAt: expect.any(Date) })
  })
})

describe('ProjectMembersService — MANAGER (manager-role plan PR 3)', () => {
  const mgr = user('MANAGER', 'mgr-1')

  it('adds a member: the project scope runs, then the staffing check with exactly that user', async () => {
    const h = make({ project, target: { id: 'u1', role: 'HR', archivedAt: null } })
    await h.svc.addMember('p1', 'u1', mgr)
    expect(h.access.assertHrCanManageProject).toHaveBeenNthCalledWith(1, project, mgr, h.db)
    expect(h.access.assertManagerMayStaff).toHaveBeenNthCalledWith(1, ['u1'], mgr, h.db)
    expect(h.insertValues).toHaveBeenCalledWith({ projectId: 'p1', userId: 'u1' })
  })

  it('a refused staffing check writes nothing', async () => {
    const h = make({ project, target: { id: 'u1', role: 'HR', archivedAt: null } })
    h.access.assertManagerMayStaff.mockRejectedValueOnce(new Error('NOT_EXCLUSIVE'))
    await expect(h.svc.addMember('p1', 'u1', mgr)).rejects.toThrow('NOT_EXCLUSIVE')
    expect(h.insertValues).not.toHaveBeenCalled()
  })

  it('SR-M-1: his archived project is refused before any write', async () => {
    const archived = { ...project, archivedAt: new Date('2026-11-01') }
    const h = make({ project: archived, target: { id: 'u1', role: 'JUNIOR', archivedAt: null } })
    await expect(h.svc.addMember('p1', 'u1', mgr)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PROJECT_ALREADY_ARCHIVED', statusCode: 400 }),
    })
    expect(h.access.assertManagerMayStaff).not.toHaveBeenCalled()
    expect(h.insertValues).not.toHaveBeenCalled()
  })

  it("SR-M-1 pin: ADMIN on an archived project keeps today's behaviour (not refused here)", async () => {
    const archived = { ...project, archivedAt: new Date('2026-11-01') }
    const h = make({ project: archived, target: { id: 'u1', role: 'HR', archivedAt: null } })
    await h.svc.addMember('p1', 'u1', user('ADMIN', 'adm-1'))
    expect(h.insertValues).toHaveBeenCalledWith({ projectId: 'p1', userId: 'u1' })
  })

  it('SO-M-1: an archived target user is refused even when the staffing check passes', async () => {
    const h = make({
      project,
      target: { id: 'u1', role: 'JUNIOR', archivedAt: new Date('2026-10-01') },
    })
    await expect(h.svc.addMember('p1', 'u1', mgr)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'ARCHIVED_USER_CANNOT_JOIN_PROJECT' }),
    })
    expect(h.insertValues).not.toHaveBeenCalled()
  })

  it('removes a member after the project scope check', async () => {
    const h = make({ project, activeMember: { id: 'm1' }, target: { id: 'u1', role: 'JUNIOR' } })
    await h.svc.removeMember('p1', 'u1', mgr)
    expect(h.access.assertHrCanManageProject).toHaveBeenNthCalledWith(1, project, mgr, h.db)
    expect(h.set).toHaveBeenCalledWith({ leftAt: expect.any(Date) })
  })

  it('QA-MED-1: removing from his archived project is refused before any write', async () => {
    const archived = { ...project, archivedAt: new Date('2026-11-01') }
    const h = make({
      project: archived,
      activeMember: { id: 'm1' },
      target: { id: 'u1', role: 'JUNIOR' },
    })
    await expect(h.svc.removeMember('p1', 'u1', mgr)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PROJECT_ALREADY_ARCHIVED', statusCode: 400 }),
    })
    expect(h.set).not.toHaveBeenCalled()
  })

  it('QA-MED-1 pin: ADMIN still removes from an archived project', async () => {
    const archived = { ...project, archivedAt: new Date('2026-11-01') }
    const h = make({
      project: archived,
      activeMember: { id: 'm1' },
      target: { id: 'u1', role: 'JUNIOR' },
    })
    await h.svc.removeMember('p1', 'u1', user('ADMIN', 'adm-1'))
    expect(h.set).toHaveBeenCalledWith({ leftAt: expect.any(Date) })
  })
})

const whereOf = (fn: ReturnType<typeof vi.fn>, call: number) =>
  compileWhere((fn.mock.calls[call]?.[0] as { where: unknown }).where)

describe('ProjectMembersService lookups are scoped', () => {
  it('addMember scopes the user and duplicate lookups by id', async () => {
    const h = make({ project, target: { id: 'u1', role: 'HR', archivedAt: null } })
    await h.svc.addMember('p1', 'u1', user('ADMIN'))
    expect(whereOf(h.usersFind, 0).params).toEqual(['u1'])
    expect(whereOf(h.membersFind, 0).params).toEqual(expect.arrayContaining(['p1', 'u1']))
    expect(whereOf(h.membersFind, 0).sql).toMatch(/left_at.*is null/i)
  })

  it('removeMember scopes the member and user lookups by id', async () => {
    const h = make({
      project,
      activeMember: { id: 'm1' },
      target: { id: 'u1', role: 'JUNIOR' },
    })
    await h.svc.removeMember('p1', 'u1', user('ADMIN'))
    expect(whereOf(h.membersFind, 0).params).toEqual(expect.arrayContaining(['p1', 'u1']))
    expect(whereOf(h.membersFind, 0).sql).toMatch(/left_at.*is null/i)
    expect(whereOf(h.usersFind, 0).params).toEqual(['u1'])
  })
})

describe('ProjectMembersService.addMember membership rules', () => {
  const junior = { id: 'u1', role: 'JUNIOR', archivedAt: null }

  it('rejects a duplicate active membership', async () => {
    const h = make({ project, target: junior, activeMember: { id: 'm0' } })
    await expect(h.svc.addMember('p1', 'u1', user('ADMIN'))).rejects.toMatchObject({
      status: 400,
    })
    expect(h.insertValues).not.toHaveBeenCalled()
  })

  it('rejects a JUNIOR active on another project, scoping that lookup by user', async () => {
    const h = make({ project, target: junior })
    h.membersFind.mockResolvedValueOnce(undefined).mockResolvedValueOnce({ id: 'other' })
    await expect(h.svc.addMember('p1', 'u1', user('ADMIN'))).rejects.toMatchObject({
      status: 400,
    })
    expect(h.membersFind).toHaveBeenCalledTimes(2)
    expect(whereOf(h.membersFind, 1).params).toEqual(['u1'])
    expect(whereOf(h.membersFind, 1).sql).toMatch(/left_at.*is null/i)
    expect(h.insertValues).not.toHaveBeenCalled()
  })

  it('adds a free JUNIOR', async () => {
    const h = make({ project, target: junior })
    await h.svc.addMember('p1', 'u1', user('ADMIN'))
    expect(h.membersFind).toHaveBeenCalledTimes(2)
    expect(h.insertValues).toHaveBeenCalled()
  })

  it('rejects a second JUNIOR on the project', async () => {
    const full = {
      ...project,
      members: [{ leftAt: null, user: { role: 'JUNIOR' } }],
    }
    const h = make({ project: full, target: junior })
    await expect(h.svc.addMember('p1', 'u1', user('ADMIN'))).rejects.toMatchObject({
      status: 400,
    })
    expect(h.membersFind).toHaveBeenCalledTimes(1)
  })

  it('does not apply the JUNIOR-only checks to HR', async () => {
    const full = {
      ...project,
      members: [{ leftAt: null, user: { role: 'JUNIOR' } }],
    }
    const h = make({ project: full, target: { id: 'u1', role: 'HR', archivedAt: null } })
    await h.svc.addMember('p1', 'u1', user('ADMIN'))
    expect(h.membersFind).toHaveBeenCalledTimes(1)
    expect(h.insertValues).toHaveBeenCalled()
  })
})

// Round 15 of S5: every check of `addMember` again on locked rows; until then it read without a lock.
// The races themselves: `project-write-race.realdb.integration.spec.ts`.
describe('ProjectMembersService.addMember under the row locks', () => {
  const junior = { id: 'u1', role: 'JUNIOR', archivedAt: null }
  const mgr = user('MANAGER', 'mgr-1')

  it.each([
    ['ADMIN', 'no key update'],
    ['HR', 'no key update'],
    ['MANAGER', 'update'],
  ] as const)(
    '%s: his row and the user row %s, then the project row, then the write',
    async (role, mode) => {
      const h = make({ project, target: junior })
      await h.svc.addMember('p1', 'u1', user(role))
      expect(h.locks).toEqual([
        'users share actor-1',
        `users ${mode} u1`,
        'projects no key update p1',
      ])
      expect(h.lockedFields[2]).toEqual([
        'seniorId',
        'dropId',
        'managerId',
        'archivedAt',
        'companyName',
      ])
      expect(h.insertValues).toHaveBeenCalledTimes(1)
    },
  )

  it.each([
    ['is a JUNIOR', { role: 'JUNIOR' }, 403, undefined],
    ['is archived', { archivedAt: new Date() }, 403, 'FORBIDDEN_INSUFFICIENT_ROLE'],
    ['is an HR', { role: 'HR' }, 409, 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING'],
  ])(
    'the caller %s on his locked row: refused before the project',
    async (_l, caller, status, code) => {
      const h = make({ project, target: junior, locked: { caller } })
      const refused = await h.svc.addMember('p1', 'u1', mgr).catch((e: unknown) => e)
      expect(refused).toMatchObject({ status })
      expect((refused as { response: { code?: string } }).response.code).toBe(code)
      expect(h.locks).toEqual(['users share mgr-1', 'users update u1'])
      expect(h.insertValues).not.toHaveBeenCalled()
    },
  )

  it('the notification carries the company name of the locked project', async () => {
    const h = make({ project, target: junior, locked: { project: { companyName: 'Renamed' } } })
    await h.svc.addMember('p1', 'u1', user('ADMIN'))
    expect(h.notifications.createManyInTx).toHaveBeenCalledWith({}, [
      expect.objectContaining({ data: { projectName: 'Renamed' } }),
    ])
  })

  it('finds the locked user whatever the case of the id', async () => {
    const h = make({ project, target: junior })
    await h.svc.addMember('p1', 'U1', user('ADMIN'))
    expect(h.insertValues).toHaveBeenCalledTimes(1)
  })

  it('both access checks get the locked row and the transaction', async () => {
    const h = make({ project, target: junior, locked: { project: { seniorId: 'sen-2' } } })
    await h.svc.addMember('p1', 'u1', mgr)
    const [first, again] = h.access.assertHrCanManageProject.mock.calls
    expect(first![2]).toBe(h.db)
    expect(again![0]).toMatchObject({ seniorId: 'sen-2' })
    expect(again!.slice(1)).toEqual([mgr, { db: h.tx }])
    expect(h.access.assertManagerMayStaff.mock.calls[1]).toEqual([['u1'], mgr, { db: h.tx }])
  })

  it('reads the active members of the project with their roles', async () => {
    const h = make({ project, target: junior })
    await h.svc.addMember('p1', 'u1', user('ADMIN'))
    expect(whereOf(h.txMembersList, 0).params).toEqual(['p1'])
    expect(whereOf(h.txMembersList, 0).sql).toMatch(/left_at.*is null/i)
    expect(h.txMembersList.mock.calls[0]![0]).toMatchObject({
      with: { user: { columns: { role: true } } },
    })
    expect(whereOf(h.txMembersFind, 0).params).toEqual(['p1', 'u1'])
    expect(whereOf(h.txMembersFind, 1).params).toEqual(['u1'])
  })

  const onProject = { leftAt: null, user: { role: 'JUNIOR' } }
  it.each([
    ['the project is gone', { project: null }, 404, 'PROJECT_NOT_FOUND'],
    ['the user is gone', { target: null }, 404, 'USER_NOT_FOUND'],
    [
      'his project is archived',
      { project: { archivedAt: new Date() } },
      400,
      'PROJECT_ALREADY_ARCHIVED',
    ],
    [
      'the user is archived',
      { target: { archivedAt: new Date() } },
      400,
      'ARCHIVED_USER_CANNOT_JOIN_PROJECT',
    ],
    ['the user is a SENIOR', { target: { role: 'SENIOR' } }, 400, 'PROJECT_MEMBER_ROLE_RESTRICTED'],
    [
      'he is a member already',
      { activeMembers: [{ id: 'm' }] },
      400,
      'ALREADY_ACTIVE_PROJECT_MEMBER',
    ],
    ['another JUNIOR is on it', { members: [onProject] }, 400, 'PROJECT_HAS_ACTIVE_JUNIOR'],
    [
      'he is on another project',
      { activeMembers: [undefined, { id: 'm' }] },
      400,
      'JUNIOR_ALREADY_ON_ANOTHER_PROJECT',
    ],
  ])('%s when the locks are taken: refused, nothing written', async (_l, locked, status, code) => {
    const h = make({ project, target: junior, locked })
    await expect(h.svc.addMember('p1', 'u1', mgr)).rejects.toMatchObject({
      status,
      response: { code },
    })
    expect(h.locks).toHaveLength(3)
    expect(h.insertValues).not.toHaveBeenCalled()
    expect(h.notifications.createManyInTx).not.toHaveBeenCalled()
  })

  it.each(['assertHrCanManageProject', 'assertManagerMayStaff'] as const)(
    'a refusal of %s under the locks writes nothing',
    async (check) => {
      const h = make({ project, target: junior })
      h.access[check].mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('LOST'))
      await expect(h.svc.addMember('p1', 'u1', mgr)).rejects.toThrow('LOST')
      expect(h.insertValues).not.toHaveBeenCalled()
    },
  )
})

// Round 16 of S5 (CR-H-1): `removeMember` counted the HRs on an unlocked read, so two removals at once
// could take the last two.
describe('ProjectMembersService.removeMember under the row locks', () => {
  const mgr = user('MANAGER', 'mgr-1')
  const hr = (n: number) => ({ id: `m${n}`, userId: `u${n}`, leftAt: null, user: { role: 'HR' } })
  const twoHrs = { ...project, members: [hr(1), hr(2)] }
  /** The fast checks pass for the HR u1; `locked` is what changed before the locks were granted. */
  const makeRemoval = (locked: NonNullable<Parameters<typeof make>[0]>['locked'] = {}) =>
    make({
      project: twoHrs,
      target: { id: 'u1', role: 'HR' },
      activeMember: { id: 'm1' },
      locked: { members: twoHrs.members, ...locked },
    })

  it('locks the caller and the user, then the project, reads its active members and ends that membership', async () => {
    const h = makeRemoval()
    await h.svc.removeMember('p1', 'U1', mgr)
    expect(h.locks).toEqual([
      'users share mgr-1',
      'users no key update u1',
      'projects no key update p1',
    ])
    expect(whereOf(h.txMembersList, 0).params).toEqual(['p1'])
    expect(h.access.assertHrCanManageProject.mock.calls[1]!.slice(1)).toEqual([mgr, { db: h.tx }])
    expect(h.set).toHaveBeenCalledTimes(1)
    expect(compileWhere(h.whereUpdate.mock.calls[0]![0]).params).toEqual(['m1'])
  })

  it.each([
    ['the project is gone', { project: null }, 404, 'PROJECT_NOT_FOUND'],
    [
      'his project is archived',
      { project: { archivedAt: new Date() } },
      400,
      'PROJECT_ALREADY_ARCHIVED',
    ],
    ['he left already', { members: [hr(2), hr(3)] }, 404, 'ACTIVE_MEMBER_NOT_FOUND'],
    ['the user is gone', { target: null }, 404, 'ACTIVE_MEMBER_NOT_FOUND'],
    ['the other HR left', { members: [hr(1)] }, 400, 'CANNOT_REMOVE_LAST_ROLE_MEMBER'],
  ])('%s when the locks are taken: refused, nothing written', async (_l, locked, status, code) => {
    const h = makeRemoval(locked)
    await expect(h.svc.removeMember('p1', 'u1', mgr)).rejects.toMatchObject({
      status,
      response: { code },
    })
    expect(h.locks).toHaveLength(3)
    expect(h.set).not.toHaveBeenCalled()
  })

  it.each([
    ['is a JUNIOR', { role: 'JUNIOR' }, 403, undefined],
    ['is archived', { archivedAt: new Date() }, 403, 'FORBIDDEN_INSUFFICIENT_ROLE'],
    ['is an HR', { role: 'HR' }, 409, 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING'],
  ])(
    'the caller %s on his locked row: refused before the project',
    async (_l, caller, status, code) => {
      const h = makeRemoval({ caller })
      const refused = await h.svc.removeMember('p1', 'u1', mgr).catch((e: unknown) => e)
      expect(refused).toMatchObject({ status })
      expect((refused as { response: { code?: string } }).response.code).toBe(code)
      expect(h.locks).toEqual(['users share mgr-1', 'users no key update u1'])
      expect(h.set).not.toHaveBeenCalled()
    },
  )

  it('a scope lost under the locks is refused', async () => {
    const h = makeRemoval()
    h.access.assertHrCanManageProject
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('LOST'))
    await expect(h.svc.removeMember('p1', 'u1', mgr)).rejects.toThrow('LOST')
    expect(h.set).not.toHaveBeenCalled()
  })

  it('an HR who became a JUNIOR under the lock is no longer the last HR', async () => {
    const h = makeRemoval({
      target: { role: 'JUNIOR' },
      members: [{ ...hr(1), user: { role: 'JUNIOR' } }],
    })
    await h.svc.removeMember('p1', 'u1', mgr)
    expect(h.set).toHaveBeenCalledTimes(1)
  })

  it('a deadlock is retried', async () => {
    const h = makeRemoval()
    h.db.db.transaction.mockRejectedValueOnce(Object.assign(new Error('x'), { code: '40P01' }))
    await h.svc.removeMember('p1', 'u1', mgr)
    expect(h.db.db.transaction).toHaveBeenCalledTimes(2)
    expect(h.set).toHaveBeenCalledTimes(1)
  })
})
