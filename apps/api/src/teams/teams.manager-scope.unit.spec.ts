/**
 * Manager-role plan PR 3 (design §5): the MANAGER teams reads, unit doubles (the mutation gate
 * runs unit specs only; the real-DB proof is `teams.manager-scope.rbac.integration.spec.ts`).
 */
import { ForbiddenException } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'
import { describe, expect, it, vi } from 'vitest'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { assertAccess } from './team-access.util'
import { mapTeam, type ProjectWithMembers, type TeamWithMembers } from './team-mapping.util'
import { TeamsService } from './teams.service'

vi.mock('../job-sourcing/dirty-producers')

const MGR = 'mgr-1'
const D = new Date('2026-01-02T03:04:05.000Z')
const viewer = (id: string, role: string) => ({ id, role }) as unknown as SessionUser

const user = (id: string, role: string) => ({
  id,
  role,
  displayName: `name-${id}`,
  email: `${id}@x.test`,
  avatarUrl: null,
  avatarDocumentId: null,
  techStack: null,
  technicalRoles: [],
  phone: null,
  telegram: null,
})
const member = (id: string, role: string, leftAt: Date | null = null) => ({
  id: `tm-${id}`,
  userId: id,
  joinedAt: D,
  leftAt,
  user: user(id, role),
})
const team = (id: string, managerId: string | null, members = [member('sen-1', 'SENIOR')]) =>
  ({
    id,
    name: id,
    type: 'SENIOR',
    telegram: null,
    telegramChannel: null,
    notes: null,
    seniorSharePercentOverride: null,
    managerId,
    archivedAt: null,
    createdAt: D,
    updatedAt: D,
    members,
  }) as unknown as TeamWithMembers
const project = (
  id: string,
  managerId: string | null,
  juniors: { id: string; leftAt?: Date | null }[],
  archivedAt: Date | null = null,
) =>
  ({
    id,
    seniorId: 'sen-1',
    managerId,
    archivedAt,
    members: juniors.map((j) => ({
      id: `pm-${j.id}`,
      userId: j.id,
      joinedAt: D,
      leftAt: j.leftAt ?? null,
      user: user(j.id, 'JUNIOR'),
    })),
  }) as unknown as ProjectWithMembers

describe('assertAccess — MANAGER', () => {
  it('the team he manages passes', () => {
    expect(() => assertAccess(team('t1', MGR), viewer(MGR, 'MANAGER'), [])).not.toThrow()
  })

  it('another team is refused, even with his own member row in it', () => {
    const t = team('t1', 'mgr-2', [member('sen-1', 'SENIOR'), member(MGR, 'MANAGER')])
    expect(() => assertAccess(t, viewer(MGR, 'MANAGER'), [])).toThrow(ForbiddenException)
  })

  // #1615 g3 (owner 2026-12-10; supersedes CR-M-3 / owner Q1): his archived team opens read-only.
  it('#1615 g3: the archived team he manages passes the read gate', () => {
    const archived = { ...team('t1', MGR), archivedAt: D } as TeamWithMembers
    expect(() => assertAccess(archived, viewer(MGR, 'MANAGER'), [])).not.toThrow()
  })

  it("#1615 g3: another manager's archived team stays refused", () => {
    const archived = { ...team('t1', 'mgr-2'), archivedAt: D } as TeamWithMembers
    expect(() => assertAccess(archived, viewer(MGR, 'MANAGER'), [])).toThrow(ForbiddenException)
  })

  it('CR-M-3 pin: the ADMIN still opens an archived team', () => {
    const archived = { ...team('t1', MGR), archivedAt: D } as TeamWithMembers
    expect(() => assertAccess(archived, viewer('admin-1', 'ADMIN'), [])).not.toThrow()
  })

  it('teams.managerId = me grants nothing to a non-MANAGER', () => {
    expect(() => assertAccess(team('t1', 'hr-1'), viewer('hr-1', 'HR'), [])).toThrow(
      ForbiddenException,
    )
  })
})

describe('mapTeam — MANAGER viewer', () => {
  const juniorIds = (projects: ProjectWithMembers[], who: SessionUser) =>
    mapTeam(team('t1', MGR), projects, who)
      .members.filter((m) => m.role === 'JUNIOR')
      .map((m) => m.userId)

  it('lists the juniors of his live projects only', () => {
    const projects = [
      project('mine', MGR, [{ id: 'jun-mine' }, { id: 'jun-left', leftAt: D }]),
      project('theirs', 'mgr-2', [{ id: 'jun-theirs' }]),
      project('owner', null, [{ id: 'jun-owner' }]),
      project('mine-archived', MGR, [{ id: 'jun-archived' }], D),
    ]
    expect(juniorIds(projects, viewer(MGR, 'MANAGER'))).toEqual(['jun-mine'])
  })

  it('a junior who left his project but works on another manager project is not his', () => {
    const projects = [
      project('mine', MGR, [{ id: 'jun-mine' }, { id: 'jun-moved', leftAt: D }]),
      project('theirs', 'mgr-2', [{ id: 'jun-moved' }]),
    ]
    expect(juniorIds(projects, viewer(MGR, 'MANAGER'))).toEqual(['jun-mine'])
  })

  it('the ADMIN still sees every active junior of the senior', () => {
    const projects = [
      project('mine', MGR, [{ id: 'jun-mine' }]),
      project('owner', null, [{ id: 'jun-owner' }]),
    ]
    expect(juniorIds(projects, viewer('admin-1', 'ADMIN'))).toEqual(['jun-mine', 'jun-owner'])
  })
})

describe('TeamsService.findAll — MANAGER', () => {
  // #1615 g3 (owner 2026-12-10): his archived team lists under the archived filter.
  it('lists the teams he manages only, his archived one included on ?archived=all', async () => {
    const teams = [
      team('mine', MGR),
      { ...team('mine-archived', MGR), archivedAt: D } as TeamWithMembers,
      team('theirs', 'mgr-2'),
      { ...team('theirs-archived', 'mgr-2'), archivedAt: D } as TeamWithMembers,
      team('none', null),
    ]
    const db = {
      db: {
        query: {
          teams: { findMany: vi.fn(async () => teams) },
          projects: { findMany: vi.fn(async () => []) },
        },
      },
    }
    const svc = new TeamsService(db as never, {} as never, {} as never, makeNotificationsStub())
    const res = await svc.findAll(viewer(MGR, 'MANAGER'), { archived: 'all' })
    expect(res.map((t) => t.id)).toEqual(['mine', 'mine-archived'])
  })
})
