import { describe, expect, it } from 'vitest'
import { managerCreateUserSchema } from './users'

// Manager-role plan PR 3 (design §5): the MANAGER create payload.
const base = { email: 'new@cc.com', displayName: 'New Person', role: 'JUNIOR' }

describe('managerCreateUserSchema', () => {
  it.each(['SENIOR', 'JUNIOR', 'HR'])('accepts role %s without requisites', (role) => {
    expect(managerCreateUserSchema.safeParse({ ...base, role }).success).toBe(true)
  })

  it.each(['ADMIN', 'MANAGER', 'DROP'])('rejects role %s', (role) => {
    expect(managerCreateUserSchema.safeParse({ ...base, role }).success).toBe(false)
  })

  it('strips payout requisites and the personal address', () => {
    const parsed = managerCreateUserSchema.parse({
      ...base,
      paymentMethod: 'USDT_ERC20',
      walletUsdtErc20: `0x${'a'.repeat(40)}`,
      bankUahIban: `UA${'1'.repeat(27)}`,
      personalEmail: 'me@personal.com',
    })
    expect(parsed).toEqual(base)
  })

  it('keeps the user-level defaults and the legal name', () => {
    const parsed = managerCreateUserSchema.parse({
      ...base,
      monthlySalary: 1000,
      salaryCurrency: 'USD',
      seniorSharePercent: 40,
      legalFullName: 'Шевченко Тарас Григорович',
    })
    expect(parsed).toMatchObject({
      monthlySalary: 1000,
      salaryCurrency: 'USD',
      seniorSharePercent: 40,
      legalFullName: 'Шевченко Тарас Григорович',
    })
  })

  it('JOIN_DROP_TEAM needs a drop team id', () => {
    const r = managerCreateUserSchema.safeParse({
      ...base,
      role: 'SENIOR',
      teamMode: 'JOIN_DROP_TEAM',
    })
    expect(r.success).toBe(false)
    expect(r.error?.issues).toEqual([
      expect.objectContaining({
        code: 'custom',
        path: ['dropTeamId'],
        message: 'zod.DROP_TEAM_ID_REQUIRED',
      }),
    ])
    const ok = {
      ...base,
      role: 'SENIOR',
      teamMode: 'JOIN_DROP_TEAM',
      dropTeamId: crypto.randomUUID(),
    }
    expect(managerCreateUserSchema.safeParse(ok).success).toBe(true)
    expect(managerCreateUserSchema.safeParse({ ...base, teamMode: 'CREATE_NEW' }).success).toBe(
      true,
    )
  })
})
