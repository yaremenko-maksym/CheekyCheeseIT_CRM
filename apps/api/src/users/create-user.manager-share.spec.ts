/**
 * Owner 2026-12-09: a MANAGER is created with a share of net profit (1-100) and no salary. The
 * create schema refuses a MANAGER without it at the controller; `createUser` repeats the refusal
 * before any read or write, so a NULL percent (finance reads it as "unknown") is never inserted.
 */
import { describe, expect, it, vi } from 'vitest'
import { baseInput, code, makeHarness, usersInsertValues } from '../test/create-user-harness'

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
})
