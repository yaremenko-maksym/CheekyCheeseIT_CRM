import { describe, expect, it } from 'vitest'
import { managerCreateDropSchema, managerCreateUserSchema } from './users'

// Manager-role plan PR 3 (design §5): the MANAGER create payload.
const base = {
  email: 'new@cc.com',
  displayName: 'New Person',
  role: 'JUNIOR',
  legalFullName: 'Шевченко Тарас Григорович',
  monthlySalary: 1000, // a JUNIOR / HR needs one (salary-required.ts)
}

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

  // Item 9: same contract rule as the ADMIN path (`createUserSchema`): every role a manager
  // creates is a contract role, so the legal full name is required.
  it.each(['SENIOR', 'JUNIOR', 'HR'])('role %s without a legal name is refused', (role) => {
    const { legalFullName: _omit, ...noName } = base
    for (const v of [noName, { ...noName, legalFullName: '      ' }]) {
      const r = managerCreateUserSchema.safeParse({ ...v, role })
      expect(r.error?.issues).toEqual([
        expect.objectContaining({
          code: 'custom',
          path: ['legalFullName'],
          message: 'zod.LEGAL_FULL_NAME_REQUIRED_FOR_CONTRACT',
        }),
      ])
    }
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

describe('managerCreateDropSchema', () => {
  const drop = {
    email: 'drop@cc.com',
    displayName: 'New Drop',
    legalFullName: 'Шевченко Тарас Григорович',
    hrIds: [crypto.randomUUID()],
  }

  it('accepts a drop without requisites and strips any it is sent, the removed team channel too', () => {
    expect(
      managerCreateDropSchema.parse({
        ...drop,
        dropSharePercent: 7,
        registrationAddress: 'Kyiv',
        locale: 'en',
        telegramChannel: '@drop_team',
        paymentMethod: 'USDT_ERC20',
        walletUsdtErc20: `0x${'a'.repeat(40)}`,
        walletUsdtLabel: 'main',
        bankUahRecipient: 'X',
        bankUahIban: `UA${'1'.repeat(27)}`,
        bankUahRnokpp: '1234567890',
        bankUahBankName: 'Bank',
      }),
    ).toEqual({
      ...drop,
      dropSharePercent: 7,
      registrationAddress: 'Kyiv',
      locale: 'en',
    })
  })

  it('a blank or missing legal name is refused with the contract message', () => {
    const { legalFullName: _omit, ...noName } = drop
    for (const v of [noName, { ...noName, legalFullName: '      ' }]) {
      expect(managerCreateDropSchema.safeParse(v).error?.issues).toEqual([
        expect.objectContaining({
          code: 'custom',
          path: ['legalFullName'],
          message: 'zod.LEGAL_FULL_NAME_REQUIRED_FOR_CONTRACT',
        }),
      ])
    }
  })

  it('at least one HR, as on the ADMIN path', () => {
    expect(managerCreateDropSchema.safeParse({ ...drop, hrIds: [] }).success).toBe(false)
  })

  it('a null language is refused: the column is NOT NULL, a missing one takes its default', () => {
    expect(managerCreateDropSchema.safeParse({ ...drop, locale: null }).error?.issues).toEqual([
      expect.objectContaining({ path: ['locale'] }),
    ])
    expect(managerCreateDropSchema.safeParse(drop).success).toBe(true)
  })
})
