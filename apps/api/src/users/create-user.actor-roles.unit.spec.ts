/**
 * manager-role plan PR 2 (review round 1, SPEC-H-2): `createUser` checks its ACTOR's role itself.
 * Before, only the controller's `@Roles('ADMIN', 'HR')` held this back: the service's HR branches
 * (`actorRole === 'HR'`) narrowed an HR, and every other actor role was treated like ADMIN (any
 * `hrIds`, any drop team). The actor role is now an allow-list; a role it does not name is refused
 * before anything is read or written. `Record<Role, …>` makes a new role fail typecheck until its
 * row is written.
 */
import { describe, expect, it, vi } from 'vitest'
import type { Role } from '@crm/shared'

import { CREATED, baseInput, code, inserts, makeHarness } from '../test/create-user-harness'
import type { UsersService } from './users.service'

// r5 4.6 S5: the roster dirty producers are proven in job-sourcing; here they are inert.
vi.mock('../job-sourcing/dirty-producers')
// The operator's own rows are proven in write-actor-locks.unit.spec.ts.
vi.mock('./manager-user-writes', async (original) =>
  (await import('../test/without-actor-lock')).withoutActorLock(original),
)

const ACTOR_MAY_CREATE: Record<Role, boolean> = {
  ADMIN: true,
  HR: true,
  SENIOR: false,
  JUNIOR: false,
  DROP: false,
  MANAGER: true, // manager-role plan PR 3: scoped by assertManagerMayCreate
}

/** true = the actor got past the role check (whatever happened later); false = refused by it. */
async function passes(actorRole: string): Promise<boolean> {
  const h = makeHarness({ created: { ...CREATED, role: 'JUNIOR' } })
  // the shared harness types `service` as `never` (pre-existing, `create-user.unit.spec.ts` too)
  return (h.service as unknown as Pick<UsersService, 'createUser'>)
    .createUser(baseInput({ actorRole: actorRole as Role, actorId: 'actor-1' }))
    .then(
      () => true,
      (e: unknown) => {
        const refused = JSON.stringify(e).includes('FORBIDDEN_INSUFFICIENT_ROLE')
        if (refused) {
          expect(e).toMatchObject(code('FORBIDDEN_INSUFFICIENT_ROLE', 403))
          expect(h.db.transaction).not.toHaveBeenCalled()
          expect(inserts(h.log, 'users')).toHaveLength(0)
        }
        return !refused
      },
    )
}

describe('createUser — actor role allow-list, every role', () => {
  it.each(Object.entries(ACTOR_MAY_CREATE))('actor %s gets past the check = %s', async (r, ok) => {
    expect(await passes(r)).toBe(ok)
  })

  it('an actor role no branch names is refused, nothing written', async () => {
    expect(await passes('ACCOUNTANT')).toBe(false)
  })
})
