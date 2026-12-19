import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { ContractTemplatesController } from './contract-templates.controller'
import { EmployeeContractsController } from './employee-contracts.controller'
import { OnboardingContractController } from './onboarding-contract.controller'

/**
 * CR-L-4 (owner 2026-11-30): a contract PDF shows exactly the text that is (or will be) signed.
 * Unsigned: the snapshot `sign` would write — saved custom values, no company requisites (OD-7).
 * Signed: the stored snapshot, never a re-render from live data.
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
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

// No `companyAccount` query in the mock: a route that still read it would throw (OD-7).
function harness(signedRow?: Record<string, unknown>) {
  const generateContractPdf = vi.fn().mockResolvedValue({ pdfBuffer: Buffer.from('%PDF') })
  const db = {
    db: {
      query: {
        users: { findFirst: vi.fn().mockResolvedValue(userRow) },
        signedContracts: { findFirst: vi.fn().mockResolvedValue(signedRow) },
      },
    },
  }
  const reply = { header: vi.fn(), send: vi.fn().mockResolvedValue(undefined) }
  reply.header.mockReturnValue(reply)
  const pdf = { generateContractPdf } as never
  return { db: db as never, pdf, reply: reply as never, generateContractPdf }
}

const sentText = (generateContractPdf: ReturnType<typeof vi.fn>) =>
  (generateContractPdf.mock.calls[0]![0] as { bodyMarkdown: string }).bodyMarkdown

const EXPECTED_SNAPSHOT = 'Mail notices@company.test, name Fake Signer.'

describe('contract PDF routes render the signed text', () => {
  it('GET /onboarding/contract/pdf previews the snapshot sign will write', async () => {
    const h = harness()
    const service = { getReadyForSigning: vi.fn().mockResolvedValue(contract) }
    const ctrl = new OnboardingContractController(service as never, h.pdf, h.db)

    await ctrl.getOwnPdf(signer, h.reply)

    expect(service.getReadyForSigning).toHaveBeenCalledWith(USER_ID)
    expect(sentText(h.generateContractPdf)).toBe(EXPECTED_SNAPSHOT)
  })

  it('GET /users/:id/contract/pdf (unsigned) previews the same snapshot', async () => {
    const h = harness()
    const service = { getActiveForUser: vi.fn().mockResolvedValue(contract) }
    const ctrl = new EmployeeContractsController(service as never, h.pdf, h.db, {} as never)

    await ctrl.getPdf(USER_ID, signer, h.reply)

    expect(sentText(h.generateContractPdf)).toBe(EXPECTED_SNAPSHOT)
  })

  it('both unsigned routes render the body alone, never a requisites section', async () => {
    const own = harness()
    await new OnboardingContractController(
      { getReadyForSigning: vi.fn().mockResolvedValue(contract) } as never,
      own.pdf,
      own.db,
    ).getOwnPdf(signer, own.reply)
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
    const stored = 'The text as signed.\n\n## Реквизиты компании\n\nIBAN UA00'
    const h = harness({
      id: 'signed-1',
      contractNumber: 'CHK-ABC123',
      signedTypedName: 'Fake Signer',
      signedAt: new Date('2026-11-01T00:00:00Z'),
      bodyMarkdownSnapshot: stored,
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

    expect(sentText(h.generateContractPdf)).toBe(stored)
  })

  it('POST /contracts/templates/preview-pdf renders the editor body verbatim, no requisites', async () => {
    const h = harness()
    const reply = { status: vi.fn(), header: vi.fn(), send: vi.fn().mockResolvedValue(undefined) }
    reply.status.mockReturnValue(reply)
    reply.header.mockReturnValue(reply)
    const ctrl = new ContractTemplatesController({} as never, h.db, h.pdf)
    const bodyMarkdown = '# Draft\n\nName {{employeeName}}.'

    await ctrl.previewPdf({ bodyMarkdown, role: 'SENIOR' }, reply as never)

    expect(sentText(h.generateContractPdf)).toBe(bodyMarkdown)
  })
})
