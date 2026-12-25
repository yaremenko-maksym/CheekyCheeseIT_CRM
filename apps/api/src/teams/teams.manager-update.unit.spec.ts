/**
 * Manager-role plan PR 3, part 2a: `TeamsService.update` — a MANAGER edits his own live team, and
 * the ADMIN-only `managerId` setter (SPEC-M-1, AC 4). Unit doubles for the mutation gate; the real-DB
 * proof is `projects.manager-writes.rbac.integration.spec.ts`.
 */
import { teamWriteResponseSchema, type SessionUser } from '@crm/shared'
import { describe, expect, it, vi } from 'vitest'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { TEAM_RESPONSE_COLUMNS, TeamsService } from './teams.service'

vi.mock('../job-sourcing/dirty-producers')

const MGR = 'mgr-1'
const NEW_MGR = 'mgr-2'
const who = (id: string, role: string, impersonatorId?: string) =>
  ({ id, role, ...(impersonatorId ? { impersonatorId } : {}) }) as unknown as SessionUser

function harness(team: { managerId: string | null; archivedAt?: Date | null }) {
  const stored = {
    id: 't1',
    name: 'Team',
    seniorSharePercentOverride: null,
    archivedAt: null,
    members: [],
    ...team,
  }
  const returning = vi.fn(async (_columns?: unknown) => [{ ...stored }])
  const set = vi.fn((values: Record<string, unknown>) => ({
    where: () => ({
      returning: async (columns?: unknown) => {
        await returning(columns)
        return [{ ...stored, ...values }]
      },
    }),
  }))
  const limit = vi.fn(async () => [{ role: 'MANAGER', archivedAt: null }])
  const db = {
    db: {
      query: { teams: { findFirst: vi.fn(async () => stored) } },
      select: vi.fn(() => ({ from: () => ({ where: () => ({ limit }) }) })),
      update: vi.fn(() => ({ set })),
    },
  }
  const record = vi.fn(async () => undefined)
  const svc = new TeamsService(
    db as never,
    {} as never,
    { record } as never,
    makeNotificationsStub(),
  )
  return { svc, set, record, returning }
}

describe('TeamsService.update — MANAGER (design §5)', () => {
  it('his live team: the update runs, no managerId is written, nothing audited', async () => {
    const h = harness({ managerId: MGR })
    await h.svc.update('t1', 'Renamed', undefined, who(MGR, 'MANAGER'))
    expect(h.set).toHaveBeenCalledOnce()
    const values = h.set.mock.calls[0]![0]
    expect(values['name']).toBe('Renamed')
    expect('managerId' in values).toBe(false)
    expect(h.record).not.toHaveBeenCalled()
  })

  it.each(['JUNIOR', 'SENIOR', 'DROP', 'ACCOUNTANT'])(
    '%s is refused 403 before the lookup',
    async (role) => {
      const h = harness({ managerId: MGR })
      await expect(h.svc.update('t1', 'X', undefined, who(MGR, role))).rejects.toMatchObject({
        status: 403,
      })
      expect(h.set).not.toHaveBeenCalled()
    },
  )
})

describe('TeamsService.update — ADMIN-only managerId setter (AC 4)', () => {
  it('ADMIN sets a new manager: written and audited with before/after, the real operator as actor', async () => {
    const h = harness({ managerId: MGR })
    await h.svc.update('t1', 'Team', undefined, who('admin-1', 'ADMIN', 'owner-1'), {
      managerId: NEW_MGR,
    })
    expect(h.set.mock.calls[0]![0]['managerId']).toBe(NEW_MGR)
    expect(h.record).toHaveBeenCalledWith({
      actorId: 'owner-1',
      targetId: 't1',
      action: 'team_updated',
      changes: { managerId: { before: MGR, after: NEW_MGR } },
    })
  })

  it('ADMIN clears the manager: null written and audited, actor is the ADMIN himself', async () => {
    const h = harness({ managerId: MGR })
    await h.svc.update('t1', 'Team', undefined, who('admin-1', 'ADMIN'), {
      managerId: null,
    })
    expect(h.set.mock.calls[0]![0]['managerId']).toBeNull()
    expect(h.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'admin-1',
        changes: { managerId: { before: MGR, after: null } },
      }),
    )
  })

  it('ADMIN re-sending the same manager writes it but audits nothing', async () => {
    const h = harness({ managerId: MGR })
    await h.svc.update('t1', 'Team', undefined, who('admin-1', 'ADMIN'), {
      managerId: MGR,
    })
    expect(h.set.mock.calls[0]![0]['managerId']).toBe(MGR)
    expect(h.record).not.toHaveBeenCalled()
  })

  it('a MANAGER sending managerId is refused 403 and nothing is written', async () => {
    const h = harness({ managerId: MGR })
    await expect(
      h.svc.update('t1', 'Team', undefined, who(MGR, 'MANAGER'), {
        managerId: NEW_MGR,
      }),
    ).rejects.toMatchObject({ status: 403, response: { code: 'MANAGER_ASSIGN_ADMIN_ONLY' } })
    expect(h.set).not.toHaveBeenCalled()
  })
})

describe('TeamsService writes — response allow-list (#1578 SR-H-1)', () => {
  it('lists every team column except the ADMIN-only manager share override and the removed telegram fields', () => {
    expect(Object.keys(TEAM_RESPONSE_COLUMNS).sort()).toEqual(
      [
        'archivedAt',
        'createdAt',
        'id',
        'managerId',
        'name',
        'notes',
        'seniorSharePercentOverride',
        'type',
        'updatedAt',
      ].sort(),
    )
    expect('managerSharePercentOverride' in TEAM_RESPONSE_COLUMNS).toBe(false)
  })

  it('answers exactly the shared teamWriteResponseSchema keys (audit §K)', () => {
    expect(Object.keys(TEAM_RESPONSE_COLUMNS).sort()).toEqual(
      Object.keys(teamWriteResponseSchema.shape).sort(),
    )
  })

  it('update returns through the allow-list, never the whole row', async () => {
    const h = harness({ managerId: MGR })
    await h.svc.update('t1', 'Renamed', undefined, who(MGR, 'MANAGER'))
    expect(h.returning).toHaveBeenCalledWith(TEAM_RESPONSE_COLUMNS)
  })
})
