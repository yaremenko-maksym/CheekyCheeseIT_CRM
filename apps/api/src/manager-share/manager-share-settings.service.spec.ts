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

type Row = Record<string, number | null> | undefined

function setup(row: Row) {
  const findFirst = vi.fn().mockResolvedValue(row)
  // Thenable for the team / project writes, `.returning()` for the user write through `updateUserRow`.
  const where = vi.fn(() =>
    Object.assign(Promise.resolve(undefined), { returning: async () => [{ id: TARGET_ID }] }),
  )
  const set = vi.fn().mockReturnValue({ where })
  const update = vi.fn().mockReturnValue({ set })
  const tx = {
    query: {
      users: { findFirst },
      teams: { findFirst },
      projects: { findFirst },
    },
    update,
  }
  const transaction = vi.fn(async (cb: (t: typeof tx) => unknown) => cb(tx))
  const db = { db: { transaction } } as unknown as DatabaseService
  const userAudit = { record: vi.fn().mockResolvedValue(undefined) }
  const teamAudit = { record: vi.fn().mockResolvedValue(undefined) }
  const projectAudit = { record: vi.fn().mockResolvedValue(undefined) }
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
    findFirst,
    update,
    set,
    where,
    userAudit,
    teamAudit,
    projectAudit,
  }
}

const actor = (role: SessionUser['role'], over: Partial<SessionUser> = {}) =>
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
    } as never)
    const error = await captureRejection(() =>
      s.service.setUserDefault(actor('ADMIN'), TARGET_ID, { managerSharePercent: 20 }),
    )
    expect(errorBody(error)).toEqual({ status: 400, code: 'ENTITLEMENT_TARGET_ARCHIVED' })
    expect(s.update).not.toHaveBeenCalled()
    expect(s.userAudit.record).not.toHaveBeenCalled()
  })

  it('the archived check reads archivedAt with the percent', async () => {
    const s = setup({ managerSharePercent: 10, archivedAt: null } as never)
    await s.service.setUserDefault(actor('ADMIN'), TARGET_ID, { managerSharePercent: 20 })
    expect(s.findFirst.mock.calls[0]![0]).toMatchObject({
      columns: { managerSharePercent: true, archivedAt: true },
    })
  })
})
