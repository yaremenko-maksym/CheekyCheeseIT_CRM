import '../test/__test-helpers__/stub-heavy-packages'
import { describe, expect, it, vi } from 'vitest'
import type { CompanyDetails, SessionUser } from '@crm/shared'
import { LEGACY_COMPANY_DETAILS } from './company-details.store'
import { contractTextHash } from './contract-rendering'
import { captureRejection } from '../common/testing/capture-rejection'
import { ContractTemplatesController } from './contract-templates.controller'
import { EmployeeContractsController } from './employee-contracts.controller'
import { OnboardingContractController } from './onboarding-contract.controller'

/**
 * CR-L-4 (owner 2026-11-30): a contract PDF shows exactly the text that is (or will be) signed.
 * Unsigned: the snapshot `sign` would write — saved custom values, no company requisites (OD-7).
 * Signed: the stored snapshot, never a re-render from live data.
 */

const USER_ID = 'abababab-1111-4111-8111-111111111111'
const signer = { id: USER_ID, role: 'MANAGER' } as SessionUser
const userRow = { id: USER_ID, displayName: 'Fake Signer', legalFullName: 'Fake Signer' }
const contract = {
  id: 'contract-1',
  userId: USER_ID,
  status: 'READY_TO_SIGN',
  signedContractId: null as string | null,
  bodyMarkdown: 'Mail {{companyEmail}}, name {{employeeName}}.',
  customValues: { companyEmail: 'notices@company.test' },
}

const stored: CompanyDetails = {
  companyName: 'Test Brand',
  companyLegalName: 'Stored Entity LLC',
  companyAddress: 'Stored Street 1',
  companyCountry: 'Storedland',
  companyContactEmail: 'contracts@example.com',
  companyRegNumber: '',
  companyVat: '',
  companyBank: '',
  companyAuthorityBasis: '',
}
const frozen: CompanyDetails = { ...stored, companyLegalName: 'Frozen Entity LLC' }

// No `companyAccount` query in the mock: a route that still read it would throw (OD-7).
function harness(signedRow?: Record<string, unknown>) {
  const generateContractPdf = vi.fn().mockResolvedValue({ pdfBuffer: Buffer.from('%PDF') })
  const db = {
    db: {
      query: {
        users: { findFirst: vi.fn().mockResolvedValue(userRow) },
        signedContracts: { findFirst: vi.fn().mockResolvedValue(signedRow) },
      },
      // the stored company details
      select: () => ({
        from: () => ({ where: () => ({ limit: async () => [{ id: 1, ...stored }] }) }),
      }),
    },
  }
  const reply = { header: vi.fn(), send: vi.fn().mockResolvedValue(undefined) }
  reply.header.mockReturnValue(reply)
  const pdf = { generateContractPdf } as never
  return { db: db as never, pdf, reply: reply as never, generateContractPdf }
}

const sentText = (generateContractPdf: ReturnType<typeof vi.fn>) =>
  (generateContractPdf.mock.calls[0]![0] as { bodyMarkdown: string }).bodyMarkdown

const sentCompany = (generateContractPdf: ReturnType<typeof vi.fn>) =>
  (generateContractPdf.mock.calls[0]![0] as { company: unknown }).company

const EXPECTED_SNAPSHOT = 'Mail notices@company.test, name Fake Signer.'

describe('contract PDF routes render the signed text', () => {
  it('GET /onboarding/contract/pdf previews the snapshot sign will write', async () => {
    const h = harness()
    const service = { getReadyForSigning: vi.fn().mockResolvedValue(contract) }
    const ctrl = new OnboardingContractController(service as never, h.pdf, h.db)

    // a uuid means the same in either case
    await ctrl.getOwnPdf(signer, h.reply, { userId: USER_ID.toUpperCase() })

    expect(service.getReadyForSigning).toHaveBeenCalledWith(USER_ID)
    expect(sentText(h.generateContractPdf)).toBe(EXPECTED_SNAPSHOT)
    expect((h.reply as unknown as { header: unknown }).header).toHaveBeenCalledWith(
      'x-contract-text-hash',
      contractTextHash(EXPECTED_SNAPSHOT, LEGACY_COMPANY_DETAILS),
    )
  })

  it('a page opened for another account gets no contract at all', async () => {
    const h = harness()
    const service = { getReadyForSigning: vi.fn().mockResolvedValue(contract) }
    const ctrl = new OnboardingContractController(service as never, h.pdf, h.db)

    const err = await captureRejection(() =>
      ctrl.getOwnPdf(signer, h.reply, { userId: '22222222-2222-4222-8222-222222222222' }),
    )

    expect(err).toMatchObject({
      status: 409,
      response: { code: 'CONTRACT_SIGN_ACCOUNT_CHANGED' },
    })
    expect(service.getReadyForSigning).not.toHaveBeenCalled()
    expect(h.generateContractPdf).not.toHaveBeenCalled()
  })

  it('GET /users/:id/contract/pdf (unsigned) previews the same snapshot', async () => {
    const h = harness()
    const service = { getActiveForUser: vi.fn().mockResolvedValue(contract) }
    const ctrl = new EmployeeContractsController(service as never, h.pdf, h.db, {} as never)

    await ctrl.getPdf(USER_ID, signer, h.reply)

    expect(sentText(h.generateContractPdf)).toBe(EXPECTED_SNAPSHOT)
  })

  // `contract` is READY_TO_SIGN without a snapshot: marked ready before the details were editable.
  it.each([
    ['DRAFT: the stored details', { status: 'DRAFT' }, stored],
    ['READY: the frozen details', { companyDetailsSnapshot: frozen }, frozen],
    ['READY without a snapshot: the old values', {}, LEGACY_COMPANY_DETAILS],
  ])('both unsigned routes print one set of details — %s', async (_name, over, expected) => {
    const row = { ...contract, ...over, bodyMarkdown: 'With {{companyLegalName}}.' }
    const own = harness()
    await new OnboardingContractController(
      { getReadyForSigning: vi.fn().mockResolvedValue(row) } as never,
      own.pdf,
      own.db,
    ).getOwnPdf(signer, own.reply, { userId: USER_ID })
    const users = harness()
    await new EmployeeContractsController(
      { getActiveForUser: vi.fn().mockResolvedValue(row) } as never,
      users.pdf,
      users.db,
      {} as never,
    ).getPdf(USER_ID, signer, users.reply)

    for (const h of [own, users]) {
      expect(sentText(h.generateContractPdf)).toBe(`With ${expected.companyLegalName}.`)
      expect(sentCompany(h.generateContractPdf)).toMatchObject({
        companyLegalName: expected.companyLegalName,
        companyAddress: expected.companyAddress,
        companyCountry: expected.companyCountry,
      })
    }
  })

  it('GET /onboarding/contract never returns the frozen company details', async () => {
    const h = harness()
    const service = {
      getReadyForSigning: vi
        .fn()
        .mockResolvedValue({ ...contract, companyDetailsSnapshot: frozen }),
    }
    const ctrl = new OnboardingContractController(service as never, h.pdf, h.db)

    expect(await ctrl.getForSigning(signer)).toEqual(contract)
  })

  it('both unsigned routes render the body alone, never a requisites section', async () => {
    const own = harness()
    await new OnboardingContractController(
      { getReadyForSigning: vi.fn().mockResolvedValue(contract) } as never,
      own.pdf,
      own.db,
    ).getOwnPdf(signer, own.reply, { userId: USER_ID })
    const users = harness()
    await new EmployeeContractsController(
      { getActiveForUser: vi.fn().mockResolvedValue(contract) } as never,
      users.pdf,
      users.db,
      {} as never,
    ).getPdf(USER_ID, signer, users.reply)

    expect(sentText(own.generateContractPdf)).toBe('Mail notices@company.test, name Fake Signer.')
    expect(sentText(users.generateContractPdf)).toBe('Mail notices@company.test, name Fake Signer.')
    expect(sentText(own.generateContractPdf)).not.toContain('Реквизиты компании')
  })

  it('GET /users/:id/contract/pdf (signed) renders the stored snapshot, not live data', async () => {
    // OD-7: a copy signed before the removal keeps its requisites block byte-for-byte.
    const storedText = 'The text as signed.\n\n## Реквизиты компании\n\nIBAN UA00'
    const h = harness({
      id: 'signed-1',
      contractNumber: 'CHK-ABC123',
      signedTypedName: 'Fake Signer',
      signedAt: new Date('2026-11-01T00:00:00Z'),
      bodyMarkdownSnapshot: storedText,
      variablesFilled: { companyLegalName: 'Signed Entity LLC', companyAddress: 'Signed Street 1' },
    })
    const service = {
      getActiveForUser: vi
        .fn()
        .mockResolvedValue({ ...contract, status: 'SIGNED', signedContractId: 'signed-1' }),
    }
    const recordPdfSizeIfAbsent = vi.fn().mockResolvedValue(undefined)
    const ctrl = new EmployeeContractsController(service as never, h.pdf, h.db, {
      recordPdfSizeIfAbsent,
    } as never)

    await ctrl.getPdf(USER_ID, signer, h.reply)

    expect(sentText(h.generateContractPdf)).toBe(storedText)
    // the letterhead too: the values frozen at signing, the old one where the row has none
    expect(sentCompany(h.generateContractPdf)).toEqual({
      companyLegalName: 'Signed Entity LLC',
      companyAddress: 'Signed Street 1',
      companyCountry: LEGACY_COMPANY_DETAILS.companyCountry,
    })
  })

  it('POST /contracts/templates/preview-pdf renders the editor body verbatim, no requisites, unsigned', async () => {
    const h = harness()
    const reply = { status: vi.fn(), header: vi.fn(), send: vi.fn().mockResolvedValue(undefined) }
    reply.status.mockReturnValue(reply)
    reply.header.mockReturnValue(reply)
    const ctrl = new ContractTemplatesController({} as never, h.db, h.pdf)
    const bodyMarkdown = '# Draft\n\nName {{employeeName}}, {{companyLegalName}}.'

    await ctrl.previewPdf({ bodyMarkdown, role: 'SENIOR' }, reply as never)

    expect(sentText(h.generateContractPdf)).toBe(bodyMarkdown)
    expect(h.generateContractPdf).toHaveBeenCalledWith(
      expect.objectContaining({ contractNumber: '', signedTypedName: '', verifyUrl: '' }),
    )
    expect(sentCompany(h.generateContractPdf)).toMatchObject({
      companyLegalName: 'Stored Entity LLC',
    })
  })
})

it.each([
  ['the user profile', EmployeeContractsController.prototype.getPdf],
  ['onboarding', OnboardingContractController.prototype.getOwnPdf],
])('the contract PDF of %s is never cached: company details can change', (_, handler) => {
  expect(Reflect.getMetadata('__headers__', handler)).toContainEqual({
    name: 'Cache-Control',
    value: 'no-store, private',
  })
})
