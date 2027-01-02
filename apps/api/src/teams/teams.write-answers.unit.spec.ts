import type { SessionUser } from '@crm/shared'
import { describe, expect, it, vi } from 'vitest'
import { teams } from '../database/schema'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { TeamsService } from './teams.service'

vi.mock('../job-sourcing/dirty-producers')
vi.mock('../common/manager-scope', async (original) => ({
  ...(await original<object>()),
  isExclusivelyMine: async () => true,
}))
vi.mock('./team-membership-read.util', async (original) => ({
  ...(await original<object>()),
  assertUserRole: async () => undefined,
}))
vi.mock('../users/archive-scope-lock.util', async (original) => ({
  ...(await original<object>()),
  lockTiesOf: async () => undefined,
}))
vi.mock('./team-access.util', async (original) => ({
  ...(await original<object>()),
  lockTeamActor: async () => [{ id: 'sen-1', role: 'SENIOR', archivedAt: null }],
}))
vi.mock('./team-members-write.util', async (original) => ({
  ...(await original<object>()),
  addTeamMembers: async () => undefined,
  lockJoiningUsers: async () => undefined,
}))
vi.mock('./team-membership.util', async (original) => ({
  ...(await original<object>()),
  assertManagerStillMayAdd: async () => undefined,
  assertSeniorOnNoActiveTeam: async () => undefined,
  detachActiveSeniors: async () => [],
}))

const FORM = { notes: 'text', seniorSharePercentOverride: 26 }
const STORED = { id: 't1', name: 'Team', type: 'DROP', archivedAt: null, managerId: 'mgr-1' }

function service() {
  const returning = async () => [{ ...STORED, ...FORM }]
  const rows = (table: unknown) =>
    Object.assign(
      Promise.resolve([table === teams ? STORED : { role: 'SENIOR', archivedAt: null }]),
      {
        for: () => rows(table),
      },
    )
  const tx = {
    select: () => ({ from: (table: unknown) => ({ where: () => rows(table) }) }),
    insert: () => ({ values: () => ({ returning }) }),
    update: () => ({ set: () => ({ where: () => ({ returning }) }) }),
  }
  const db = { ...tx, transaction: async (run: (handle: unknown) => unknown) => run(tx) }
  return new TeamsService({ db } as never, {} as never, {} as never, makeNotificationsStub())
}

const WRITES: [string, (who: SessionUser) => Promise<object>][] = [
  ['create', (who) => service().create('Team', 'sen-1', ['hr-1'], who)],
  ['rotateSenior', (who) => service().rotateSenior('t1', 'sen-1', who)],
]

describe.each(WRITES)(
  'TeamsService.%s: the fields of the edit form come with the form',
  (_name, write) => {
    it('ADMIN: they are in the answer', async () => {
      const answer = await write({ id: 'admin-1', role: 'ADMIN' } as SessionUser)
      expect(answer).toEqual({ ...STORED, ...FORM })
    })

    it('MANAGER: the answer is the team without them', async () => {
      const answer = await write({ id: 'mgr-1', role: 'MANAGER' } as SessionUser)
      expect(answer).toEqual(STORED)
    })
  },
)
