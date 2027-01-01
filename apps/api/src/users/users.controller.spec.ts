import { describe, expect, it, beforeEach, vi } from 'vitest'
import { ForbiddenException } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'
import { UsersController } from './users.controller'
import { AUDIT_LOG_KEY } from '../common/decorators/audit-log.decorator'
import type { User } from '../database/schema'
import { captureRejection } from '../common/testing/capture-rejection'
import { profileResponseStubs } from '../test/__test-helpers__/profile-response-stubs'

/** The proposal the person saw. */
const SEEN = '7f000000-0000-4000-a000-000000000001'

/**
 * Unit tests focused on the RBAC guard added to GET /users/:id/team
 * (CRITICAL #2 from PR #28 reviewer findings).
 *
 * The endpoint must reject viewers whose ViewPermissions do not include the
 * 'team' tab — without this guard a JUNIOR could read any other user's team
 * roster via direct API call, bypassing UI hiding.
 */

const makeUser = (overrides: Partial<User>): User =>
  ({
    id: overrides.id ?? '00000000-0000-0000-0000-000000000000',
    email: 'a@b.c',
    displayName: 'X',
    avatar: null,
    role: 'JUNIOR',
    googleId: null,
    telegram: null,
    phone: null,
    techStack: null,
    paymentMethod: null,
    walletUsdtErc20: null,
    walletUsdtLabel: null,
    bankUahRecipient: null,
    bankUahIban: null,
    bankUahRnokpp: null,
    bankUahBankName: null,
    seniorSharePercent: 26,
    monthlySalary: null,
    archivedAt: null,
    adminNote: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  }) as User

const session = (u: User): SessionUser => ({
  id: u.id,
  email: u.email,
  displayName: u.displayName,
  role: u.role,
  avatarUrl: u.avatarUrl ?? null,
  seniorSharePercent: u.seniorSharePercent,
  locale: 'uk',
})

describe('UsersController.getUserTeam — RBAC guard', () => {
  let controller: UsersController
  let usersService: {
    findById: ReturnType<typeof vi.fn>
    getTeamMembersForUser: ReturnType<typeof vi.fn>
  }
  let accessService: { getViewPermissions: ReturnType<typeof vi.fn> }

  beforeEach(() => {
    usersService = {
      findById: vi.fn(),
      getTeamMembersForUser: vi.fn().mockResolvedValue([{ id: 'm1', displayName: 'Mate' }]),
    }
    accessService = { getViewPermissions: vi.fn() }
    controller = new UsersController(
      usersService as never,
      { list: vi.fn() } as never,
      accessService as never,
      // task-user-emails-invite: inviteMailer is the 4th constructor
      // param now (transactionsService — @Optional() — moved to 5th).
      // Not exercised by any test in this describe block.
      {} as never,
      undefined,
    )
  })

  it('JUNIOR viewing another JUNIOR with no shared project → 403', async () => {
    const viewer = makeUser({ id: 'jr-a', role: 'JUNIOR' })
    const target = makeUser({ id: 'jr-b', role: 'JUNIOR' })
    usersService.findById.mockImplementation((id: string) =>
      Promise.resolve(id === viewer.id ? viewer : target),
    )
    accessService.getViewPermissions.mockResolvedValue({ tabs: [], actions: [], fields: {} })

    await expect(controller.getUserTeam(target.id, session(viewer))).rejects.toThrow(
      ForbiddenException,
    )
    expect(usersService.getTeamMembersForUser).not.toHaveBeenCalled()
  })

  it('JUNIOR viewing JUNIOR in shared project → 200 + members list', async () => {
    const viewer = makeUser({ id: 'jr-a', role: 'JUNIOR' })
    const target = makeUser({ id: 'jr-b', role: 'JUNIOR' })
    usersService.findById.mockImplementation((id: string) =>
      Promise.resolve(id === viewer.id ? viewer : target),
    )
    // Note: real isSharedProject is consulted inside getViewPermissions. We
    // shortcut by stubbing the access service result for SENIOR-on-shared
    // path (same shape as for JUNIORs sharing a project under one senior).
    accessService.getViewPermissions.mockResolvedValue({
      tabs: ['overview', 'projects', 'team'],
      actions: [],
      fields: {},
    })

    const result = await controller.getUserTeam(target.id, session(viewer))
    expect(result).toEqual([{ id: 'm1', displayName: 'Mate' }])
    // security-review PR #541 follow-up (HIGH): the viewer is now threaded
    // through so getTeamMembersForUser can mask JUNIOR identity from a
    // SENIOR viewer — assert the SECOND argument too, not just the target id.
    expect(usersService.getTeamMembersForUser).toHaveBeenCalledWith(target.id, viewer)
  })

  it("HR viewing JUNIOR from own senior's team → 200", async () => {
    const viewer = makeUser({ id: 'hr-1', role: 'HR' })
    const target = makeUser({ id: 'jr-1', role: 'JUNIOR' })
    usersService.findById.mockImplementation((id: string) =>
      Promise.resolve(id === viewer.id ? viewer : target),
    )
    accessService.getViewPermissions.mockResolvedValue({
      tabs: ['overview', 'projects', 'team'],
      actions: [],
      fields: {},
    })

    const result = await controller.getUserTeam(target.id, session(viewer))
    expect(result).toEqual([{ id: 'm1', displayName: 'Mate' }])
  })

  it('HR viewing JUNIOR outside their teams → 403', async () => {
    const viewer = makeUser({ id: 'hr-1', role: 'HR' })
    const target = makeUser({ id: 'jr-2', role: 'JUNIOR' })
    usersService.findById.mockImplementation((id: string) =>
      Promise.resolve(id === viewer.id ? viewer : target),
    )
    accessService.getViewPermissions.mockResolvedValue({ tabs: [], actions: [], fields: {} })

    await expect(controller.getUserTeam(target.id, session(viewer))).rejects.toThrow(
      ForbiddenException,
    )
    expect(usersService.getTeamMembersForUser).not.toHaveBeenCalled()
  })

  it('ADMIN viewing any user → 200', async () => {
    const viewer = makeUser({ id: 'admin', role: 'ADMIN' })
    const target = makeUser({ id: 'jr-x', role: 'JUNIOR' })
    usersService.findById.mockImplementation((id: string) =>
      Promise.resolve(id === viewer.id ? viewer : target),
    )
    accessService.getViewPermissions.mockResolvedValue({
      tabs: ['overview', 'finance', 'projects', 'team', 'requisites', 'documents'],
      actions: [],
      fields: {},
    })

    const result = await controller.getUserTeam(target.id, session(viewer))
    expect(result).toEqual([{ id: 'm1', displayName: 'Mate' }])
  })

  it('missing viewer or target user → 403 (no leak)', async () => {
    const viewer = makeUser({ id: 'jr', role: 'JUNIOR' })
    // viewer exists, target does not
    usersService.findById.mockImplementation((id: string) =>
      Promise.resolve(id === viewer.id ? viewer : undefined),
    )
    await expect(controller.getUserTeam('ghost-id', session(viewer))).rejects.toThrow(
      ForbiddenException,
    )
    expect(accessService.getViewPermissions).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// createUser — personalEmail forwarding (§4.4, task-user-emails-dual-login)
//
// Mirrors the SAME HR-narrowing posture already applied to legalFullName /
// wallet*/bankUah* just above this field in the controller: an HR actor's
// provisioning surface is deliberately narrow (seniorSharePercent only),
// so personalEmail — PII the invite flow will email — is forced server-
// side regardless of what the request body contains.
// ---------------------------------------------------------------------------

describe('UsersController.createUser — personalEmail (§4.4)', () => {
  function makeCreateUserController(): {
    controller: UsersController
    usersService: { createUser: ReturnType<typeof vi.fn> }
  } {
    const usersService = { createUser: vi.fn().mockResolvedValue({ id: 'new-user' }) }
    const controller = new UsersController(
      { ...profileResponseStubs(), ...usersService } as never,
      { list: vi.fn() } as never,
      {} as never,
      {} as never,
      undefined,
    )
    return { controller, usersService }
  }

  const seniorBody = {
    email: 'senior@test.com',
    personalEmail: 'personal@test.com',
    displayName: 'Senior Person',
    role: 'SENIOR',
    paymentMethod: 'USDT_ERC20',
    walletUsdtErc20: '0xAbCd1234567890aBcDeF1234567890AbCdEf1234',
    legalFullName: 'Іваненко Іван Іванович',
  }

  it('ADMIN actor: personalEmail passes through to UsersService.createUser', async () => {
    const { controller, usersService } = makeCreateUserController()
    const admin = makeUser({ id: 'admin-1', role: 'ADMIN' })

    await controller.createUser(session(admin), seniorBody)

    expect(usersService.createUser).toHaveBeenCalledWith(
      expect.objectContaining({ personalEmail: 'personal@test.com' }),
    )
  })

  it('HR actor: personalEmail is forced to null regardless of the request body', async () => {
    const { controller, usersService } = makeCreateUserController()
    const hr = makeUser({ id: 'hr-1', role: 'HR' })

    await controller.createUser(session(hr), seniorBody)

    expect(usersService.createUser).toHaveBeenCalledWith(
      expect.objectContaining({ personalEmail: null }),
    )
  })

  it('ADMIN actor: omitted personalEmail forwards null (not undefined)', async () => {
    const { controller, usersService } = makeCreateUserController()
    const admin = makeUser({ id: 'admin-1', role: 'ADMIN' })
    const { personalEmail: _omit, ...bodyWithoutPersonalEmail } = seniorBody

    await controller.createUser(session(admin), bodyWithoutPersonalEmail)

    expect(usersService.createUser).toHaveBeenCalledWith(
      expect.objectContaining({ personalEmail: null }),
    )
  })
})

// ---------------------------------------------------------------------------
// ACCOUNTANT retirement (manager-role plan PR 1a): no write path assigns the role.
// The ZodError the handler throws is a 400 through the global ZodError filter.
// ---------------------------------------------------------------------------

describe('UsersController — role ACCOUNTANT is refused on every write path (plan PR 1a)', () => {
  function makeController() {
    const usersService = {
      createUser: vi.fn().mockResolvedValue({ id: 'new-user' }),
      adminUpdateUser: vi.fn().mockResolvedValue({ id: 'u1' }),
      changeRole: vi.fn().mockResolvedValue({ id: 'u1' }),
    }
    const controller = new UsersController(
      { ...profileResponseStubs(), ...usersService } as never,
      { list: vi.fn() } as never,
      {} as never,
      {} as never,
      undefined,
    )
    return { controller, usersService }
  }
  const admin = makeUser({ id: 'admin-1', role: 'ADMIN' })
  const targetId = '00000000-0000-4000-8000-000000000001'

  it('createUser refuses role ACCOUNTANT and never reaches the service', async () => {
    const { controller, usersService } = makeController()
    await expect(
      controller.createUser(session(admin), {
        email: 'acc@test.com',
        displayName: 'Acc Person',
        role: 'ACCOUNTANT',
        legalFullName: 'Acc Person',
        paymentMethod: 'BANK_UAH_FOP',
        bankUahRecipient: 'Acc Person',
        bankUahIban: 'UA123456789012345678901234567',
        bankUahRnokpp: '1234567890',
      }),
    ).rejects.toMatchObject({
      name: 'ZodError',
      // The only issue is the role: the rest of the payload is valid, so the refusal is ACCOUNTANT.
      issues: [expect.objectContaining({ path: ['role'] })],
    })
    expect(usersService.createUser).not.toHaveBeenCalled()
  })

  it('updateUser refuses role ACCOUNTANT and never reaches the service', async () => {
    const { controller, usersService } = makeController()
    await expect(
      controller.updateUser(session(admin), targetId, { role: 'ACCOUNTANT' }),
    ).rejects.toMatchObject({ name: 'ZodError' })
    expect(usersService.adminUpdateUser).not.toHaveBeenCalled()
  })

  it('changeRole refuses ACCOUNTANT and still forwards another role', async () => {
    const { controller, usersService } = makeController()
    await expect(
      controller.changeRole(session(admin), targetId, { role: 'ACCOUNTANT' }),
    ).rejects.toMatchObject({ name: 'ZodError' })
    expect(usersService.changeRole).not.toHaveBeenCalled()
    await controller.changeRole(session(admin), targetId, { role: 'HR' })
    expect(usersService.changeRole).toHaveBeenCalledWith(targetId, 'HR', 'admin-1', session(admin))
  })
})

// ---------------------------------------------------------------------------
// MANAGER (manager-role plan PR 2, AC 1): ADMIN creates a MANAGER; HR still provisions only SENIOR.
// ---------------------------------------------------------------------------

describe('UsersController.createUser — role MANAGER (plan PR 2)', () => {
  function makeController() {
    const usersService = { createUser: vi.fn().mockResolvedValue({ id: 'new-user' }) }
    const controller = new UsersController(
      { ...profileResponseStubs(), ...usersService } as never,
      { list: vi.fn() } as never,
      {} as never,
      {} as never,
      undefined,
    )
    return { controller, usersService }
  }
  const managerBody = {
    email: 'manager@test.com',
    displayName: 'Manager Person',
    legalFullName: 'Manager Legal Person',
    role: 'MANAGER',
    paymentMethod: 'USDT_ERC20',
    walletUsdtErc20: '0xAbCd1234567890aBcDeF1234567890AbCdEf1234',
    managerSharePercent: 40,
  }

  it('ADMIN actor: a MANAGER is created with role MANAGER', async () => {
    const { controller, usersService } = makeController()
    await controller.createUser(session(makeUser({ id: 'admin-1', role: 'ADMIN' })), managerBody)
    expect(usersService.createUser).toHaveBeenCalledTimes(1)
    expect(usersService.createUser).toHaveBeenCalledWith(
      expect.objectContaining({
        role: 'MANAGER',
        email: 'manager@test.com',
        actorId: 'admin-1',
        managerSharePercent: 40,
      }),
    )
  })

  it('ADMIN actor: a MANAGER without a legal name reaches the service without the key', async () => {
    const { controller, usersService } = makeController()
    const { legalFullName: _omit, ...noLegalName } = managerBody
    await controller.createUser(session(makeUser({ id: 'admin-1', role: 'ADMIN' })), noLegalName)
    const dto = usersService.createUser.mock.calls[0]?.[0] as Record<string, unknown>
    expect(dto).toMatchObject({ role: 'MANAGER', managerSharePercent: 40 })
    expect(dto).not.toHaveProperty('legalFullName')
  })

  it('ADMIN actor: a non-MANAGER body without a share reaches the service without the key', async () => {
    const { controller, usersService } = makeController()
    const { managerSharePercent: _omit, ...junior } = managerBody
    await controller.createUser(session(makeUser({ id: 'admin-1', role: 'ADMIN' })), {
      ...junior,
      role: 'JUNIOR',
      monthlySalary: 900,
    })
    const dto = usersService.createUser.mock.calls[0]?.[0] as Record<string, unknown>
    expect(dto).toMatchObject({ role: 'JUNIOR' })
    expect(dto).not.toHaveProperty('managerSharePercent')
  })

  it('HR actor: a body asking for MANAGER is refused with 403 and never reaches the service', async () => {
    const { controller, usersService } = makeController()
    const refusal = await captureRejection(async () =>
      controller.createUser(session(makeUser({ id: 'hr-1', role: 'HR' })), managerBody),
    )
    expect(refusal).toMatchObject({ status: 403, response: { code: 'HR_SENIOR_ONLY_CREATION' } })
    expect(usersService.createUser).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// createUser — locale forwarding (task-i18n-stage2, Task 3, Step 6)
//
// Not gated by isHrActor (unlike personalEmail/wallet*/legalFullName above):
// locale carries no finance/PII surface, so HR-provisioned seniors also get
// to pick it — see the controller's own comment on this line.
// ---------------------------------------------------------------------------

describe('UsersController.createUser — locale (task-i18n-stage2)', () => {
  function makeCreateUserController(): {
    controller: UsersController
    usersService: { createUser: ReturnType<typeof vi.fn> }
  } {
    const usersService = { createUser: vi.fn().mockResolvedValue({ id: 'new-user' }) }
    const controller = new UsersController(
      { ...profileResponseStubs(), ...usersService } as never,
      { list: vi.fn() } as never,
      {} as never,
      {} as never,
      undefined,
    )
    return { controller, usersService }
  }

  const seniorBody = {
    email: 'senior@test.com',
    displayName: 'Senior Person',
    role: 'SENIOR',
    paymentMethod: 'USDT_ERC20',
    walletUsdtErc20: '0xAbCd1234567890aBcDeF1234567890AbCdEf1234',
    legalFullName: 'Іваненко Іван Іванович',
  }

  it('an explicit locale passes through to UsersService.createUser', async () => {
    const { controller, usersService } = makeCreateUserController()
    const admin = makeUser({ id: 'admin-1', role: 'ADMIN' })

    await controller.createUser(session(admin), { ...seniorBody, locale: 'en' })

    expect(usersService.createUser).toHaveBeenCalledWith(expect.objectContaining({ locale: 'en' }))
  })

  it('an omitted locale is NOT present in the call (service applies its own uk default)', async () => {
    const { controller, usersService } = makeCreateUserController()
    const admin = makeUser({ id: 'admin-1', role: 'ADMIN' })

    await controller.createUser(session(admin), seniorBody)

    const call = usersService.createUser.mock.calls[0]?.[0] as Record<string, unknown>
    expect(call).not.toHaveProperty('locale')
  })

  it('HR actor: an explicit locale STILL passes through (not narrowed like personalEmail/legalFullName)', async () => {
    const { controller, usersService } = makeCreateUserController()
    const hr = makeUser({ id: 'hr-1', role: 'HR' })

    await controller.createUser(session(hr), { ...seniorBody, locale: 'en' })

    expect(usersService.createUser).toHaveBeenCalledWith(expect.objectContaining({ locale: 'en' }))
  })
})

// ---------------------------------------------------------------------------
// task-user-emails-invite (spec §5): POST /users/:id/personal-email/resend-invite
// ---------------------------------------------------------------------------

describe('UsersController.resendPersonalEmailInvite', () => {
  const admin = session(makeUser({ id: 'admin-id-1', role: 'ADMIN' }))

  function makeResendController(): {
    controller: UsersController
    usersService: { resendPersonalEmailInvite: ReturnType<typeof vi.fn> }
    inviteMailer: { sendInvite: ReturnType<typeof vi.fn> }
  } {
    const usersService = {
      resendPersonalEmailInvite: vi.fn().mockResolvedValue({
        rawToken: 'raw-token-value',
        email: 'ivan.personal@gmail.com',
        displayName: 'Ivan Petrov',
        locale: 'uk',
      }),
    }
    // copy-review PR #623 (COPY-M-1): the mailer now reports whether
    // delivery actually succeeded — the mock reflects that shape.
    const inviteMailer = { sendInvite: vi.fn().mockResolvedValue(true) }
    const controller = new UsersController(
      usersService as never,
      { list: vi.fn() } as never,
      {} as never,
      inviteMailer as never,
      undefined,
    )
    return { controller, usersService, inviteMailer }
  }

  it('regenerates the token via UsersService (attributed to the caller) then hands it straight to the mailer', async () => {
    const { controller, usersService, inviteMailer } = makeResendController()

    const result = await controller.resendPersonalEmailInvite(admin, 'user-id-1')

    // SR-M-12 (security-review PR #623 round 4): the actor is threaded
    // through so UsersService can write its own audit record.
    expect(usersService.resendPersonalEmailInvite).toHaveBeenCalledWith('user-id-1', admin)
    expect(inviteMailer.sendInvite).toHaveBeenCalledWith({
      to: 'ivan.personal@gmail.com',
      displayName: 'Ivan Petrov',
      rawToken: 'raw-token-value',
      locale: 'uk',
    })
    expect(result).toEqual({ ok: true, delivered: true })
  })

  // i18n emails PR2: the mail is written in the INVITEE's language, which the service reads from
  // the invitee's own row. The handler takes no request/locale parameter — an admin working in
  // English cannot turn a Ukrainian invitee's invite into an English one (the real HTTP case with
  // `Accept-Language: en` + `pref_locale=en` is in the integration spec).
  it('passes the locale from the service result straight to sendInvite (en and uk)', async () => {
    const { controller, usersService, inviteMailer } = makeResendController()
    usersService.resendPersonalEmailInvite.mockResolvedValue({
      rawToken: 'raw-token-value',
      email: 'john.personal@gmail.com',
      displayName: 'John Smith',
      locale: 'en',
    })
    await controller.resendPersonalEmailInvite(admin, 'user-id-1')
    expect(inviteMailer.sendInvite).toHaveBeenLastCalledWith(
      expect.objectContaining({ locale: 'en' }),
    )
  })

  it('an English-speaking admin inviting a uk user: sendInvite gets uk (the sender locale never leaks)', async () => {
    const { controller, inviteMailer } = makeResendController()
    const englishAdmin = { ...admin, locale: 'en' } as SessionUser
    await controller.resendPersonalEmailInvite(englishAdmin, 'user-id-1')
    expect(inviteMailer.sendInvite).toHaveBeenLastCalledWith(
      expect.objectContaining({ locale: 'uk' }),
    )
  })

  it('the handler declares exactly (currentUser, id) — no request / locale parameter to leak the sender locale', () => {
    expect(UsersController.prototype.resendPersonalEmailInvite.length).toBe(2)
    expect(UsersController.prototype.changePersonalEmail.length).toBe(3)
  })

  it('reports delivered:false when the mailer could not actually send it', async () => {
    const { controller, inviteMailer } = makeResendController()
    inviteMailer.sendInvite.mockResolvedValue(false)

    const result = await controller.resendPersonalEmailInvite(admin, 'user-id-1')

    expect(result).toEqual({ ok: true, delivered: false })
  })

  it('propagates UsersService.resendPersonalEmailInvite rejections without calling the mailer', async () => {
    const { controller, usersService, inviteMailer } = makeResendController()
    usersService.resendPersonalEmailInvite.mockRejectedValue(new ForbiddenException('nope'))

    await expect(controller.resendPersonalEmailInvite(admin, 'user-id-1')).rejects.toThrow(
      ForbiddenException,
    )
    expect(inviteMailer.sendInvite).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// task-user-emails-invite (security-review PR #623 round 4, owner decision):
// PATCH /users/:id/personal-email
// ---------------------------------------------------------------------------

describe('UsersController.changePersonalEmail', () => {
  const admin = session(makeUser({ id: 'admin-id-1', role: 'ADMIN' }))

  function makeChangeController(): {
    controller: UsersController
    usersService: { changePersonalEmail: ReturnType<typeof vi.fn> }
    inviteMailer: { sendInvite: ReturnType<typeof vi.fn> }
  } {
    const usersService = {
      changePersonalEmail: vi.fn().mockResolvedValue({
        rawToken: 'raw-token-value',
        email: 'new.personal@gmail.com',
        displayName: 'Ivan Petrov',
        locale: 'uk',
      }),
    }
    const inviteMailer = { sendInvite: vi.fn().mockResolvedValue(true) }
    const controller = new UsersController(
      usersService as never,
      { list: vi.fn() } as never,
      {} as never,
      inviteMailer as never,
      undefined,
    )
    return { controller, usersService, inviteMailer }
  }

  it('parses the body, calls the service with the actor id, and mails the new invite', async () => {
    const { controller, usersService, inviteMailer } = makeChangeController()

    const result = await controller.changePersonalEmail(admin, 'user-id-1', {
      personalEmail: 'new.personal@gmail.com',
    })

    expect(usersService.changePersonalEmail).toHaveBeenCalledWith(
      'user-id-1',
      'new.personal@gmail.com',
      admin,
    )
    expect(inviteMailer.sendInvite).toHaveBeenCalledWith({
      to: 'new.personal@gmail.com',
      displayName: 'Ivan Petrov',
      rawToken: 'raw-token-value',
      locale: 'uk',
    })
    expect(result).toEqual({ ok: true, delivered: true })
  })

  it("passes the invitee locale from the service result (en), not the admin's", async () => {
    const { controller, usersService, inviteMailer } = makeChangeController()
    usersService.changePersonalEmail.mockResolvedValue({
      rawToken: 'raw-token-value',
      email: 'john.personal@gmail.com',
      displayName: 'John Smith',
      locale: 'en',
    })
    await controller.changePersonalEmail(admin, 'user-id-1', {
      personalEmail: 'john.personal@gmail.com',
    })
    expect(inviteMailer.sendInvite).toHaveBeenLastCalledWith(
      expect.objectContaining({ locale: 'en' }),
    )
  })

  it("an English-speaking admin changing a uk user's address: sendInvite gets uk", async () => {
    const { controller, inviteMailer } = makeChangeController()
    const englishAdmin = { ...admin, locale: 'en' } as SessionUser
    await controller.changePersonalEmail(englishAdmin, 'user-id-1', {
      personalEmail: 'new.personal@gmail.com',
    })
    expect(inviteMailer.sendInvite).toHaveBeenLastCalledWith(
      expect.objectContaining({ locale: 'uk' }),
    )
  })

  it('removal (personalEmail: null) — no mailer call, delivered:null', async () => {
    const { controller, usersService, inviteMailer } = makeChangeController()
    usersService.changePersonalEmail.mockResolvedValue(null)

    const result = await controller.changePersonalEmail(admin, 'user-id-1', {
      personalEmail: null,
    })

    expect(usersService.changePersonalEmail).toHaveBeenCalledWith('user-id-1', null, admin)
    expect(inviteMailer.sendInvite).not.toHaveBeenCalled()
    expect(result).toEqual({ ok: true, delivered: null })
  })

  it('rejects a malformed body before touching the service', async () => {
    const { controller, usersService, inviteMailer } = makeChangeController()

    await expect(
      controller.changePersonalEmail(admin, 'user-id-1', { personalEmail: 'not-an-email' }),
    ).rejects.toThrow()
    expect(usersService.changePersonalEmail).not.toHaveBeenCalled()
    expect(inviteMailer.sendInvite).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// task-648-fix-round-1 (mutation-gate NoCoverage gap-fill). The three
// senior-share routes are thin `return this.usersService.<method>(...)`
// wrappers — a mutant replacing the WHOLE body with `{}` returns `undefined`
// instead of the service's result, a real regression (the HTTP caller would
// get an empty response body). `senior-share-guard-stack.controller.
// integration.spec.ts` (SR-M-4) proves the surrounding guard stack against a
// REAL app, but it is an `*.integration.spec.ts` file the mutation gate
// cannot execute (mutation-gate-integration-specs.md) — these three tests
// give the gate something to run for the exact three lines it flagged.
// ---------------------------------------------------------------------------

describe('UsersController — senior-share approve/reject/cancel delegate to the service', () => {
  const senior = session(makeUser({ id: 'senior-1', role: 'SENIOR' }))
  const admin = session(makeUser({ id: 'admin-id-1', role: 'ADMIN' }))

  function makeController(usersService: Record<string, ReturnType<typeof vi.fn>>): UsersController {
    return new UsersController(
      usersService as never,
      { list: vi.fn() } as never,
      {} as never,
      undefined as never,
      undefined,
    )
  }

  it('approveSeniorShareChange: calls the service with (id, currentUser), returns its view with the user cut to the schema (audit §K)', async () => {
    const resolved = { user: { seniorSharePercent: 55, notDeclared: true }, permissions: {} }
    const usersService = { approveSeniorShareChange: vi.fn().mockResolvedValue(resolved) }
    const controller = makeController(usersService)

    const result = await controller.approveSeniorShareChange(
      'senior-1',
      { approvalId: SEEN },
      senior,
    )

    expect(usersService.approveSeniorShareChange).toHaveBeenCalledWith('senior-1', senior, SEEN)
    expect(result).toEqual({ user: { seniorSharePercent: 55 }, permissions: {} })
  })

  it('rejectSeniorShareChange: parses the body, calls the service with (id, reason, currentUser), returns its view with the user cut to the schema (audit §K)', async () => {
    const resolved = { user: { seniorSharePercent: 26, notDeclared: true }, permissions: {} }
    const usersService = { rejectSeniorShareChange: vi.fn().mockResolvedValue(resolved) }
    const controller = makeController(usersService)

    const result = await controller.rejectSeniorShareChange(
      'senior-1',
      { reason: 'не согласовано', approvalId: SEEN },
      senior,
    )

    expect(usersService.rejectSeniorShareChange).toHaveBeenCalledWith(
      'senior-1',
      'не согласовано',
      senior,
      SEEN,
    )
    expect(result).toEqual({ user: { seniorSharePercent: 26 }, permissions: {} })
  })

  it('rejectSeniorShareChange: an empty reason never reaches the service (schema-level 400)', () => {
    const usersService = { rejectSeniorShareChange: vi.fn() }
    const controller = makeController(usersService)

    // `.parse()` throws SYNCHRONOUSLY inside this non-`async` method, before
    // any promise exists to reject — `.rejects` would not observe it.
    expect(() => controller.rejectSeniorShareChange('senior-1', { reason: '' }, senior)).toThrow()
    expect(usersService.rejectSeniorShareChange).not.toHaveBeenCalled()
  })

  it('cancelSeniorShareChange: calls the service with (id, currentUser), returns its view with the user cut to the schema (audit §K)', async () => {
    const resolved = { user: { pendingSeniorShare: null, notDeclared: true }, permissions: {} }
    const usersService = { cancelSeniorShareChange: vi.fn().mockResolvedValue(resolved) }
    const controller = makeController(usersService)

    const result = await controller.cancelSeniorShareChange('senior-1', { approvalId: SEEN }, admin)

    expect(usersService.cancelSeniorShareChange).toHaveBeenCalledWith('senior-1', admin, SEEN)
    expect(result).toEqual({ user: { pendingSeniorShare: null }, permissions: {} })
  })

  // task-648-fix-round-2 (SR-M-7 / CR-M-2): withdrawing a proposal moves
  // `users.pendingSeniorSharePercent` and left NO trace of who did it, while
  // its approve/reject siblings both carried `@AuditLog('salary_change')`.
  // Asserted through the SAME reflector key the interceptor reads, so the
  // test fails if the decorator is removed OR renamed — not merely if the
  // source text changes.
  it.each([['approveSeniorShareChange'], ['rejectSeniorShareChange'], ['cancelSeniorShareChange']])(
    '%s is decorated with @AuditLog(salary_change) — the actor is recorded',
    (method) => {
      const action = Reflect.getMetadata(
        AUDIT_LOG_KEY,
        UsersController.prototype[method as keyof UsersController] as object,
      )
      expect(action).toBe('salary_change')
    },
  )

  // These writes record themselves in their own transaction: the interceptor must not record them too.
  it.each([
    ['updateMe'],
    ['updateMeRequisites'],
    ['updateUser'],
    ['changeRole'],
    ['changeRequisites'],
    ['setNote'],
  ])('%s carries no @AuditLog', (method) => {
    const handler = UsersController.prototype[method as keyof UsersController] as object

    expect(Reflect.getMetadata(AUDIT_LOG_KEY, handler)).toBeUndefined()
  })
})

// #1615 g3 review round 1: a unit double for the MANAGER preview gate, which the mutation gate cannot
// see through users.manager-scope.rbac.integration.spec (`mutation-gate-integration-specs.md`).
describe('UsersController.archiveImpact — the MANAGER archive-cascade gate', () => {
  const manager = session(makeUser({ id: 'm-1', role: 'MANAGER' }))
  const admin = session(makeUser({ id: 'admin-id-1', role: 'ADMIN' }))
  const impact = { pendingTransactions: [] }

  function makeController(assertArchiveCascadeInScope: ReturnType<typeof vi.fn>) {
    const usersService = { getArchiveImpact: vi.fn().mockResolvedValue(impact) }
    const controller = new UsersController(
      usersService as never,
      { list: vi.fn() } as never,
      { assertArchiveCascadeInScope } as never,
      undefined as never,
      undefined,
    )
    return { controller, usersService }
  }

  it('a MANAGER is checked against the archive cascade before the preview is read', async () => {
    const gate = vi.fn().mockResolvedValue(undefined)
    const { controller, usersService } = makeController(gate)
    await expect(controller.archiveImpact(manager, 'u-9')).resolves.toBe(impact)
    expect(gate).toHaveBeenCalledWith('m-1', 'u-9')
    expect(usersService.getArchiveImpact).toHaveBeenCalledWith('u-9', manager)
  })

  it('a MANAGER refused by the gate reads no preview', async () => {
    const gate = vi.fn().mockRejectedValue(new ForbiddenException('out of scope'))
    const { controller, usersService } = makeController(gate)
    await expect(controller.archiveImpact(manager, 'u-9')).rejects.toBeInstanceOf(
      ForbiddenException,
    )
    expect(usersService.getArchiveImpact).not.toHaveBeenCalled()
  })

  it('an ADMIN skips the gate', async () => {
    const gate = vi.fn()
    const { controller, usersService } = makeController(gate)
    await expect(controller.archiveImpact(admin, 'u-9')).resolves.toBe(impact)
    expect(gate).not.toHaveBeenCalled()
    expect(usersService.getArchiveImpact).toHaveBeenCalledWith('u-9', admin)
  })
})
