/**
 * Owner 2026-12-09: a MANAGER is created with a share of net profit (1-100) and no salary. The
 * create schema refuses a MANAGER without it at the controller; `createUser` repeats the refusal
 * before any read or write, so a NULL percent (finance reads it as "unknown") is never inserted.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  baseInput,
  code,
  CREATED,
  makeHarness,
  usersInsertValues,
} from '../test/create-user-harness'

// The operator's own rows are proven in write-actor-locks.unit.spec.ts.
vi.mock('./manager-user-writes', async (original) =>
  (await import('../test/without-actor-lock')).withoutActorLock(original),
)

vi.mock('../job-sourcing/dirty-producers')

describe('UsersService.createUser — a MANAGER carries a share of net profit', () => {
  it.each([undefined, 0, 101, 40.5])(
    'refuses a MANAGER with share %s before any db access',
    async (managerSharePercent) => {
      const h = makeHarness()
      await expect(
        h.service.createUser(
          baseInput({ role: 'MANAGER', monthlySalary: null, managerSharePercent }),
        ),
      ).rejects.toMatchObject(code('MANAGER_SHARE_REQUIRED', 400))
      expect(h.log).toEqual([])
    },
  )

  it.each([1, 100])('accepts a MANAGER with the edge share %s', async (managerSharePercent) => {
    const h = makeHarness()
    await h.service.createUser(
      baseInput({ role: 'MANAGER', monthlySalary: null, managerSharePercent }),
    )
    expect(usersInsertValues(h.log)).toMatchObject({ role: 'MANAGER', managerSharePercent })
  })

  it('refuses a MANAGER that carries a salary', async () => {
    const h = makeHarness()
    await expect(
      h.service.createUser(
        baseInput({ role: 'MANAGER', monthlySalary: 900, managerSharePercent: 40 }),
      ),
    ).rejects.toMatchObject(code('MANAGER_NO_SALARY', 400))
    expect(h.log).toEqual([])
  })

  it('refuses the share on any other role', async () => {
    const h = makeHarness()
    await expect(
      h.service.createUser(
        baseInput({ role: 'JUNIOR', monthlySalary: 900, managerSharePercent: 40 }),
      ),
    ).rejects.toMatchObject(code('MANAGER_SHARE_MANAGER_ONLY', 400))
    expect(h.log).toEqual([])
  })

  it('inserts the MANAGER with his share in the same row', async () => {
    const h = makeHarness()
    await h.service.createUser(
      baseInput({ role: 'MANAGER', monthlySalary: null, managerSharePercent: 40 }),
    )
    expect(usersInsertValues(h.log)).toMatchObject({ role: 'MANAGER', managerSharePercent: 40 })
    expect(usersInsertValues(h.log)).not.toHaveProperty('monthlySalary')
  })

  it('leaves the share unset for any other role', async () => {
    const h = makeHarness()
    await h.service.createUser(baseInput({ role: 'JUNIOR', monthlySalary: 900 }))
    expect(usersInsertValues(h.log)).not.toHaveProperty('managerSharePercent')
  })

  it('records the share in the profile_created audit entry of a MANAGER', async () => {
    const h = makeHarness({ created: { ...CREATED, role: 'MANAGER', managerSharePercent: 40 } })
    await h.service.createUser(
      baseInput({ role: 'MANAGER', monthlySalary: null, managerSharePercent: 40 }),
    )
    expect(h.auditRecord).toHaveBeenCalledWith(
      {
        actorId: 'admin-1',
        targetId: CREATED.id,
        action: 'profile_created',
        changes: {
          displayName: { before: null, after: CREATED.displayName },
          role: { before: null, after: 'MANAGER' },
          managerSharePercent: { before: null, after: 40 },
        },
      },
      h.tx,
    )
  })

  it('keeps the share out of the profile_created audit entry of any other role', async () => {
    const h = makeHarness()
    await h.service.createUser(baseInput({ role: 'JUNIOR', monthlySalary: 900 }))
    expect(h.auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'profile_created',
        changes: {
          displayName: { before: null, after: CREATED.displayName },
          role: { before: null, after: 'JUNIOR' },
        },
      }),
      h.tx,
    )
  })
})
