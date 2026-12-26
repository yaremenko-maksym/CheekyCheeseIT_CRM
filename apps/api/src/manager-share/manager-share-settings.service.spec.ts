import { HttpException } from '@nestjs/common'
import { ZodError } from 'zod'
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { captureRejection } from '../common/testing/capture-rejection'
import type { DatabaseService } from '../database/database.service'
import { projects, teams, users } from '../database/schema'
import type { ProjectAuditLogService } from '../projects/project-audit-log.service'
import type { TeamAuditLogService } from '../teams/team-audit-log.service'
import type { AuditLogService } from '../users/audit-log.service'
import { ManagerShareSettingsService } from './manager-share-settings.service'

const ADMIN_ID = 'c0000000-0000-4000-8000-000000000001'
const TARGET_ID = 'c0000000-0000-4000-8000-000000000002'
const IMPERSONATOR_ID = 'c0000000-0000-4000-8000-000000000003'

type Row = Record<string, unknown> | undefined

function setup(row: Row) {
  /** What happened, in order: the lock, the re-read, the write, the audit row. */
  const events: string[] = []
  // The user level reads `role` too; a target is a MANAGER unless the case says otherwise.
  const stored = row && { role: 'MANAGER', ...row }
  const findFirst = vi.fn(async (_query: unknown) => {
    events.push('reread')
    return stored
  })
  // `lockAndReread`: select({ id }).from(table).where(..).for('update').limit(1).
  const limit = vi.fn(async () => {
    events.push('lock')
    return row ? [{ id: TARGET_ID }] : []
  })
  const forLock = vi.fn().mockReturnValue({ limit })
  const lockWhere = vi.fn().mockReturnValue({ for: forLock })
  const from = vi.fn().mockReturnValue({ where: lockWhere })
  const select = vi.fn().mockReturnValue({ from })
  // Thenable for the team / project writes, `.returning()` for the user write through `updateUserRow`.
  const where = vi.fn(() => {
    events.push('update')
    return Object.assign(Promise.resolve(undefined), {
      returning: async () => [{ id: TARGET_ID }],
    })
  })
  const set = vi.fn().mockReturnValue({ where })
  const update = vi.fn().mockReturnValue({ set })
  const tx = {
    query: {
      users: { findFirst },
      teams: { findFirst },
      projects: { findFirst },
    },
    select,
    update,
  }
  const transaction = vi.fn(async (cb: (t: typeof tx) => unknown) => cb(tx))
  const db = { db: { transaction } } as unknown as DatabaseService
  const record = () =>
    vi.fn(
      async (_entry: { actorId: string; changes: unknown }, _tx: unknown) =>
        void events.push('audit'),
    )
  const userAudit = { record: record() }
  const teamAudit = { record: record() }
  const projectAudit = { record: record() }
  const service = new ManagerShareSettingsService(
    db,
    userAudit as unknown as AuditLogService,
    teamAudit as unknown as TeamAuditLogService,
    projectAudit as unknown as ProjectAuditLogService,
  )
  return {
    service,
    tx,
    transaction,
    events,
    select,
    from,
    forLock,
    findFirst,
    update,
    set,
    where,
    userAudit,
    teamAudit,
    projectAudit,
  }
}

// `ACCOUNTANT` is a removed role an old session may still carry.
const actor = (role: SessionUser['role'] | 'ACCOUNTANT', over: Partial<SessionUser> = {}) =>
  ({ id: ADMIN_ID, role, ...over }) as SessionUser

type Setter = 'setUserDefault' | 'setTeamOverride' | 'setProjectOverride'

const LEVELS: {
  setter: Setter
  column: 'managerSharePercent' | 'managerSharePercentOverride'
  table: typeof users | typeof teams | typeof projects
  query: 'users' | 'teams' | 'projects'
  notFound: string
  action: string
  audit: 'userAudit' | 'teamAudit' | 'projectAudit'
}[] = [
  {
    setter: 'setUserDefault',
    column: 'managerSharePercent',
    table: users,
    query: 'users',
    notFound: 'USER_NOT_FOUND',
    action: 'profile_edit',
    audit: 'userAudit',
  },
  {
    setter: 'setTeamOverride',
    column: 'managerSharePercentOverride',
    table: teams,
    query: 'teams',
    notFound: 'TEAM_NOT_FOUND',
    action: 'team_updated',
    audit: 'teamAudit',
  },
  {
    setter: 'setProjectOverride',
    column: 'managerSharePercentOverride',
    table: projects,
    query: 'projects',
    notFound: 'PROJECT_NOT_FOUND',
    action: 'project_edited',
    audit: 'projectAudit',
  },
]

function errorBody(error: unknown) {
  expect(error).toBeInstanceOf(HttpException)
  const e = error as HttpException
  return { status: e.getStatus(), code: (e.getResponse() as { code: string }).code }
}

describe.each(LEVELS)('ManagerShareSettingsService.$setter', (level) => {
  it.each(['MANAGER', 'SENIOR', 'JUNIOR', 'HR', 'ACCOUNTANT'] as const)(
    '%s is refused with 403 before the body is read or the database touched',
    async (role) => {
      const s = setup({ [level.column]: 10 })
      const error = await captureRejection(() =>
        s.service[level.setter](actor(role), TARGET_ID, { managerSharePercent: 'not even valid' }),
      )
      expect(errorBody(error)).toEqual({ status: 403, code: 'FORBIDDEN_INSUFFICIENT_ROLE' })
      expect(s.transaction).not.toHaveBeenCalled()
      expect(s[level.audit].record).not.toHaveBeenCalled()
    },
  )

  it.each([
    { managerSharePercent: 101 },
    { managerSharePercent: -1 },
    {},
    { managerSharePercent: 5, x: 1 },
  ])('ADMIN with an invalid body %j gets a Zod error and nothing is written', async (body) => {
    const s = setup({ [level.column]: 10 })
    const error = await captureRejection(() =>
      s.service[level.setter](actor('ADMIN'), TARGET_ID, body),
    )
    expect(error).toBeInstanceOf(ZodError)
    expect(s.transaction).not.toHaveBeenCalled()
  })

  it('an unknown target is a 404 with the level code', async () => {
    const s = setup(undefined)
    const error = await captureRejection(() =>
      s.service[level.setter](actor('ADMIN'), TARGET_ID, { managerSharePercent: 20 }),
    )
    expect(errorBody(error)).toEqual({ status: 404, code: level.notFound })
    // Nothing was locked, so nothing is re-read.
    expect(s.findFirst).not.toHaveBeenCalled()
    expect(s.update).not.toHaveBeenCalled()
    expect(s[level.audit].record).not.toHaveBeenCalled()
  })

  it('ADMIN sets the value: one update of the right table and one audit row in the same transaction', async () => {
    const s = setup({ [level.column]: 10 })
    await expect(
      s.service[level.setter](actor('ADMIN'), TARGET_ID, { managerSharePercent: 25 }),
    ).resolves.toEqual({ id: TARGET_ID, managerSharePercent: 25 })

    expect(s.tx.query[level.query].findFirst).toHaveBeenCalledTimes(1)
    expect(s.findFirst.mock.calls[0]![0]).toMatchObject({ columns: { [level.column]: true } })
    expect(s.update).toHaveBeenCalledWith(level.table)
    expect(s.set).toHaveBeenCalledWith({ [level.column]: 25, updatedAt: expect.any(Date) })
    expect(s.where).toHaveBeenCalledTimes(1)
    expect(s[level.audit].record).toHaveBeenCalledWith(
      {
        actorId: ADMIN_ID,
        targetId: TARGET_ID,
        action: level.action,
        changes: { [level.column]: { before: 10, after: 25 } },
      },
      s.tx,
    )
  })

  it('SR-H-2: locks the target row FOR UPDATE inside the transaction, then re-reads, writes and audits', async () => {
    const s = setup({ [level.column]: 10 })
    await s.service[level.setter](actor('ADMIN'), TARGET_ID, { managerSharePercent: 25 })
    expect(s.select).toHaveBeenCalledWith({ id: level.table.id })
    expect(s.from).toHaveBeenCalledWith(level.table)
    expect(s.forLock).toHaveBeenCalledWith('update')
    expect(s.events).toEqual(['lock', 'reread', 'update', 'audit'])
  })

  it('null clears the level and is audited', async () => {
    const s = setup({ [level.column]: 30 })
    await expect(
      s.service[level.setter](actor('ADMIN'), TARGET_ID, { managerSharePercent: null }),
    ).resolves.toEqual({ id: TARGET_ID, managerSharePercent: null })
    expect(s.set).toHaveBeenCalledWith({ [level.column]: null, updatedAt: expect.any(Date) })
    expect(s[level.audit].record.mock.calls[0]![0].changes).toEqual({
      [level.column]: { before: 30, after: null },
    })
  })

  it('the same value again writes nothing and records no audit row', async () => {
    const s = setup({ [level.column]: 25 })
    await expect(
      s.service[level.setter](actor('ADMIN'), TARGET_ID, { managerSharePercent: 25 }),
    ).resolves.toEqual({ id: TARGET_ID, managerSharePercent: 25 })
    expect(s.update).not.toHaveBeenCalled()
    expect(s[level.audit].record).not.toHaveBeenCalled()
  })

  it('under impersonation the audit row names the real operator', async () => {
    const s = setup({ [level.column]: null })
    await s.service[level.setter](actor('ADMIN', { impersonatorId: IMPERSONATOR_ID }), TARGET_ID, {
      managerSharePercent: 5,
    })
    expect(s[level.audit].record.mock.calls[0]![0].actorId).toBe(IMPERSONATOR_ID)
  })
})

describe('ManagerShareSettingsService.setUserDefault — archived target (entitlement choke point)', () => {
  it('an archived user keeps his default: 400 ENTITLEMENT_TARGET_ARCHIVED, no write, no audit row', async () => {
    const s = setup({
      managerSharePercent: 10,
      archivedAt: new Date('2026-11-01T00:00:00.000Z'),
    })
    const error = await captureRejection(() =>
      s.service.setUserDefault(actor('ADMIN'), TARGET_ID, { managerSharePercent: 20 }),
    )
    expect(errorBody(error)).toEqual({ status: 400, code: 'ENTITLEMENT_TARGET_ARCHIVED' })
    expect(s.update).not.toHaveBeenCalled()
    expect(s.userAudit.record).not.toHaveBeenCalled()
  })

  it('the archived check reads archivedAt and the role with the percent, after the lock', async () => {
    const s = setup({ managerSharePercent: 10, archivedAt: null })
    await s.service.setUserDefault(actor('ADMIN'), TARGET_ID, { managerSharePercent: 20 })
    expect(s.findFirst.mock.calls[0]![0]).toMatchObject({
      columns: { managerSharePercent: true, archivedAt: true, role: true },
    })
    expect(s.events.slice(0, 2)).toEqual(['lock', 'reread'])
  })
})

describe('ManagerShareSettingsService.setUserDefault — the target must be a MANAGER (S5-5)', () => {
  it.each(['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'ACCOUNTANT'])(
    'a %s target is refused with 400 MANAGER_ASSIGN_NOT_A_MANAGER: no write, no audit row',
    async (role) => {
      const s = setup({ managerSharePercent: null, archivedAt: null, role })
      const error = await captureRejection(() =>
        s.service.setUserDefault(actor('ADMIN'), TARGET_ID, { managerSharePercent: 20 }),
      )
      expect(errorBody(error)).toEqual({ status: 400, code: 'MANAGER_ASSIGN_NOT_A_MANAGER' })
      expect(s.update).not.toHaveBeenCalled()
      expect(s.userAudit.record).not.toHaveBeenCalled()
    },
  )

  it('a non-null value is refused even when it would not change', async () => {
    const s = setup({ managerSharePercent: 20, archivedAt: null, role: 'SENIOR' })
    const error = await captureRejection(() =>
      s.service.setUserDefault(actor('ADMIN'), TARGET_ID, { managerSharePercent: 20 }),
    )
    expect(errorBody(error)).toEqual({ status: 400, code: 'MANAGER_ASSIGN_NOT_A_MANAGER' })
  })

  // S9-1: an ADMIN can clear the stale default a demoted manager still carries.
  it('clearing (null) is allowed on a non-MANAGER target: written and audited', async () => {
    const s = setup({ managerSharePercent: 25, archivedAt: null, role: 'SENIOR' })
    await expect(
      s.service.setUserDefault(actor('ADMIN'), TARGET_ID, { managerSharePercent: null }),
    ).resolves.toEqual({ id: TARGET_ID, managerSharePercent: null })
    expect(s.set).toHaveBeenCalledWith(expect.objectContaining({ managerSharePercent: null }))
    expect(s.userAudit.record).toHaveBeenCalledWith(
      expect.objectContaining({ changes: { managerSharePercent: { before: 25, after: null } } }),
      s.tx,
    )
  })

  it.each([
    ['setTeamOverride', 'teams'],
    ['setProjectOverride', 'projects'],
  ] as const)('%s has no role rule: a row without a role is written', async (setter, _query) => {
    const s = setup({ managerSharePercentOverride: 10, role: undefined })
    await expect(
      s.service[setter](actor('ADMIN'), TARGET_ID, { managerSharePercent: 20 }),
    ).resolves.toEqual({ id: TARGET_ID, managerSharePercent: 20 })
  })
})
