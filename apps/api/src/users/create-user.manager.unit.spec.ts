/**
 * Manager-role plan PR 3 (design §5 "Create users"): the MANAGER path of `POST /users`, unit
 * doubles (the mutation gate runs unit specs only; the HTTP proof is
 * `users.manager-scope.rbac.integration.spec.ts`).
 *
 * Controller: the role is checked on the raw body (403, not a schema 400), requisites and the
 * personal address never reach the service, the session actor is forwarded. Service: the scope
 * check runs before anything is read by email or written; `createdById` is the session actor; a
 * team created with a senior by a MANAGER is his.
 */
import type { SessionUser } from '@crm/shared'
import { describe, expect, it, vi } from 'vitest'

import { CREATED, baseInput, code, inserts, makeHarness } from '../test/create-user-harness'
import { assertAssignableManager } from '../common/manager-assign'
import { joinJuniorProject } from './junior-project.util'
import { assertManagerMayCreate } from './manager-create.util'
import { lockTiesOf } from './archive-scope-lock.util'
import { UsersController } from './users.controller'
import type { UsersService } from './users.service'

// The operator's own rows are proven in write-actor-locks.unit.spec.ts.
vi.mock('./manager-user-writes', async (original) =>
  (await import('../test/without-actor-lock')).withoutActorLock(original),
)

vi.mock('../job-sourcing/dirty-producers')
vi.mock('./junior-project.util')
vi.mock('./archive-scope-lock.util')
vi.mock('../common/manager-assign', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../common/manager-assign')>()),
  assertAssignableManager: vi.fn(),
}))
vi.mock('./manager-create.util', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./manager-create.util')>()),
  assertManagerMayCreate: vi.fn(),
}))

const MGR = 'c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3'
const manager = { id: MGR, role: 'MANAGER' } as unknown as SessionUser
const mayCreate = vi.mocked(assertManagerMayCreate)

const payload = {
  email: 'new-junior@test.spec',
  displayName: 'New Junior',
  role: 'JUNIOR',
  monthlySalary: 900,
  salaryCurrency: 'USD',
  projectId: 'd4d4d4d4-d4d4-4d4d-8d4d-d4d4d4d4d4d4',
  legalFullName: 'Шевченко Тарас Григорович',
  personalEmail: 'home@test.spec',
  paymentMethod: 'USDT_ERC20',
  walletUsdtErc20: `0x${'a'.repeat(40)}`,
  walletUsdtLabel: 'manager wallet',
  bankUahRecipient: 'Manager',
  bankUahIban: `UA${'1'.repeat(27)}`,
  bankUahRnokpp: '1234567890',
  bankUahBankName: 'Bank',
}

function controllerWith() {
  const createUser = vi.fn().mockResolvedValue({ id: 'created' })
  const views = {
    findById: vi.fn().mockResolvedValue({ id: MGR, role: 'MANAGER' }),
    buildProfileView: vi.fn().mockResolvedValue({ user: { id: 'created', projected: true } }),
  }
  const c = new UsersController(
    { createUser, ...views } as never,
    {} as never,
    {} as never,
    {} as never,
  )
  return { c, createUser }
}

describe('UsersController.createUser — MANAGER', () => {
  it('forwards the profile, the defaults and the actor; requisites and the personal e-mail are nulled', async () => {
    const { c, createUser } = controllerWith()
    await c.createUser(manager, payload)
    expect(createUser).toHaveBeenCalledTimes(1)
    expect(createUser.mock.calls[0]![0]).toEqual({
      email: payload.email,
      personalEmail: null,
      displayName: payload.displayName,
      role: 'JUNIOR',
      telegram: null,
      phone: null,
      avatarUrl: null,
      techStack: null,
      technicalRoles: undefined,
      monthlySalary: 900,
      salaryCurrency: 'USD',
      hrIds: [],
      projectId: payload.projectId,
      walletUsdtErc20: null,
      walletUsdtLabel: null,
      bankUahRecipient: null,
      bankUahIban: null,
      bankUahRnokpp: null,
      bankUahBankName: null,
      legalFullName: payload.legalFullName,
      actorRole: 'MANAGER',
      actorId: MGR,
    })
  })

  it('forwards the registration address when given (owner 2026-12-01, SR-M-1)', async () => {
    const { c, createUser } = controllerWith()
    await c.createUser(manager, { ...payload, registrationAddress: 'Kyiv, 1' })
    expect(createUser.mock.calls[0]![0]).toMatchObject({ registrationAddress: 'Kyiv, 1' })
  })

  it('forwards the share, team mode, drop team and locale when given', async () => {
    const { c, createUser } = controllerWith()
    const dropTeamId = 'e5e5e5e5-e5e5-4e5e-8e5e-e5e5e5e5e5e5'
    await c.createUser(manager, {
      email: 'new-senior@test.spec',
      displayName: 'New Senior',
      role: 'SENIOR',
      technicalRoles: ['BACKEND_ENGINEER'],
      seniorSharePercent: 0,
      teamMode: 'JOIN_DROP_TEAM',
      dropTeamId,
      locale: 'en',
      legalFullName: 'Шевченко Тарас Григорович',
    })
    expect(createUser.mock.calls[0]![0]).toMatchObject({
      role: 'SENIOR',
      seniorSharePercent: 0,
      teamMode: 'JOIN_DROP_TEAM',
      dropTeamId,
      locale: 'en',
    })
  })

  it.each(['ADMIN', 'MANAGER', 'DROP', 'ACCOUNTANT', undefined, 7])(
    'role %s on the raw body → 403 MANAGER_CREATE_ROLE_FORBIDDEN, service not called',
    async (role) => {
      const { c, createUser } = controllerWith()
      await expect(c.createUser(manager, { ...payload, role })).rejects.toMatchObject(
        code('MANAGER_CREATE_ROLE_FORBIDDEN', 403),
      )
      expect(createUser).not.toHaveBeenCalled()
    },
  )

  it('a non-object body → 403, not a crash', async () => {
    const { c } = controllerWith()
    await expect(c.createUser(manager, null)).rejects.toMatchObject(
      code('MANAGER_CREATE_ROLE_FORBIDDEN', 403),
    )
  })
})

const create = (h: ReturnType<typeof makeHarness>, over: Parameters<typeof baseInput>[0]) =>
  (h.service as unknown as Pick<UsersService, 'createUser'>).createUser(baseInput(over))

describe('UserCreationService.createUser — MANAGER', () => {
  it('runs the scope check with the session actor and the input, then writes createdById = actor', async () => {
    mayCreate.mockReset().mockResolvedValue(undefined)
    const h = makeHarness()
    const input = { actorRole: 'MANAGER' as const, actorId: MGR, projectId: 'p-1' }
    await create(h, input)
    // before the transaction, then in it on the locked rows
    const asked = expect.objectContaining({ role: 'JUNIOR', projectId: 'p-1' })
    expect(mayCreate.mock.calls).toEqual([
      [{ db: h.db }, MGR, asked],
      [{ db: h.tx }, MGR, asked],
    ])
    expect(inserts(h.log, 'users')[0]!.values).toMatchObject({ createdById: MGR })
    // The HRs' teams and projects are held before the second check reads them.
    expect(vi.mocked(lockTiesOf)).toHaveBeenCalledWith(h.tx, [])
    expect(vi.mocked(lockTiesOf).mock.invocationCallOrder[0]).toBeLessThan(
      mayCreate.mock.invocationCallOrder[1] ?? 0,
    )
    // asked again under the project lock, as the same actor
    const actor = { id: MGR, role: 'MANAGER' }
    expect(vi.mocked(joinJuniorProject)).toHaveBeenCalledWith(h.tx, CREATED.id, 'p-1', actor)
  })

  it('a refused scope check reads no email and writes nothing', async () => {
    mayCreate
      .mockReset()
      .mockRejectedValue(Object.assign(new Error('x'), { response: { code: 'MANAGER_X' } }))
    const h = makeHarness({ existingByEmail: { id: 'someone' } })
    await expect(create(h, { actorRole: 'MANAGER', actorId: MGR })).rejects.toMatchObject({
      response: { code: 'MANAGER_X' },
    })
    expect(h.log).toEqual([])
    expect(h.db.transaction).not.toHaveBeenCalled()
  })

  it('a senior he creates gets a new team he manages', async () => {
    mayCreate.mockReset().mockResolvedValue(undefined)
    const h = makeHarness({ created: { ...CREATED, role: 'SENIOR' } })
    await create(h, { role: 'SENIOR', actorRole: 'MANAGER', actorId: MGR })
    expect(inserts(h.log, 'teams')[0]!.values).toMatchObject({ managerId: MGR })
  })

  it.each([
    ['ADMIN', 'admin-1'],
    ['HR', 'hr-1'],
  ] as const)(
    '%s: no scope check, the new team has no manager, createdById = actor',
    async (role, id) => {
      mayCreate.mockReset()
      const h = makeHarness({
        created: { ...CREATED, role: 'SENIOR' },
        staffRoles: { 'hr-1': 'HR' },
      })
      await create(h, { role: 'SENIOR', actorRole: role, actorId: id })
      expect(mayCreate).not.toHaveBeenCalled()
      expect(inserts(h.log, 'teams')[0]!.values).toMatchObject({ managerId: null })
      expect(inserts(h.log, 'users')[0]!.values).toMatchObject({ createdById: id })
    },
  )
})

describe('UserCreationService.createUser — HR picks the manager of the new team (PR 3 p2a)', () => {
  const assignable = vi.mocked(assertAssignableManager)
  const hrSenior = (h: ReturnType<typeof makeHarness>, teamManagerId?: string) =>
    create(h, {
      role: 'SENIOR',
      actorRole: 'HR',
      actorId: 'hr-1',
      ...(teamManagerId !== undefined && { teamManagerId }),
    })
  const harness = () =>
    makeHarness({ created: { ...CREATED, role: 'SENIOR' }, staffRoles: { 'hr-1': 'HR' } })

  it('an assignable manager: checked, and the new team is his', async () => {
    assignable.mockReset().mockResolvedValue(undefined)
    const h = harness()
    h.joinLock.roles[MGR] = 'MANAGER'
    await hrSenior(h, MGR.toUpperCase())
    expect(assignable).toHaveBeenCalledTimes(1)
    expect(assignable.mock.calls[0]![1]).toBe(MGR.toUpperCase())
    // The manager and the HRs in one id order; `lockJoiningUsers` then finds its HR locked.
    expect(h.joinLock.locks).toEqual([
      ['share', MGR],
      ['share', 'hr-1'],
      ['share', 'hr-1'],
    ])
    expect(inserts(h.log, 'teams')[0]!.values).toMatchObject({ managerId: MGR.toUpperCase() })
  })

  it('no manager any more under his row lock: 400, nothing is written', async () => {
    assignable.mockReset().mockResolvedValue(undefined)
    const h = harness()
    h.joinLock.roles[MGR] = 'HR'
    await expect(hrSenior(h, MGR)).rejects.toMatchObject(code('MANAGER_ASSIGN_NOT_A_MANAGER', 400))
    expect(h.log.filter((e) => e.op === 'insert')).toEqual([])
  })

  it('the manager is checked, not the HR whose id comes first', async () => {
    assignable.mockReset().mockResolvedValue(undefined)
    const h = makeHarness({ created: { ...CREATED, role: 'SENIOR' }, staffRoles: { 'a-hr': 'HR' } })
    h.joinLock.roles[MGR] = 'MANAGER'
    await create(h, { role: 'SENIOR', actorRole: 'HR', actorId: 'a-hr', teamManagerId: MGR })
    expect(h.joinLock.locks.slice(0, 2)).toEqual([
      ['share', 'a-hr'],
      ['share', MGR],
    ])
    expect(inserts(h.log, 'teams')[0]!.values).toMatchObject({ managerId: MGR })
  })

  it('a senior who joins a drop team gets no new team: the manager is not locked', async () => {
    assignable.mockReset().mockResolvedValue(undefined)
    const h = harness()
    await create(h, {
      role: 'SENIOR',
      actorRole: 'ADMIN',
      teamMode: 'JOIN_DROP_TEAM',
      dropTeamId: 'dt-1',
      teamManagerId: MGR,
    })
    expect(h.joinLock.locks).toEqual([])
  })

  it('a refused manager: nothing is written', async () => {
    assignable
      .mockReset()
      .mockRejectedValue(
        Object.assign(new Error('x'), { response: { code: 'MANAGER_ASSIGN_NOT_A_MANAGER' } }),
      )
    const h = harness()
    await expect(hrSenior(h, MGR)).rejects.toMatchObject({
      response: { code: 'MANAGER_ASSIGN_NOT_A_MANAGER' },
    })
    expect(h.log).toEqual([])
  })

  it('no manager sent: no check, the team has no manager', async () => {
    assignable.mockReset()
    const h = harness()
    await hrSenior(h)
    expect(assignable).not.toHaveBeenCalled()
    expect(inserts(h.log, 'teams')[0]!.values).toMatchObject({ managerId: null })
  })
})
