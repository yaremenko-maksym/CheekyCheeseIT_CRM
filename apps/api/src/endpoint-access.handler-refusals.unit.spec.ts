/**
 * Handler-body refusals named as `provenBy` in `endpoint-access.decisions.unit.spec.ts`.
 *
 * These handlers carry no `@Roles`; the handler body itself refuses some signed-in
 * callers. Each case pins that refusal and that no service is called.
 */
import './test/__test-helpers__/stub-heavy-packages'
import { ForbiddenException } from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'
import type { JwtService } from '@nestjs/jwt'
import type { FastifyReply } from 'fastify'
import { describe, expect, it, vi } from 'vitest'
import type { JwtPayload, SessionUser } from '@crm/shared'

import { AuthController } from './auth/auth.controller'
import type { AuthService } from './auth/auth.service'
import type { Env } from './config/env'
import { ContractTemplatesController } from './contracts/contract-templates.controller'
import type { ContractTemplatesService } from './contracts/contract-templates.service'
import type { ContractPdfService } from './contracts/contract-pdf.service'
import type { DatabaseService } from './database/database.service'
import { UsersController } from './users/users.controller'
import type { UsersService } from './users/users.service'
import type { AuditLogService } from './users/audit-log.service'
import type { UsersAccessService } from './users/users-access.service'
import type { PersonalEmailInviteMailerService } from './users/personal-email-invite-mailer.service'

const persona = (role: SessionUser['role']): SessionUser => ({
  id: '5f1c0000-0000-4000-aa00-0000000000d1',
  email: `refusal-${role.toLowerCase()}@test.spec`,
  displayName: `Refusal ${role}`,
  avatarUrl: null,
  role,
  seniorSharePercent: 0,
  legalFullName: null,
  locale: 'en',
})
const code = (c: string, statusCode: number) => ({
  response: expect.objectContaining({ code: c, statusCode }),
})

describe('AuthController.stopImpersonating: only back to an origin that is still an ADMIN', () => {
  const ORIGIN_ID = '5f1c0000-0000-4000-aa00-0000000000d2'
  const impersonating: JwtPayload = {
    id: '5f1c0000-0000-4000-aa00-0000000000d1',
    email: 'refusal-target@test.spec',
    role: 'JUNIOR',
    impersonatorId: ORIGIN_ID,
  }

  function authController(origin: unknown) {
    const sign = vi.fn()
    const controller = new AuthController(
      {} as AuthService,
      { findById: vi.fn(() => Promise.resolve(origin)) } as unknown as UsersService,
      { sign } as unknown as JwtService,
      { get: () => undefined } as unknown as ConfigService<Env>,
    )
    return { controller, sign }
  }

  it('a session without impersonatorId → 400 IMPERSONATION_NOT_ACTIVE, no token minted', async () => {
    const { controller, sign } = authController({ id: ORIGIN_ID, role: 'ADMIN' })
    const { impersonatorId: _, ...plain } = impersonating
    await expect(controller.stopImpersonating(plain, {} as FastifyReply)).rejects.toMatchObject(
      code('IMPERSONATION_NOT_ACTIVE', 400),
    )
    expect(sign).not.toHaveBeenCalled()
  })

  it.each([
    ['demoted', { id: ORIGIN_ID, role: 'SENIOR' }],
    ['archived', { id: ORIGIN_ID, role: 'ADMIN', archivedAt: new Date('2026-12-01T00:00:00Z') }],
    ['missing', undefined],
  ])('a %s origin → 401 IMPERSONATION_ORIGIN_UNAVAILABLE, no token minted', async (_, origin) => {
    const { controller, sign } = authController(origin)
    await expect(
      controller.stopImpersonating(impersonating, {} as FastifyReply),
    ).rejects.toMatchObject(code('IMPERSONATION_ORIGIN_UNAVAILABLE', 401))
    expect(sign).not.toHaveBeenCalled()
  })
})

function usersController() {
  const rejoinTeam = vi.fn(() => Promise.resolve({ teamId: 't' }))
  const updateRequisites = vi.fn(() => Promise.resolve({}))
  const controller = new UsersController(
    { rejoinTeam, updateRequisites } as unknown as UsersService,
    {} as AuditLogService,
    {} as UsersAccessService,
    {} as PersonalEmailInviteMailerService,
  )
  return { controller, rejoinTeam, updateRequisites }
}

describe('UsersController.rejoinTeam: SENIOR only', () => {
  it.each(['ADMIN', 'HR', 'JUNIOR', 'DROP', 'MANAGER'] as const)(
    '%s → 403 REJOIN_TEAM_SENIOR_ONLY, no service call',
    async (role) => {
      const { controller, rejoinTeam } = usersController()
      await expect(controller.rejoinTeam(persona(role), { teamMode: 'OWN' })).rejects.toMatchObject(
        code('REJOIN_TEAM_SENIOR_ONLY', 403),
      )
      expect(rejoinTeam).not.toHaveBeenCalled()
    },
  )
})

describe('UsersController.updateMeRequisites: SENIOR and ADMIN keep USDT', () => {
  // Synthetic, schema-valid bank requisites: the refusal is reached only after the parse.
  const bank = {
    paymentMethod: 'BANK_UAH_FOP',
    bankUahRecipient: 'Test Recipient',
    bankUahIban: `UA${'0'.repeat(27)}`,
    bankUahRnokpp: '0000000000',
  }

  it.each(['SENIOR', 'ADMIN'] as const)(
    '%s with a non-USDT method → 403 SENIOR_ADMIN_USDT_ONLY, no write',
    async (role) => {
      const { controller, updateRequisites } = usersController()
      await expect(controller.updateMeRequisites(persona(role), bank)).rejects.toMatchObject(
        code('SENIOR_ADMIN_USDT_ONLY', 403),
      )
      expect(updateRequisites).not.toHaveBeenCalled()
    },
  )
})

describe('ContractTemplatesController.current: own role only, unless ADMIN', () => {
  function templatesController() {
    const getCurrentForRole = vi.fn(() => Promise.resolve({}))
    const controller = new ContractTemplatesController(
      { getCurrentForRole } as unknown as ContractTemplatesService,
      {} as DatabaseService,
      {} as ContractPdfService,
    )
    return { controller, getCurrentForRole }
  }

  it('a SENIOR asking for the JUNIOR template → 403, no read', async () => {
    const { controller, getCurrentForRole } = templatesController()
    await expect(controller.current('JUNIOR', persona('SENIOR'))).rejects.toBeInstanceOf(
      ForbiddenException,
    )
    expect(getCurrentForRole).not.toHaveBeenCalled()
  })

  it('an unknown role → 400 CONTRACT_TEMPLATE_INVALID_ROLE, no read', async () => {
    const { controller, getCurrentForRole } = templatesController()
    await expect(controller.current('NOPE', persona('ADMIN'))).rejects.toMatchObject(
      code('CONTRACT_TEMPLATE_INVALID_ROLE', 400),
    )
    expect(getCurrentForRole).not.toHaveBeenCalled()
  })

  it('a SENIOR asking for his own template is served', async () => {
    const { controller, getCurrentForRole } = templatesController()
    await controller.current('SENIOR', persona('SENIOR'))
    expect(getCurrentForRole).toHaveBeenCalledWith('SENIOR')
  })
})
