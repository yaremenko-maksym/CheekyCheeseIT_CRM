import '../test/__test-helpers__/stub-heavy-packages'
import { ForbiddenException } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'

/**
 * Manager-role plan PR 3b, part 3: the two gates on employee contracts. The controller asks
 * `manager-contract-access` before it parses a body or calls the service; every service write asks
 * again before it reads anything (design §5 "Two gates"). The access helpers are doubled here; their
 * own rules are pinned in `manager-contract-access.spec.ts`.
 */
const access = vi.hoisted(() => ({
  assertNotManagerOnSignedSnapshot: vi.fn(),
  contractUserFor: vi.fn(),
  assertMayReadUserContract: vi.fn(),
  assertMayWriteUserContract: vi.fn(),
  managerWritesUser: vi.fn(),
  managerReadsUser: vi.fn(),
}))
vi.mock('./manager-contract-access', () => access)

import { EmployeeContractsController } from './employee-contracts.controller'
import { EmployeeContractsService } from './employee-contracts.service'
import { SignedContractsService } from './signed-contracts.service'

const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const user = (id: string, role: SessionUser['role']): SessionUser => ({
  id,
  role,
  displayName: role,
  email: `${role}@test.com`,
  avatarUrl: null,
  seniorSharePercent: 26,
  locale: 'uk',
})
const manager = user('mgr-1', 'MANAGER')
const admin = user('admin-1', 'ADMIN')
const refused = new ForbiddenException('refused')

const DB = { db: 'the-db' }

/** A service row carries the frozen company details; the response must not (ADMIN-only data). */
const serviceRow = (id: string) => ({ id, companyDetailsSnapshot: { companyVat: 'TEST-VAT-000' } })
/** No stored company details: the old values are used. */
const noCompanyRow = () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) })

function makeController() {
  const service = {
    getOrCreateForUser: vi.fn().mockResolvedValue(serviceRow('created')),
    getActiveForUser: vi.fn().mockResolvedValue(serviceRow('active')),
    updateBody: vi.fn().mockResolvedValue(serviceRow('updated')),
    markReady: vi.fn().mockResolvedValue(serviceRow('ready')),
    revert: vi.fn().mockResolvedValue(serviceRow('reverted')),
    resetToTemplate: vi.fn().mockResolvedValue(serviceRow('reset')),
    updateCustomValues: vi.fn().mockResolvedValue(serviceRow('values')),
    getContractVariables: vi.fn().mockResolvedValue('variables'),
  }
  const controller = new EmployeeContractsController(
    service as never,
    {} as never,
    DB as never,
    {} as never,
  )
  return { controller, service }
}

beforeEach(() => {
  for (const fn of Object.values(access)) fn.mockReset()
})

describe('EmployeeContractsController.get', () => {
  it('a refused read never reaches the service', async () => {
    access.assertMayReadUserContract.mockRejectedValue(refused)
    const { controller, service } = makeController()
    await expect(controller.get(USER_ID, manager)).rejects.toBe(refused)
    expect(access.assertMayReadUserContract).toHaveBeenCalledWith(DB, manager, USER_ID)
    expect(service.getOrCreateForUser).not.toHaveBeenCalled()
    expect(service.getActiveForUser).not.toHaveBeenCalled()
  })

  it('a MANAGER with an exclusively-his user lazy-creates', async () => {
    access.managerWritesUser.mockResolvedValue(true)
    const { controller, service } = makeController()
    await expect(controller.get(USER_ID, manager)).resolves.toEqual({ id: 'created' })
    expect(access.managerWritesUser).toHaveBeenCalledWith(DB, manager, USER_ID)
    expect(service.getOrCreateForUser).toHaveBeenCalledWith(USER_ID, manager)
  })

  it('a MANAGER with a readable, not exclusive user reads without creating', async () => {
    access.managerWritesUser.mockResolvedValue(false)
    const { controller, service } = makeController()
    await expect(controller.get(USER_ID, manager)).resolves.toEqual({ id: 'active' })
    expect(service.getActiveForUser).toHaveBeenCalledWith(USER_ID)
    expect(service.getOrCreateForUser).not.toHaveBeenCalled()
  })

  it('an ADMIN lazy-creates', async () => {
    access.managerWritesUser.mockResolvedValue(false)
    const { controller, service } = makeController()
    await expect(controller.get(USER_ID, admin)).resolves.toEqual({ id: 'created' })
    expect(service.getOrCreateForUser).toHaveBeenCalledWith(USER_ID, admin)
  })
})

describe('EmployeeContractsController writes — the gate runs before the body parse', () => {
  const cases: [string, (c: EmployeeContractsController) => Promise<unknown>, string][] = [
    ['update', (c) => c.update(USER_ID, {}, manager), 'updateBody'],
    ['markReady', (c) => c.markReady(USER_ID, manager, 'en'), 'markReady'],
    ['revert', (c) => c.revert(USER_ID, {}, manager), 'revert'],
    ['reset', (c) => c.reset(USER_ID, manager), 'resetToTemplate'],
    ['updateCustomValues', (c) => c.updateCustomValues(USER_ID, {}, manager), 'updateCustomValues'],
  ]

  it.each(cases)(
    '%s: a refused write is a 403, not a 400, and calls nothing',
    async (_n, call, m) => {
      access.assertMayWriteUserContract.mockRejectedValue(refused)
      const { controller, service } = makeController()
      await expect(call(controller)).rejects.toBe(refused)
      expect(access.assertMayWriteUserContract).toHaveBeenCalledWith(DB, manager, USER_ID)
      expect(service[m as keyof typeof service]).not.toHaveBeenCalled()
    },
  )

  it('markReady and reset reach the service once the gate passes', async () => {
    access.assertMayWriteUserContract.mockResolvedValue(undefined)
    const { controller, service } = makeController()
    await expect(controller.markReady(USER_ID, manager, 'en')).resolves.toEqual({ id: 'ready' })
    await expect(controller.reset(USER_ID, manager)).resolves.toEqual({ id: 'reset' })
    // the refusal names company details in the viewer's language
    expect(service.markReady).toHaveBeenCalledWith(USER_ID, manager, 'en')
    expect(service.resetToTemplate).toHaveBeenCalledWith(USER_ID, manager)
  })

  it('no write returns the frozen company details', async () => {
    access.assertMayWriteUserContract.mockResolvedValue(undefined)
    const { controller } = makeController()
    await expect(controller.update(USER_ID, { bodyMarkdown: '# Body' }, manager)).resolves.toEqual({
      id: 'updated',
    })
    await expect(
      controller.revert(USER_ID, { expectedStatus: 'SIGNED' }, manager),
    ).resolves.toEqual({ id: 'reverted' })
    await expect(
      controller.updateCustomValues(USER_ID, { customValues: { ref: 'R-1' } }, manager),
    ).resolves.toEqual({ id: 'values' })
  })
})

describe('EmployeeContractsController.getVariables', () => {
  it('a refused read never reaches the service', async () => {
    access.assertMayReadUserContract.mockRejectedValue(refused)
    const { controller, service } = makeController()
    await expect(controller.getVariables(USER_ID, 'en', manager)).rejects.toBe(refused)
    expect(access.assertMayReadUserContract).toHaveBeenCalledWith(DB, manager, USER_ID)
    expect(service.getContractVariables).not.toHaveBeenCalled()
  })

  it('an allowed read resolves the variables in the reader locale', async () => {
    access.assertMayReadUserContract.mockResolvedValue(undefined)
    const { controller, service } = makeController()
    await expect(controller.getVariables(USER_ID, 'en', manager)).resolves.toBe('variables')
    expect(service.getContractVariables).toHaveBeenCalledWith(USER_ID, manager, 'en')
  })
})

describe('EmployeeContractsController.getPdf', () => {
  it('a refused read never loads the contract', async () => {
    access.assertMayReadUserContract.mockRejectedValue(refused)
    const { controller, service } = makeController()
    await expect(controller.getPdf(USER_ID, manager, {} as never)).rejects.toBe(refused)
    expect(access.assertMayReadUserContract).toHaveBeenCalledWith(DB, manager, USER_ID)
    expect(service.getActiveForUser).not.toHaveBeenCalled()
  })

  it('a SIGNED contract asks the snapshot gate before it loads the snapshot', async () => {
    access.assertNotManagerOnSignedSnapshot.mockImplementation(() => {
      throw refused
    })
    const signedFind = vi.fn()
    const db = {
      db: {
        query: {
          users: { findFirst: vi.fn().mockResolvedValue({ id: USER_ID }) },
          signedContracts: { findFirst: signedFind },
        },
      },
    }
    const service = {
      getActiveForUser: vi
        .fn()
        .mockResolvedValue({ status: 'SIGNED', signedContractId: 'sc-1', bodyMarkdown: 'b' }),
    }
    const controller = new EmployeeContractsController(
      service as never,
      {} as never,
      db as never,
      {} as never,
    )
    await expect(controller.getPdf(USER_ID, manager, {} as never)).rejects.toBe(refused)
    expect(access.assertNotManagerOnSignedSnapshot).toHaveBeenCalledWith(manager, USER_ID)
    expect(signedFind).not.toHaveBeenCalled()
  })

  it('an unsigned preview renders the user through contractUserFor', async () => {
    const masked = { id: USER_ID, displayName: 'Masked' }
    access.contractUserFor.mockReturnValue(masked)
    const userRow = { id: USER_ID, displayName: 'Real' }
    const db = {
      db: {
        query: {
          users: { findFirst: vi.fn().mockResolvedValue(userRow) },
        },
        select: noCompanyRow,
      },
    }
    const service = {
      getActiveForUser: vi
        .fn()
        .mockResolvedValue({ status: 'DRAFT', signedContractId: null, bodyMarkdown: 'b' }),
    }
    const pdf = { generateContractPdf: vi.fn().mockRejectedValue(new Error('stop after render')) }
    const controller = new EmployeeContractsController(
      service as never,
      pdf as never,
      db as never,
      {} as never,
    )
    await expect(controller.getPdf(USER_ID, manager, {} as never)).rejects.toThrow(
      'stop after render',
    )
    expect(access.contractUserFor).toHaveBeenCalledWith(userRow, manager)
    expect(access.assertNotManagerOnSignedSnapshot).not.toHaveBeenCalled()
  })
})

/**
 * SR-M-1 / SR-L-1: what really reaches the PDF renderer. The real `contractUserFor` and the real
 * template render run here; only the PDF generator is a double, so the test reads the exact
 * `bodyMarkdown` the PDF would carry. `walletUsdtLabel` has no placeholder, so it never renders.
 */
describe('EmployeeContractsController.getPdf — the rendered body a MANAGER gets', () => {
  const SECRET = {
    walletUsdtErc20: `0x${'5e'.repeat(20)}`,
    walletUsdtLabel: 'SECRET-LABEL-7731',
    bankUahRecipient: 'SECRET-RECIPIENT-7732',
    bankUahIban: 'UA213223130000026007233566001',
    bankUahRnokpp: '3141592653',
    bankUahBankName: 'SECRET-BANK-7733',
    paymentMethod: 'BANK_UAH_FOP' as const,
    monthlySalary: '4321.50',
  }
  const METHOD_LABEL = 'ФОП (UAH)'
  const BODY = [
    'Wallet: {{walletUsdt}}',
    'FOP: {{bankUahFop}}',
    'Method: {{preferredMethod}}',
    'Requisites: {{requisites}}',
    'Salary: {{salary}}',
    'RNOKPP: {{rnokpp}}',
  ].join('\n')
  const userRow = {
    id: USER_ID,
    displayName: 'Real Person',
    legalFullName: 'Real Legal Name',
    email: 'person@test.com',
    role: 'JUNIOR',
    phone: null,
    registrationAddress: null,
    seniorSharePercent: 26,
    dropSharePercent: null,
    salaryCurrency: 'USD',
    ...SECRET,
  }

  async function renderedBodyFor(viewer: SessionUser): Promise<string> {
    const actual = await vi.importActual<typeof import('./manager-contract-access')>(
      './manager-contract-access',
    )
    access.contractUserFor.mockImplementation(actual.contractUserFor)
    const db = {
      db: {
        query: {
          users: { findFirst: vi.fn().mockResolvedValue(userRow) },
        },
        select: noCompanyRow,
      },
    }
    const service = {
      getActiveForUser: vi
        .fn()
        .mockResolvedValue({ status: 'DRAFT', signedContractId: null, bodyMarkdown: BODY }),
    }
    const pdf = { generateContractPdf: vi.fn().mockRejectedValue(new Error('captured')) }
    const controller = new EmployeeContractsController(
      service as never,
      pdf as never,
      db as never,
      {} as never,
    )
    await expect(controller.getPdf(USER_ID, viewer, {} as never)).rejects.toThrow('captured')
    expect(pdf.generateContractPdf).toHaveBeenCalledTimes(1)
    return (pdf.generateContractPdf.mock.calls[0]![0] as { bodyMarkdown: string }).bodyMarkdown
  }

  const leaks = (body: string) =>
    [
      SECRET.walletUsdtErc20,
      SECRET.walletUsdtLabel,
      SECRET.bankUahRecipient,
      SECRET.bankUahIban,
      SECRET.bankUahRnokpp,
      SECRET.bankUahBankName,
      METHOD_LABEL,
      '4321.50',
    ].filter((secret) => body.includes(secret))

  it('a MANAGER gets no wallet, IBAN, RNOKPP, recipient, bank, payment method or salary', async () => {
    const body = await renderedBodyFor(manager)
    expect(body).toContain('Wallet:')
    expect(leaks(body)).toEqual([])
  })

  it('the ADMIN control renders every one of them (the fixture really carries them)', async () => {
    const body = await renderedBodyFor(admin)
    expect(leaks(body)).toEqual([
      SECRET.walletUsdtErc20,
      SECRET.bankUahRecipient,
      SECRET.bankUahIban,
      SECRET.bankUahRnokpp,
      SECRET.bankUahBankName,
      METHOD_LABEL,
      '4321.50',
    ])
  })

  it('a MANAGER viewing his own contract renders his own requisites', async () => {
    const self = { ...manager, id: USER_ID }
    expect(leaks(await renderedBodyFor(self))).not.toEqual([])
  })
})

describe('EmployeeContractsService writes — the second gate runs before any read', () => {
  function makeService() {
    // An empty handle: a read before the gate would throw a TypeError, not the gate's refusal.
    const db = { db: {} }
    return { service: new EmployeeContractsService(db as never, {} as never, {} as never), db }
  }

  const cases: [string, (s: EmployeeContractsService) => Promise<unknown>][] = [
    ['getOrCreateForUser', (s) => s.getOrCreateForUser(USER_ID, manager)],
    ['updateBody', (s) => s.updateBody(USER_ID, 'body', manager)],
    ['markReady', (s) => s.markReady(USER_ID, manager)],
    ['revert', (s) => s.revert(USER_ID, 'SIGNED', manager)],
    ['resetToTemplate', (s) => s.resetToTemplate(USER_ID, manager)],
    ['updateCustomValues', (s) => s.updateCustomValues(USER_ID, {}, manager)],
  ]

  it.each(cases)('%s: refused by the gate, with the viewer and the user', async (_n, call) => {
    access.assertMayWriteUserContract.mockRejectedValue(refused)
    const { service, db } = makeService()
    await expect(call(service)).rejects.toBe(refused)
    expect(access.assertMayWriteUserContract).toHaveBeenCalledWith(db, manager, USER_ID)
  })
})

describe('SignedContractsService.findById — MANAGER', () => {
  it('a MANAGER is refused a signed snapshot, even of a user in his scope', async () => {
    const row = { id: 'sc-1', userId: USER_ID }
    const db = { db: { query: { signedContracts: { findFirst: vi.fn().mockResolvedValue(row) } } } }
    const service = new SignedContractsService(db as never, {} as never, {} as never)
    await expect(service.findById(row.id, manager)).rejects.toThrow(ForbiddenException)
  })
})
