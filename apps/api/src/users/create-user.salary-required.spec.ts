/**
 * Owner decision: every JUNIOR and HR has a monthly salary. The create schemas refuse one without
 * it at the controller; `createUser` repeats the refusal before any read or write, so a caller that
 * reaches the service without that parse (or a schema edit that drops the refinement) cannot
 * insert an unpaid JUNIOR / HR.
 */
import { describe, expect, it, vi } from 'vitest'
import { baseInput, code, makeHarness, usersInsertValues } from '../test/create-user-harness'

// The operator's own rows are proven in write-actor-locks.unit.spec.ts.
vi.mock('./manager-user-writes', async (original) =>
  (await import('../test/without-actor-lock')).withoutActorLock(original),
)

vi.mock('../job-sourcing/dirty-producers')

describe('UsersService.createUser — a JUNIOR / HR is created with a monthly salary', () => {
  it.each([
    ['JUNIOR', undefined],
    ['JUNIOR', null],
    ['HR', 0],
    ['HR', undefined],
  ] as const)('refuses a %s with salary %s before any db access', async (role, monthlySalary) => {
    for (const actorRole of ['ADMIN', 'MANAGER'] as const) {
      const h = makeHarness()
      await expect(
        h.service.createUser(
          baseInput({ role, monthlySalary, actorRole } as Parameters<typeof baseInput>[0]),
        ),
      ).rejects.toMatchObject(code('MONTHLY_SALARY_REQUIRED', 400))
      expect(h.log).toEqual([])
    }
  })

  it.each(['JUNIOR', 'HR'] as const)('creates a %s that has a salary', async (role) => {
    const h = makeHarness()
    await h.service.createUser(baseInput({ role, monthlySalary: 900 }))
    expect(usersInsertValues(h.log)).toMatchObject({ role, monthlySalary: '900' })
  })

  it('creates a SENIOR without a salary', async () => {
    const h = makeHarness()
    await h.service.createUser(
      baseInput({ role: 'SENIOR', monthlySalary: undefined } as unknown as Parameters<
        typeof baseInput
      >[0]),
    )
    expect(usersInsertValues(h.log)).toMatchObject({ role: 'SENIOR' })
  })
})
