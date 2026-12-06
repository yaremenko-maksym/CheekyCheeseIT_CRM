/**
 * manager-role plan PR 2 (SPEC-H-2): `InterviewsService.findBySenior` (GET /interviews) for every
 * role. Before this round the role chain fell through for a role it does not name: a MANAGER (or a
 * retired role) with a `seniorId` read that senior's board at the service layer, held back only by
 * the controller's `@Roles`. The chain now ends in a deny tail: ADMIN reads any board, a role the
 * chain does not name gets 403. `Record<Role, …>` makes a new role fail typecheck until its row is
 * written.
 */
import { HttpException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import type { Role, SessionUser } from '@crm/shared'

import { InterviewsService } from './interviews.service'
import { compileWhere } from '../finance/__test-helpers__/drizzle-where-introspection'

const SENIOR_ID = 'b1000000-0000-4000-aa00-000000000001'

/** Whether a viewer of each role, passing another senior's id, gets that senior's board. */
const READS_FOREIGN_BOARD: Record<Role, boolean> = {
  ADMIN: true,
  // SENIOR is forced to his own board (seniorId is overwritten), never the foreign one.
  SENIOR: false,
  // HR is not in the senior's team here (empty membership) -> refused.
  HR: false,
  JUNIOR: false,
  DROP: false,
  // PR 3b: MANAGER reads the boards of the seniors he reads; this senior is not one of them.
  MANAGER: false,
}

function service() {
  const findMany = vi.fn().mockResolvedValue([])
  const db = {
    db: {
      query: {
        interviews: { findMany },
        teamMembers: { findMany: vi.fn().mockResolvedValue([]) },
      },
    },
  }
  const accessPolicy = {
    assertSeniorHasActiveTeam: vi.fn().mockResolvedValue(undefined),
    getAccessibleSeniorIds: vi.fn().mockResolvedValue(new Set<string>()),
  }
  const svc = new InterviewsService(db as never, {} as never, accessPolicy as never)
  return { svc, findMany, accessPolicy }
}

function viewer(role: string): SessionUser {
  return {
    id: 'c1000000-0000-4000-aa00-000000000009',
    email: 'fbs-viewer@test.spec',
    displayName: 'FBS Viewer',
    role,
  } as unknown as SessionUser
}

/** true = the foreign senior's board was queried; false = refused with a 403. */
async function readsForeign(role: string): Promise<boolean> {
  const { svc, findMany } = service()
  return svc.findBySenior(SENIOR_ID, viewer(role)).then(
    () => {
      return compileWhere(findMany.mock.calls[0]?.[0]?.where).params.includes(SENIOR_ID)
    },
    (e: unknown) => {
      expect(e).toBeInstanceOf(HttpException)
      expect((e as HttpException).getStatus()).toBe(403)
      return false
    },
  )
}

describe('InterviewsService.findBySenior — every role (exhaustive, deny tail)', () => {
  it.each(Object.entries(READS_FOREIGN_BOARD))(
    '%s passing another senior id: reads that board = %s',
    async (role, ok) => {
      expect(await readsForeign(role)).toBe(ok)
    },
  )

  it('a role the chain does not name is refused (403), the board is never queried', async () => {
    const { svc, findMany } = service()
    await expect(svc.findBySenior(SENIOR_ID, viewer('ACCOUNTANT'))).rejects.toMatchObject({
      status: 403,
      response: { code: 'FORBIDDEN_INSUFFICIENT_ROLE' },
    })
    expect(findMany).not.toHaveBeenCalled()
  })

  it('a MANAGER (PR 3b): a senior outside his scope 403s, no id 403s, the board is never queried', async () => {
    for (const id of [SENIOR_ID, undefined]) {
      const { svc, findMany } = service()
      await expect(svc.findBySenior(id, viewer('MANAGER'))).rejects.toMatchObject({ status: 403 })
      expect(findMany).not.toHaveBeenCalled()
    }
  })

  it('a MANAGER (PR 3b) reads the board of a senior in his scope', async () => {
    const { svc, findMany, accessPolicy } = service()
    accessPolicy.getAccessibleSeniorIds.mockResolvedValue(new Set([SENIOR_ID]))
    await svc.findBySenior(SENIOR_ID, viewer('MANAGER'))
    expect(compileWhere(findMany.mock.calls[0]?.[0]?.where).params).toEqual([SENIOR_ID])
  })
})
