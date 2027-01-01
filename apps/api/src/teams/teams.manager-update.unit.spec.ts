/**
 * Manager-role plan PR 3, part 2a: `TeamsService.update` — a MANAGER edits his own live team, and
 * the ADMIN-only `managerId` setter (SPEC-M-1, AC 4). Unit doubles for the mutation gate; the real-DB
 * proof is `projects.manager-writes.rbac.integration.spec.ts`.
 */
import { teamWriteResponseSchema, type SessionUser } from '@crm/shared'
import { describe, expect, it, vi } from 'vitest'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { makeJoinLock } from '../test/__test-helpers__/join-lock'
import { TEAM_RESPONSE_COLUMNS } from './team-mapping.util'
import { TeamsService } from './teams.service'

vi.mock('../job-sourcing/dirty-producers')

const MGR = 'mgr-1'
const NEW_MGR = 'mgr-2'
const who = (id: string, role: string, impersonatorId?: string) =>
  ({ id, role, ...(impersonatorId ? { impersonatorId } : {}) }) as unknown as SessionUser

function harness(team: {
  managerId: string | null
  archivedAt?: Date | null
  seniorSharePercentOverride?: number
  members?: unknown[]
}) {
  const stored = {
    id: 't1',
    name: 'Team',
    seniorSharePercentOverride: null,
    archivedAt: null,
    members: [] as unknown[],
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
  const admins = { 'admin-1': 'ADMIN', 'owner-1': 'ADMIN' }
  const lock = makeJoinLock({ [NEW_MGR]: 'MANAGER', [MGR]: 'MANAGER', ...admins })
  /** The locks held at each read of the team: none at the access check, then the users and the team. */
  const heldAtRead: number[][] = []
  const findFirst = vi.fn(async () => {
    heldAtRead.push([lock.locks.length, lock.teamLocks.length])
    return stored
  })
  const tx = { query: { teams: { findFirst } }, select: lock.select, update: () => ({ set }) }
  const transaction = vi.fn(async (cb: (handle: unknown) => Promise<unknown>) => cb(tx))
  const db = {
    db: {
      select: vi.fn(() => ({ from: () => ({ where: () => ({ limit }) }) })),
      transaction,
    },
  }
  const record = vi.fn(async () => undefined)
  const svc = new TeamsService(
    db as never,
    {} as never,
    { record } as never,
    makeNotificationsStub(),
  )
  return { svc, set, record, returning, lock, tx, transaction, findFirst, heldAtRead, stored }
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

  it.each([
    ['nothing else sent', undefined, undefined, {}],
    ['notes', 'New', undefined, { notes: 'New' }],
    ['notes cleared', null, undefined, { notes: null }],
    ['a share override', undefined, 40, { seniorSharePercentOverride: 40 }],
    ['the override cleared', undefined, null, { seniorSharePercentOverride: null }],
  ])('%s: only the sent fields are written', async (_name, notes, override, written) => {
    const h = harness({ managerId: MGR })
    await h.svc.update('t1', 'Team', notes, who('admin-1', 'ADMIN'), {
      seniorSharePercentOverride: override,
    })
    const { updatedAt: _updatedAt, ...values } = h.set.mock.calls[0]![0]
    expect(values).toStrictEqual({ name: 'Team', ...written })
  })

  it('a stored share override that is not sent stays, unaudited', async () => {
    const h = harness({ managerId: MGR, seniorSharePercentOverride: 40 })
    await h.svc.update('t1', 'Team', undefined, who('admin-1', 'ADMIN'), {
      seniorSharePercentOverride: undefined,
    })
    expect('seniorSharePercentOverride' in h.set.mock.calls[0]![0]).toBe(false)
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

describe('TeamsService.update: the senior share is a field of the edit form', () => {
  const members = [{ userId: 'hr-1', leftAt: null, user: { role: 'HR' } }]
  const stored = { managerId: MGR, members, seniorSharePercentOverride: 26 }

  it.each([26, 30, null])('a MANAGER sending %s: 403, nothing is written', async (value) => {
    const h = harness(stored)
    await expect(
      h.svc.update('t1', 'Team', undefined, who(MGR, 'MANAGER'), {
        seniorSharePercentOverride: value,
      }),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: 'TEAM_SENIOR_SHARE_OVERRIDE_TEAM_LEVEL_FORBIDDEN' },
    })
    expect(h.set).not.toHaveBeenCalled()
  })

  it.each([
    ['MANAGER', MGR],
    ['HR', 'hr-1'],
    ['ADMIN', 'admin-1'],
  ])('%s, the share is not in the body: the rest is written, the share stays', async (role, id) => {
    const h = harness(stored)
    await h.svc.update('t1', 'Renamed', undefined, who(id, role), {
      seniorSharePercentOverride: undefined,
      managerId: undefined,
    })
    expect(h.set.mock.calls[0]![0]).toMatchObject({ name: 'Renamed' })
    expect(h.set.mock.calls[0]![0]).not.toHaveProperty('seniorSharePercentOverride')
    expect(h.record).not.toHaveBeenCalled()
  })

  it('an HR of the team sending the stored value back: saved', async () => {
    const h = harness(stored)
    await h.svc.update('t1', 'Renamed', undefined, who('hr-1', 'HR'), {
      seniorSharePercentOverride: 26,
    })
    expect(h.set).toHaveBeenCalledOnce()
  })
})

describe('TeamsService.update — ADMIN-only managerId setter (AC 4)', () => {
  it('ADMIN sets a new manager: written and audited with before/after, the real operator as actor', async () => {
    const h = harness({ managerId: MGR })
    await h.svc.update('t1', 'Team', undefined, who('admin-1', 'ADMIN', 'owner-1'), {
      managerId: NEW_MGR,
    })
    expect(h.set.mock.calls[0]![0]['managerId']).toBe(NEW_MGR)
    expect(h.record).toHaveBeenCalledExactlyOnceWith(
      {
        actorId: 'owner-1',
        targetId: 't1',
        action: 'team_updated',
        changes: { managerId: { before: MGR, after: NEW_MGR } },
      },
      h.tx,
    )
    // The impersonated user, the operator behind the session and the chosen manager, by id.
    expect(h.lock.locks).toEqual([
      ['share', 'admin-1'],
      ['share', NEW_MGR],
      ['share', 'owner-1'],
    ])
    expect(h.lock.teamLocks).toEqual([['no key update', 't1']])
    expect(h.heldAtRead).toEqual([
      [0, 0],
      [3, 1],
    ])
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
      h.tx,
    )
    expect(h.lock.locks).toEqual([['share', 'admin-1']])
  })

  it('ADMIN re-sending the same manager writes it but audits nothing', async () => {
    const h = harness({ managerId: MGR })
    await h.svc.update('t1', 'Team', undefined, who('admin-1', 'ADMIN'), {
      managerId: MGR,
    })
    expect(h.set.mock.calls[0]![0]['managerId']).toBe(MGR)
    expect(h.record).not.toHaveBeenCalled()
  })

  it.each([
    ['archived', { archivedAt: new Date(), archivedId: NEW_MGR }],
    ['no longer a MANAGER', { roles: { 'admin-1': 'ADMIN', [NEW_MGR]: 'HR' } }],
  ])(
    'a chosen manager %s under the lock is refused 400, the team not locked',
    async (_l, change) => {
      const h = harness({ managerId: MGR })
      Object.assign(h.lock, change)
      await expect(
        h.svc.update('t1', 'Team', undefined, who('admin-1', 'ADMIN'), { managerId: NEW_MGR }),
      ).rejects.toMatchObject({ status: 400, response: { code: 'MANAGER_ASSIGN_NOT_A_MANAGER' } })
      expect(h.lock.teamLocks).toEqual([])
      expect(h.set).not.toHaveBeenCalled()
    },
  )

  it('a changed share override is audited with the stored value, in the transaction', async () => {
    const h = harness({ managerId: MGR })
    await h.svc.update('t1', 'Team', undefined, who('admin-1', 'ADMIN'), {
      seniorSharePercentOverride: 40,
    })
    expect(h.record).toHaveBeenCalledExactlyOnceWith(
      {
        actorId: 'admin-1',
        targetId: 't1',
        action: 'team_updated',
        changes: { seniorSharePercentOverride: { before: null, after: 40 } },
      },
      h.tx,
    )
  })

  it('starts again after a deadlock', async () => {
    const h = harness({ managerId: MGR })
    h.transaction.mockRejectedValueOnce(Object.assign(new Error('deadlock'), { code: '40P01' }))
    await h.svc.update('t1', 'Team', undefined, who('admin-1', 'ADMIN'))
    expect(h.transaction).toHaveBeenCalledTimes(2)
    expect(h.set).toHaveBeenCalledOnce()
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

  it.each([
    ['ADMIN', 'admin-1', true],
    ['HR', 'hr-1', true],
    ['MANAGER', MGR, false],
  ])('the fields of the edit form come with the form: %s', async (role, id, has) => {
    const members = [{ userId: 'hr-1', leftAt: null, user: { role: 'HR' } }]
    const h = harness({ managerId: MGR, members })
    const answer = await h.svc.update('t1', 'Renamed', 'text', who(id, role))
    expect(answer).toMatchObject({ id: 't1', name: 'Renamed' })
    expect(answer?.notes).toBe(has ? 'text' : undefined)
    expect('notes' in answer!).toBe(has)
    expect('seniorSharePercentOverride' in answer!).toBe(has)
  })
})

describe('TeamsService.update — the locked session user decides', () => {
  it('the fields of the edit form follow the locked role', async () => {
    const h = harness({ managerId: MGR, seniorSharePercentOverride: 40 })
    const operator = who(MGR, 'ADMIN')
    const answer = await h.svc.update('t1', 'X', 'text', operator)
    expect(answer).toMatchObject({ id: 't1', name: 'X' })
    expect('notes' in answer!).toBe(false)
    await expect(
      h.svc.update('t1', 'X', undefined, operator, { seniorSharePercentOverride: 40 }),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: 'TEAM_SENIOR_SHARE_OVERRIDE_TEAM_LEVEL_FORBIDDEN' },
    })
    expect(h.set).toHaveBeenCalledOnce()
  })

  const HR = 'hr-1'
  const seated = [{ userId: HR, leftAt: null, user: { role: 'HR' } }]
  const plain = { status: 403, message: 'Forbidden' }

  it.each([
    ['the share override', { seniorSharePercentOverride: 40 }],
    ['the manager', { managerId: null }],
  ])('an ADMIN who is an HR by now may not change %s', async (_l, extra) => {
    const h = harness({ managerId: MGR, members: seated })
    h.lock.roles[HR] = 'HR'
    const answer = h.svc.update('t1', 'X', undefined, who(HR, 'ADMIN'), extra)
    await expect(answer).rejects.toMatchObject({
      status: 403,
      response: {
        code:
          'managerId' in extra
            ? 'MANAGER_ASSIGN_ADMIN_ONLY'
            : 'TEAM_SENIOR_SHARE_OVERRIDE_TEAM_LEVEL_FORBIDDEN',
      },
    })
    expect(h.set).not.toHaveBeenCalled()
  })

  it('an ADMIN who has no team role by now is refused', async () => {
    const h = harness({ managerId: MGR })
    h.lock.roles['admin-1'] = 'JUNIOR'
    await expect(h.svc.update('t1', 'X', undefined, who('admin-1', 'ADMIN'))).rejects.toMatchObject(
      plain,
    )
    expect(h.set).not.toHaveBeenCalled()
  })

  it('an archived operator is refused, the team not locked', async () => {
    const h = harness({ managerId: MGR })
    h.lock.archivedAt = new Date()
    await expect(h.svc.update('t1', 'X', undefined, who('admin-1', 'ADMIN'))).rejects.toMatchObject(
      { status: 403, response: { code: 'FORBIDDEN_INSUFFICIENT_ROLE' } },
    )
    expect(h.lock.teamLocks).toEqual([])
    expect(h.set).not.toHaveBeenCalled()
  })

  it('under impersonation the role of the impersonated user decides, not that of the operator', async () => {
    const h = harness({ managerId: 'someone-else' })
    await expect(
      h.svc.update('t1', 'X', undefined, who(MGR, 'ADMIN', 'admin-1')),
    ).rejects.toMatchObject({ status: 403, response: { code: 'MANAGER_TEAM_OUT_OF_SCOPE' } })
    expect(h.set).not.toHaveBeenCalled()
  })

  it('an HR who loses the membership while the call waits is refused', async () => {
    const h = harness({ managerId: MGR, members: seated })
    h.findFirst.mockResolvedValueOnce({ ...h.stored })
    h.stored.members = []
    await expect(h.svc.update('t1', 'X', undefined, who(HR, 'HR'))).rejects.toMatchObject(plain)
    expect(h.lock.teamLocks).toEqual([['no key update', 't1']])
    expect(h.set).not.toHaveBeenCalled()
  })

  it.each([
    ['an HR of another team', who(HR, 'HR'), {}],
    ['a MANAGER of another team', who(NEW_MGR, 'MANAGER'), {}],
    ['an HR of the team who changes the override', who('hr-2', 'HR'), { override: 40 }],
  ])('%s is refused before any lock', async (_l, user, { override }: { override?: number }) => {
    const h = harness({
      managerId: MGR,
      members: [{ userId: 'hr-2', leftAt: null, user: { role: 'HR' } }],
    })
    await expect(
      h.svc.update('t1', 'X', undefined, user, { seniorSharePercentOverride: override }),
    ).rejects.toMatchObject({ status: 403 })
    expect([h.lock.locks, h.lock.teamLocks]).toEqual([[], []])
  })
})
