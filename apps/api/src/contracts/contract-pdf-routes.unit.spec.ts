import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { COMPANY_REQUISITES_HEADING } from './contract-rendering'
import { EmployeeContractsController } from './employee-contracts.controller'
import { OnboardingContractController } from './onboarding-contract.controller'

/**
 * CR-L-4 (owner 2026-11-30): a contract PDF shows exactly the text that is (or will be) signed.
 * Unsigned: the snapshot `sign` would write — saved custom values plus company requisites.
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

function harness(
  signedRow?: Record<string, unknown>,
  companyRow: unknown = { requisitesMarkdown: 'IBAN UA00' },
) {
  const generateContractPdf = vi.fn().mockResolvedValue({ pdfBuffer: Buffer.from('%PDF') })
  const db = {
    db: {
      query: {
        users: { findFirst: vi.fn().mockResolvedValue(userRow) },
        companyAccount: {
          findFirst: vi.fn().mockResolvedValue(companyRow),
        },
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

const EXPECTED_SNAPSHOT =
  'Mail notices@company.test, name Fake Signer.' + `\n\n${COMPANY_REQUISITES_HEADING}\n\nIBAN UA00`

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

  it('both unsigned routes render the body alone when no company account exists', async () => {
    const own = harness(undefined, null)
    await new OnboardingContractController(
      { getReadyForSigning: vi.fn().mockResolvedValue(contract) } as never,
      own.pdf,
      own.db,
    ).getOwnPdf(signer, own.reply)
    const users = harness(undefined, null)
    await new EmployeeContractsController(
      { getActiveForUser: vi.fn().mockResolvedValue(contract) } as never,
      users.pdf,
      users.db,
      {} as never,
    ).getPdf(USER_ID, signer, users.reply)

    expect(sentText(own.generateContractPdf)).toBe('Mail notices@company.test, name Fake Signer.')
    expect(sentText(users.generateContractPdf)).toBe('Mail notices@company.test, name Fake Signer.')
  })

  it('GET /users/:id/contract/pdf (signed) renders the stored snapshot, not live data', async () => {
    const h = harness({
      id: 'signed-1',
      contractNumber: 'CHK-ABC123',
      signedTypedName: 'Fake Signer',
      signedAt: new Date('2026-11-01T00:00:00Z'),
      bodyMarkdownSnapshot: 'The text as signed.',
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

    expect(sentText(h.generateContractPdf)).toBe('The text as signed.')
  })
})
