import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { managerCreateUserInput } from './user-create-input.util'
import { UsersController } from './users.controller'

/**
 * What each creator may set on a new user or drop: the exact input that `POST /users` and
 * `POST /users/drops` hand to the service, for a body with every field and for the shortest one.
 * An HR or a MANAGER sends the finance and personal fields too, and they must not get through.
 */

const HR_ID = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1'
const DROP_TEAM_ID = 'b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2'
const PROJECT_ID = 'c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3'
const MANAGER_ID = 'd4d4d4d4-d4d4-4d4d-8d4d-d4d4d4d4d4d4'

const PROFILE = {
  telegram: '@new_user',
  phone: '+380501112233',
  avatarUrl: 'https://example.test/a.png',
  techStack: ['Python'],
}
const NO_PROFILE = { telegram: null, phone: null, avatarUrl: null, techStack: null }

const WALLET = { walletUsdtErc20: `0x${'a'.repeat(40)}`, walletUsdtLabel: 'main' }
const NO_WALLET = { walletUsdtErc20: null, walletUsdtLabel: null }
const BANK = {
  bankUahRecipient: 'Recipient',
  bankUahIban: `UA${'1'.repeat(27)}`,
  bankUahRnokpp: '1234567890',
  bankUahBankName: 'Bank',
}
const NO_BANK = {
  bankUahRecipient: null,
  bankUahIban: null,
  bankUahRnokpp: null,
  bankUahBankName: null,
}
const NAMES = { email: 'new@test.spec', displayName: 'New User' }
const LEGAL = { legalFullName: 'Шевченко Тарас Григорович' }
const ADDRESS = { registrationAddress: 'Kyiv, 1' }

/** Every field of a SENIOR create body; the values differ from every default. */
const FULL_SENIOR = {
  ...NAMES,
  ...PROFILE,
  ...WALLET,
  ...BANK,
  ...LEGAL,
  ...ADDRESS,
  personalEmail: 'home@test.spec',
  role: 'SENIOR',
  technicalRoles: ['BACKEND_ENGINEER'],
  seniorSharePercent: 0,
  monthlySalary: 1500,
  salaryCurrency: 'USD',
  hrIds: [HR_ID],
  projectId: PROJECT_ID,
  paymentMethod: 'USDT_ERC20',
  teamMode: 'JOIN_DROP_TEAM',
  dropTeamId: DROP_TEAM_ID,
  locale: 'en',
}

function run(role: SessionUser['role'], session: Partial<SessionUser> = {}) {
  const actor = { id: `actor-${role}`, role, ...session } as unknown as SessionUser
  const createUser = vi.fn(async (_input: unknown) => ({ id: 'created' }))
  const createDrop = vi.fn(async (_input: unknown, _actor: unknown) => ({ user: { id: 'drop' } }))
  const controller = new UsersController(
    {
      createUser,
      createDrop,
      findById: async () => ({ id: actor.id, role }),
      buildProfileView: async () => ({ user: {} }),
    } as never,
    {} as never,
    {} as never,
    {} as never,
  )
  return {
    async user(body: unknown) {
      await controller.createUser(actor, body)
      expect(createUser).toHaveBeenCalledTimes(1)
      return createUser.mock.calls[0]![0]
    },
    async drop(body: unknown) {
      await controller.createDrop(actor, body)
      expect(createDrop).toHaveBeenCalledTimes(1)
      const [input, by] = createDrop.mock.calls[0]!
      expect(by).toBe(actor)
      return input
    },
  }
}

describe('create a user: what reaches the service', () => {
  it('ADMIN, every field: passed on, with the actor', async () => {
    expect(await run('ADMIN').user(FULL_SENIOR)).toStrictEqual({
      ...NAMES,
      ...PROFILE,
      ...WALLET,
      ...BANK,
      ...LEGAL,
      ...ADDRESS,
      personalEmail: 'home@test.spec',
      role: 'SENIOR',
      technicalRoles: ['BACKEND_ENGINEER'],
      seniorSharePercent: 0,
      monthlySalary: 1500,
      salaryCurrency: 'USD',
      hrIds: [HR_ID],
      projectId: PROJECT_ID,
      paymentMethod: 'USDT_ERC20',
      teamMode: 'JOIN_DROP_TEAM',
      dropTeamId: DROP_TEAM_ID,
      locale: 'en',
      actorRole: 'ADMIN',
      actorId: 'actor-ADMIN',
      impersonatorId: undefined,
    })
  })

  it.each(['ADMIN', 'HR', 'MANAGER'] as const)(
    '%s: the ADMIN behind an impersonation',
    async (role) => {
      const input = await run(role, { impersonatorId: 'real-1' }).user(FULL_SENIOR)
      expect(input).toMatchObject({ actorId: `actor-${role}`, impersonatorId: 'real-1' })
    },
  )

  it('ADMIN, a MANAGER with the shortest body: null for what is missing, no key for an option', async () => {
    const body = { ...NAMES, ...WALLET, role: 'MANAGER', paymentMethod: 'USDT_ERC20' }
    expect(await run('ADMIN').user({ ...body, managerSharePercent: 12 })).toStrictEqual({
      ...NAMES,
      ...NO_PROFILE,
      ...WALLET,
      ...NO_BANK,
      personalEmail: null,
      role: 'MANAGER',
      technicalRoles: undefined,
      managerSharePercent: 12,
      monthlySalary: null,
      hrIds: [],
      projectId: null,
      paymentMethod: 'USDT_ERC20',
      actorRole: 'ADMIN',
      actorId: 'actor-ADMIN',
      impersonatorId: undefined,
    })
  })

  it('ADMIN, paid to a bank account: the wallet fields are null', async () => {
    const body = { ...NAMES, ...BANK, ...LEGAL, role: 'JUNIOR', monthlySalary: 900 }
    expect(await run('ADMIN').user({ ...body, paymentMethod: 'BANK_UAH_FOP' })).toMatchObject({
      ...NO_WALLET,
      ...BANK,
      paymentMethod: 'BANK_UAH_FOP',
    })
  })

  it('HR, every field: no salary, requisites, legal name, address or personal e-mail', async () => {
    expect(await run('HR').user(FULL_SENIOR)).toStrictEqual({
      ...NAMES,
      ...PROFILE,
      ...NO_WALLET,
      ...NO_BANK,
      personalEmail: null,
      role: 'SENIOR',
      technicalRoles: ['BACKEND_ENGINEER'],
      seniorSharePercent: 0,
      monthlySalary: null,
      hrIds: [HR_ID],
      projectId: PROJECT_ID,
      teamMode: 'JOIN_DROP_TEAM',
      dropTeamId: DROP_TEAM_ID,
      locale: 'en',
      actorRole: 'HR',
      actorId: 'actor-HR',
      impersonatorId: undefined,
    })
  })

  it('HR, the shortest body, and the manager of a new team', async () => {
    const shortest = {
      ...NAMES,
      ...NO_PROFILE,
      ...NO_WALLET,
      ...NO_BANK,
      personalEmail: null,
      role: 'SENIOR',
      technicalRoles: undefined,
      monthlySalary: null,
      hrIds: [],
      projectId: null,
      actorRole: 'HR',
      actorId: 'actor-HR',
      impersonatorId: undefined,
    }
    const body = { ...NAMES, role: 'SENIOR' }
    expect(await run('HR').user(body)).toStrictEqual(shortest)
    expect(await run('HR').user({ ...body, managerId: MANAGER_ID })).toStrictEqual({
      ...shortest,
      teamManagerId: MANAGER_ID,
    })
  })

  it('MANAGER, every field: no requisites, payment method or personal e-mail', async () => {
    expect(await run('MANAGER').user(FULL_SENIOR)).toStrictEqual({
      ...NAMES,
      ...PROFILE,
      ...NO_WALLET,
      ...NO_BANK,
      ...LEGAL,
      ...ADDRESS,
      personalEmail: null,
      role: 'SENIOR',
      technicalRoles: ['BACKEND_ENGINEER'],
      seniorSharePercent: 0,
      monthlySalary: 1500,
      salaryCurrency: 'USD',
      hrIds: [HR_ID],
      projectId: PROJECT_ID,
      teamMode: 'JOIN_DROP_TEAM',
      dropTeamId: DROP_TEAM_ID,
      locale: 'en',
      actorRole: 'MANAGER',
      actorId: 'actor-MANAGER',
      impersonatorId: undefined,
    })
  })

  it('MANAGER, the shortest body', async () => {
    expect(await run('MANAGER').user({ ...NAMES, ...LEGAL, role: 'SENIOR' })).toStrictEqual({
      ...NAMES,
      ...NO_PROFILE,
      ...NO_WALLET,
      ...NO_BANK,
      ...LEGAL,
      personalEmail: null,
      role: 'SENIOR',
      technicalRoles: undefined,
      monthlySalary: null,
      hrIds: [],
      projectId: null,
      actorRole: 'MANAGER',
      actorId: 'actor-MANAGER',
      impersonatorId: undefined,
    })
  })

  it('MANAGER: no legal name key at all when there is none, not a key with undefined', () => {
    // The schema refuses such a body, so the endpoint cannot show this: the function is called itself.
    const actor = { id: 'actor-MANAGER', role: 'MANAGER' } as unknown as SessionUser
    const input = managerCreateUserInput({ ...NAMES, role: 'SENIOR' }, actor)
    expect(Object.keys(input)).not.toContain('legalFullName')
  })

  it.each(['ADMIN', 'MANAGER'] as const)(
    '%s: a salary of 0 stays 0, it is not missing',
    async (role) => {
      expect(await run(role).user({ ...FULL_SENIOR, monthlySalary: 0 })).toHaveProperty(
        'monthlySalary',
        0,
      )
    },
  )
})

describe('create a drop: what reaches the service', () => {
  const FULL_DROP = {
    ...NAMES,
    ...PROFILE,
    ...WALLET,
    ...BANK,
    ...LEGAL,
    ...ADDRESS,
    dropSharePercent: 0,
    paymentMethod: 'BANK_UAH_FOP',
    hrIds: [HR_ID],
    locale: 'en',
  }

  it('ADMIN: every field, and null for what is missing', async () => {
    expect(await run('ADMIN').drop(FULL_DROP)).toStrictEqual(FULL_DROP)
    const bank = { ...NAMES, ...BANK, ...LEGAL, paymentMethod: 'BANK_UAH_FOP', hrIds: [HR_ID] }
    expect(await run('ADMIN').drop(bank)).toStrictEqual({
      ...bank,
      ...NO_PROFILE,
      ...NO_WALLET,
      registrationAddress: null,
    })
    const usdt = { ...NAMES, ...WALLET, ...LEGAL, paymentMethod: 'USDT_ERC20', hrIds: [HR_ID] }
    expect(await run('ADMIN').drop(usdt)).toMatchObject({ ...WALLET, ...NO_BANK })
  })

  it('MANAGER: no payout requisites, whatever he sends', async () => {
    const allowed = { ...NAMES, ...PROFILE, ...LEGAL, ...ADDRESS, hrIds: [HR_ID] }
    expect(await run('MANAGER').drop(FULL_DROP)).toStrictEqual({
      ...allowed,
      dropSharePercent: 0,
      locale: 'en',
    })
    expect(await run('MANAGER').drop({ ...NAMES, ...LEGAL, hrIds: [HR_ID] })).toStrictEqual({
      ...NAMES,
      ...NO_PROFILE,
      ...LEGAL,
      registrationAddress: null,
      hrIds: [HR_ID],
    })
  })
})
