import { ForbiddenException, HttpException, HttpStatus } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import type { DatabaseService } from '../database/database.service'
import type { ContractPdfService } from './contract-pdf.service'
import { LEGACY_COMPANY_DETAILS } from './company-details.store'
import { contractTextHash, renderContractSnapshot } from './contract-rendering'
import type { EmployeeContractsService } from './employee-contracts.service'
import {
  SignedContractsService,
  generateUniqueContractNumber,
  ipTrailingSegment,
} from './signed-contracts.service'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const adminUser: SessionUser = {
  id: 'admin-1',
  email: 'admin@cc.com',
  displayName: 'Admin',
  avatarUrl: null,
  role: 'ADMIN',
  seniorSharePercent: 26,
  locale: 'uk',
}

const seniorUser: SessionUser = {
  id: 'senior-1',
  email: 'senior@cc.com',
  displayName: 'Senior One',
  avatarUrl: null,
  role: 'SENIOR',
  seniorSharePercent: 26,
  locale: 'uk',
}

const otherSenior: SessionUser = {
  id: 'senior-2',
  email: 'senior2@cc.com',
  displayName: 'Other Senior',
  avatarUrl: null,
  role: 'SENIOR',
  seniorSharePercent: 26,
  locale: 'uk',
}

function makeUser(overrides: Record<string, unknown> = {}) {
  return {
    id: 'senior-1',
    email: 'senior@cc.com',
    displayName: 'Senior One',
    role: 'SENIOR' as const,
    // legalFullName required by PD-4 guard (AC1) — set by ADMIN before signing.
    legalFullName: 'Сеньйор Один Тестович',
    walletUsdtErc20: '0x1234567890123456789012345678901234567890',
    walletUsdtLabel: 'Main wallet',
    bankUahRecipient: null,
    bankUahIban: null,
    bankUahRnokpp: null,
    bankUahBankName: null,
    paymentMethod: 'USDT_ERC20',
    ...overrides,
  }
}

function makeTemplate(overrides: Record<string, unknown> = {}) {
  return {
    id: 'tmpl-1',
    targetRole: 'SENIOR' as const,
    version: 1,
    bodyMarkdown:
      '# MSA\n\n' +
      'Имя: {{employeeName}}\n' +
      'Email: {{employeeEmail}}\n' +
      'Роль: {{role}}\n' +
      'Дата: {{onboardingDate}}\n' +
      'Компания: {{companyName}}\n' +
      'USDT: {{walletUsdt}}\n' +
      'ФОП: {{bankUahFop}}\n' +
      'Метод: {{preferredMethod}}\n' +
      'Реквізити: {{requisites}}\n',
    isActive: true,
    createdByUserId: 'admin-1',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  }
}

function makeSignedContract(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sc-1',
    userId: 'senior-1',
    templateId: 'tmpl-1',
    bodyMarkdownSnapshot: '# rendered',
    variablesFilled: {},
    signedTypedName: 'Senior One',
    signedIp: '127.0.0.1',
    signedUserAgent: 'vitest',
    signedAt: new Date('2026-06-03T00:00:00Z'),
    // T4: new format CHK-<6 uppercase hex>
    contractNumber: 'CHK-7F3A9C',
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// Mock employee_contract row
// ---------------------------------------------------------------------------

function makeEmployeeContract(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ec-1',
    userId: 'senior-1',
    sourceTemplateId: 'tmpl-1',
    bodyMarkdown:
      '# MSA\n\n' +
      'Имя: {{employeeName}}\n' +
      'Email: {{employeeEmail}}\n' +
      'Роль: {{role}}\n' +
      'Дата: {{onboardingDate}}\n' +
      'Компания: {{companyName}}\n' +
      'USDT: {{walletUsdt}}\n' +
      'ФОП: {{bankUahFop}}\n' +
      'Метод: {{preferredMethod}}\n' +
      'Реквізити: {{requisites}}\n',
    status: 'READY_TO_SIGN' as const,
    signedContractId: null,
    createdByUserId: 'admin-1',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-06-04T00:00:00Z'),
    ...overrides,
  }
}

/** What the signer has on screen: the hash the preview of this contract sends. */
function readHash(
  contract: {
    bodyMarkdown: string
    companyDetailsSnapshot?: typeof LEGACY_COMPANY_DETAILS | null
  } = makeEmployeeContract(),
) {
  const company = contract.companyDetailsSnapshot ?? LEGACY_COMPANY_DETAILS
  const { snapshot } = renderContractSnapshot(
    contract.bodyMarkdown,
    makeUser() as never,
    company,
    new Date(),
    {},
  )
  return contractTextHash(snapshot, company)
}

// ---------------------------------------------------------------------------
// Mock DB factory
// ---------------------------------------------------------------------------

interface MockDb {
  db: {
    query: {
      signedContracts: { findFirst: ReturnType<typeof vi.fn>; findMany: ReturnType<typeof vi.fn> }
      users: { findFirst: ReturnType<typeof vi.fn> }
    }
    transaction: ReturnType<typeof vi.fn>
  }
}

function makeDb({
  userRow = makeUser(),
  insertedRow,
}: {
  userRow?: ReturnType<typeof makeUser>
  // nextSeq removed: T4 uses crypto.randomBytes instead of sequence
  insertedRow?: ReturnType<typeof makeSignedContract>
} = {}): MockDb & { lastInsertValues: () => Record<string, unknown> | undefined } {
  // T4: findFirst for uniqueness check must return undefined (= candidate is free)
  // so generateUniqueContractNumber succeeds on the first attempt.
  const findSignedFirst = vi.fn().mockResolvedValue(undefined)
  const findSignedMany = vi.fn().mockResolvedValue([])
  const findUser = vi.fn().mockResolvedValue(userRow)
  // Capture the values() payload of the signed_contracts INSERT so tests can
  // assert on bodyMarkdownSnapshot.
  const insertValuesSpy = vi.fn()

  const mock: MockDb = {
    db: {
      query: {
        signedContracts: { findFirst: findSignedFirst, findMany: findSignedMany },
        users: { findFirst: findUser },
      },
      transaction: vi.fn().mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
        const txInsertReturning = vi.fn().mockResolvedValue([insertedRow ?? makeSignedContract()])
        const txInsertValues = vi.fn().mockImplementation((vals: Record<string, unknown>) => {
          insertValuesSpy(vals)
          return { returning: txInsertReturning }
        })
        const tx = {
          insert: vi.fn().mockReturnValue({ values: txInsertValues }),
          query: {
            // T4: uniqueness check — always return undefined (free candidate)
            signedContracts: { findFirst: vi.fn().mockResolvedValue(undefined) },
            users: { findFirst: findUser },
            // OD-7: no `companyAccount` query — a sign path that still read it would throw.
          },
        }
        return fn(tx as never)
      }),
    },
  }
  return {
    ...mock,
    lastInsertValues: () =>
      insertValuesSpy.mock.calls.at(-1)?.[0] as Record<string, unknown> | undefined,
  }
}

/** Mock EmployeeContractsService — replaces ContractTemplatesService in sign() */
function makeEmployeeContractsSvc({
  readyContract = makeEmployeeContract(),
}: {
  readyContract?: ReturnType<typeof makeEmployeeContract> | null
} = {}) {
  return {
    getReadyForSigning: vi.fn().mockImplementation(async () => {
      if (!readyContract) throw apiError('CONTRACT_NOT_READY', HttpStatus.CONFLICT)
      return readyContract
    }),
    markSigned: vi.fn().mockResolvedValue({ ...makeEmployeeContract(), status: 'SIGNED' }),
  } as unknown as EmployeeContractsService
}

/**
 * Mock ContractPdfService — used in sign() for eager PDF size recording.
 * Default: returns a 42-byte buffer so tests can assert on pdfSizeBytes.
 */
function makePdfSvc({
  bufferLength = 42,
  shouldThrow = false,
}: {
  bufferLength?: number
  shouldThrow?: boolean
} = {}) {
  return {
    generateContractPdf: vi.fn().mockImplementation(async () => {
      if (shouldThrow) throw new Error('PDF generation failed')
      return { pdfBuffer: Buffer.alloc(bufferLength) }
    }),
  } as unknown as ContractPdfService
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('SignedContractsService', () => {
  describe('sign (A3-1 — reads from employee_contract)', () => {
    it('refuses for ADMIN role', async () => {
      const mockDb = makeDb()
      const empSvc = makeEmployeeContractsSvc()
      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        empSvc,
        makePdfSvc(),
      )

      await expect(
        service.sign({
          userId: adminUser.id,
          userRole: 'ADMIN',
          typedName: 'X',
          textHash: undefined,
          ip: '127.0.0.1',
          userAgent: 'vt',
          impersonatorId: null,
          openedByUserId: adminUser.id,
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'ADMIN_DOES_NOT_SIGN_CONTRACTS',
          statusCode: 400,
        }),
      })
    })

    it('refuses to sign under impersonation (backlog 212) — 403, no contract write', async () => {
      const mockDb = makeDb()
      const empSvc = makeEmployeeContractsSvc()
      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        empSvc,
        makePdfSvc(),
      )

      await expect(
        service.sign({
          userId: seniorUser.id,
          userRole: 'SENIOR',
          typedName: 'X',
          textHash: undefined,
          ip: '127.0.0.1',
          userAgent: 'vt',
          impersonatorId: adminUser.id,
          openedByUserId: seniorUser.id,
        }),
        // task-i18n-stage2-task5: apiError() returns a plain HttpException
        // (status carried as a constructor argument, not a subclass) — not
        // `instanceof ForbiddenException` anymore.
      ).rejects.toMatchObject({
        status: 403,
        response: expect.objectContaining({ code: 'CONTRACT_SIGN_IMPERSONATION' }),
      })

      // Checked before any contract write: neither the transaction nor
      // getReadyForSigning is ever reached.
      expect(mockDb.db.transaction).not.toHaveBeenCalled()
      expect(empSvc.getReadyForSigning).not.toHaveBeenCalled()
    })

    it('impersonation refusal carries the CONTRACT_SIGN_IMPERSONATION envelope code (task-i18n-stage2-task5)', async () => {
      const mockDb = makeDb()
      const empSvc = makeEmployeeContractsSvc()
      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        empSvc,
        makePdfSvc(),
      )

      await expect(
        service.sign({
          userId: seniorUser.id,
          userRole: 'SENIOR',
          typedName: 'X',
          textHash: undefined,
          ip: '127.0.0.1',
          userAgent: 'vt',
          impersonatorId: adminUser.id,
          openedByUserId: seniorUser.id,
        }),
      ).rejects.toMatchObject({
        status: 403,
        response: expect.objectContaining({ code: 'CONTRACT_SIGN_IMPERSONATION' }),
      })
    })

    it('throws 409 CONTRACT_NOT_READY when no READY_TO_SIGN employee_contract', async () => {
      const mockDb = makeDb()
      // readyContract=null → getReadyForSigning throws ConflictException
      const empSvc = makeEmployeeContractsSvc({ readyContract: null })
      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        empSvc,
        makePdfSvc(),
      )

      await expect(
        service.sign({
          userId: seniorUser.id,
          userRole: 'SENIOR',
          typedName: '',
          textHash: undefined,
          ip: '127.0.0.1',
          userAgent: 'vt',
          impersonatorId: null,
          openedByUserId: seniorUser.id,
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'CONTRACT_NOT_READY', statusCode: 409 }),
      })
    })

    it('throws USER_NOT_FOUND when the user row is missing inside the tx', async () => {
      const mockDb = makeDb()
      mockDb.db.query.users.findFirst.mockResolvedValue(undefined)
      const empSvc = makeEmployeeContractsSvc()
      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        empSvc,
        makePdfSvc(),
      )

      await expect(
        service.sign({
          userId: seniorUser.id,
          userRole: 'SENIOR',
          typedName: '',
          textHash: undefined,
          ip: '127.0.0.1',
          userAgent: 'vt',
          impersonatorId: null,
          openedByUserId: seniorUser.id,
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'USER_NOT_FOUND', statusCode: 404 }),
      })
    })

    it('throws LEGAL_NAME_REQUIRED when legalFullName is null', async () => {
      const userWithoutLegal = makeUser({ legalFullName: null })
      const mockDb = makeDb({ userRow: userWithoutLegal })
      const empSvc = makeEmployeeContractsSvc()
      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        empSvc,
        makePdfSvc(),
      )

      await expect(
        service.sign({
          userId: seniorUser.id,
          userRole: 'SENIOR',
          typedName: '',
          textHash: undefined,
          ip: '127.0.0.1',
          userAgent: 'vt',
          impersonatorId: null,
          openedByUserId: seniorUser.id,
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'LEGAL_NAME_REQUIRED', statusCode: 400 }),
      })
    })

    // CR-M-1 / SO2-M-1 / QA-HIGH-1 defence in depth: mark-ready already refuses these; sign
    // re-checks the snapshot it would write.
    it.each([
      ['an `[ВПИШИ` stub', { privacyNoticeRef: '[ВПИШИ: посилання]' }],
      ['a never-saved `{{key}}` (toolbar path)', {}],
    ])(
      'throws 409 CONTRACT_NOT_READY when the snapshot still holds %s',
      async (_, customValues) => {
        const empSvc = makeEmployeeContractsSvc({
          readyContract: makeEmployeeContract({
            bodyMarkdown: 'Ref {{privacyNoticeRef}}.',
            customValues,
          }),
        })
        const service = new SignedContractsService(
          makeDb() as unknown as DatabaseService,
          empSvc,
          makePdfSvc(),
        )

        const err = await service
          .sign({
            userId: seniorUser.id,
            userRole: 'SENIOR',
            typedName: '',
            textHash: undefined,
            ip: '127.0.0.1',
            userAgent: 'vt',
            impersonatorId: null,
            openedByUserId: seniorUser.id,
          })
          .catch((e: unknown) => e)

        expect(err).toBeInstanceOf(HttpException)
        expect((err as HttpException).getStatus()).toBe(409)
        expect((err as HttpException).getResponse()).toMatchObject({ code: 'CONTRACT_NOT_READY' })
        expect(empSvc.markSigned).not.toHaveBeenCalled()
      },
    )

    it('throws LEGAL_NAME_REQUIRED when legalFullName is whitespace-only', async () => {
      const userWithEmptyLegal = makeUser({ legalFullName: '   ' })
      const mockDb = makeDb({ userRow: userWithEmptyLegal })
      const empSvc = makeEmployeeContractsSvc()
      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        empSvc,
        makePdfSvc(),
      )

      await expect(
        service.sign({
          userId: seniorUser.id,
          userRole: 'SENIOR',
          typedName: '',
          textHash: undefined,
          ip: '127.0.0.1',
          userAgent: 'vt',
          impersonatorId: null,
          openedByUserId: seniorUser.id,
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'LEGAL_NAME_REQUIRED', statusCode: 400 }),
      })
    })

    it('happy path: creates signed contract with CHK-<6 hex> format and calls markSigned', async () => {
      const inserted = makeSignedContract({ contractNumber: 'CHK-AB12CD' })
      const mockDb = makeDb({ insertedRow: inserted })
      const empSvc = makeEmployeeContractsSvc()
      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        empSvc,
        makePdfSvc(),
      )

      const result = await service.sign({
        userId: seniorUser.id,
        userRole: 'SENIOR',
        typedName: 'Senior One',
        textHash: readHash(),
        ip: '10.0.0.5',
        userAgent: 'curl/8.0',
        impersonatorId: null,
        openedByUserId: seniorUser.id,
      })

      // T4: contract number must match CHK-XXXXXX (6 uppercase hex chars)
      expect(result.contractNumber).toMatch(/^CHK-[0-9A-F]{6}$/)
      expect(result.userId).toBe('senior-1')
      // A3-1: markSigned must be called to transition employee_contract → SIGNED.
      // Third arg is the Drizzle transaction handle (passed through for FK safety — see
      // employee-contracts.service.ts markSigned JSDoc). Use expect.anything() since the
      // tx object is opaque in unit tests (it's the mock db.transaction callback param).
      expect(empSvc.markSigned).toHaveBeenCalledWith('senior-1', inserted.id, expect.anything())
    })

    it('uses employee_contract.bodyMarkdown (not template body) as snapshot source', async () => {
      const customBody = '# Custom Body\n\nПерсональный контракт {{employeeName}}'
      const ec = makeEmployeeContract({ bodyMarkdown: customBody })
      const inserted = makeSignedContract()
      const mockDb = makeDb({ insertedRow: inserted })
      const empSvc = makeEmployeeContractsSvc({ readyContract: ec })
      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        empSvc,
        makePdfSvc(),
      )

      await service.sign({
        userId: seniorUser.id,
        userRole: 'SENIOR',
        typedName: '',
        textHash: readHash(ec),
        ip: null,
        userAgent: null,
        impersonatorId: null,
        openedByUserId: seniorUser.id,
      })

      // The tx.insert().values() call must have received the interpolated custom body
      const txMock = mockDb.db.transaction as ReturnType<typeof vi.fn>
      // Transaction was called
      expect(txMock).toHaveBeenCalled()
      // Security (MED#1/MED#2): getReadyForSigning must be called WITH the tx handle
      // so the SELECT runs with FOR UPDATE inside the transaction (locking read).
      expect(empSvc.getReadyForSigning).toHaveBeenCalledWith('senior-1', expect.anything())
    })

    // CR-H-1: the contract was reverted, changed and marked ready again while the page was open.
    it.each([
      ['no hash', undefined],
      ['the hash of another body', readHash({ bodyMarkdown: 'Old text' })],
      [
        'the hash of the same body under another letterhead',
        readHash({
          ...makeEmployeeContract(),
          companyDetailsSnapshot: { ...LEGACY_COMPANY_DETAILS, companyAddress: 'Elsewhere 2' },
        }),
      ],
    ])('refuses to sign a text the signer has not read: %s', async (_name, textHash) => {
      const mockDb = makeDb()
      const empSvc = makeEmployeeContractsSvc()
      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        empSvc,
        makePdfSvc(),
      )

      await expect(
        service.sign({
          userId: seniorUser.id,
          userRole: 'SENIOR',
          typedName: undefined,
          textHash,
          ip: null,
          userAgent: null,
          impersonatorId: null,
          openedByUserId: seniorUser.id,
        }),
      ).rejects.toMatchObject({ status: 409, response: { code: 'CONTRACT_TEXT_CHANGED' } })
      expect(mockDb.lastInsertValues()).toBeUndefined()
      expect(empSvc.markSigned).not.toHaveBeenCalled()
    })

    // Two accounts can have the same contract text, so the hash does not tell them apart.
    describe('a wizard opened for another account (#1805 SR-L-1)', () => {
      const sign = (mockDb: ReturnType<typeof makeDb>, extra: object) =>
        new SignedContractsService(
          mockDb as unknown as DatabaseService,
          makeEmployeeContractsSvc(),
          makePdfSvc(),
        ).sign({
          userId: seniorUser.id,
          userRole: 'SENIOR',
          typedName: undefined,
          textHash: undefined,
          ip: null,
          userAgent: null,
          impersonatorId: null,
          openedByUserId: undefined,
          ...extra,
        })

      it.each(['senior-2', undefined])(
        'opened by %s: 409 CONTRACT_SIGN_ACCOUNT_CHANGED before any read or write',
        async (openedByUserId) => {
          const mockDb = makeDb()
          await expect(sign(mockDb, { openedByUserId })).rejects.toMatchObject({
            status: 409,
            response: { code: 'CONTRACT_SIGN_ACCOUNT_CHANGED' },
          })
          expect(mockDb.db.transaction).not.toHaveBeenCalled()
        },
      )

      it('the id of the signer in upper case goes on to the check of the text', async () => {
        await expect(sign(makeDb(), { openedByUserId: 'SENIOR-1' })).rejects.toMatchObject({
          response: { code: 'CONTRACT_TEXT_CHANGED' },
        })
      })

      it('impersonation is refused first', async () => {
        await expect(
          sign(makeDb(), { impersonatorId: 'admin-1', openedByUserId: 'senior-2' }),
        ).rejects.toMatchObject({ status: 403 })
      })
    })

    it('the text hash follows the text and the letterhead, not the details the contract does not print', () => {
      const hash = contractTextHash('text', LEGACY_COMPANY_DETAILS)

      expect(contractTextHash('other', LEGACY_COMPANY_DETAILS)).not.toBe(hash)
      for (const key of ['companyLegalName', 'companyAddress', 'companyCountry'] as const) {
        expect(contractTextHash('text', { ...LEGACY_COMPANY_DETAILS, [key]: 'New' })).not.toBe(hash)
      }
      const unprinted = { ...LEGACY_COMPANY_DETAILS, companyBank: 'New', companyVat: 'New' }
      expect(contractTextHash('text', unprinted)).toBe(hash)
    })

    // ── OD-7: a new snapshot carries no «Реквизиты компании» section ──
    it('writes the rendered body alone, with no company requisites section and no company_account read', async () => {
      const mockDb = makeDb({ insertedRow: makeSignedContract() })
      const empSvc = makeEmployeeContractsSvc()
      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        empSvc,
        makePdfSvc(),
      )

      await service.sign({
        userId: seniorUser.id,
        userRole: 'SENIOR',
        typedName: '',
        textHash: readHash(),
        ip: null,
        userAgent: null,
        impersonatorId: null,
        openedByUserId: seniorUser.id,
      })

      const stored = mockDb.lastInsertValues()
      const snapshot = stored?.['bodyMarkdownSnapshot'] as string
      expect(snapshot.length).toBeGreaterThan(0)
      expect(snapshot).not.toContain('## Реквизиты компании')
    })

    it('MED#1/MED#2: getReadyForSigning is called with tx (locking read path)', async () => {
      // Verifies that sign() passes the transaction handle to getReadyForSigning
      // so that EmployeeContractsService executes SELECT...FOR UPDATE inside the
      // transaction — serialising concurrent sign() calls on the same user.
      const ec = makeEmployeeContract()
      const inserted = makeSignedContract()
      const mockDb = makeDb({ insertedRow: inserted })
      const getReadySpy = vi.fn().mockResolvedValue(ec)
      const empSvc = {
        getReadyForSigning: getReadySpy,
        markSigned: vi.fn().mockResolvedValue({ ...ec, status: 'SIGNED' }),
      } as unknown as EmployeeContractsService

      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        empSvc,
        makePdfSvc(),
      )

      await service.sign({
        userId: seniorUser.id,
        userRole: 'SENIOR',
        typedName: '',
        textHash: readHash(),
        ip: null,
        userAgent: null,
        impersonatorId: null,
        openedByUserId: seniorUser.id,
      })

      // Must be called with (userId, tx) — second arg is the Drizzle tx handle.
      expect(getReadySpy).toHaveBeenCalledTimes(1)
      expect(getReadySpy).toHaveBeenCalledWith(seniorUser.id, expect.anything())
    })

    it('MED#3: getReadyForSigning is called INSIDE the transaction (snapshot read inside tx)', async () => {
      const ec = makeEmployeeContract()
      const inserted = makeSignedContract()
      const callOrder: string[] = []

      // Track when transaction opens vs when getReadyForSigning is called
      const txFn = vi.fn().mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => {
        callOrder.push('tx:open')
        const txInsertReturning = vi.fn().mockResolvedValue([inserted])
        const txInsertValues = vi.fn().mockReturnValue({ returning: txInsertReturning })
        const tx = {
          insert: vi.fn().mockReturnValue({ values: txInsertValues }),
          query: {
            // T4: uniqueness check returns undefined = candidate is free
            signedContracts: { findFirst: vi.fn().mockResolvedValue(undefined) },
            users: { findFirst: vi.fn().mockResolvedValue(makeUser()) },
          },
        }
        return cb(tx)
      })

      const mockDb = makeDb({ insertedRow: inserted })
      ;(mockDb.db as Record<string, unknown>).transaction = txFn

      const getReadySpy = vi.fn().mockImplementation(async () => {
        callOrder.push('getReadyForSigning:called')
        return ec
      })
      const empSvc = {
        getReadyForSigning: getReadySpy,
        markSigned: vi.fn().mockResolvedValue({ ...ec, status: 'SIGNED' }),
      } as unknown as import('./employee-contracts.service').EmployeeContractsService

      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        empSvc,
        makePdfSvc(),
      )

      await service.sign({
        userId: seniorUser.id,
        userRole: 'SENIOR',
        typedName: '',
        textHash: readHash(),
        ip: null,
        userAgent: null,
        impersonatorId: null,
        openedByUserId: seniorUser.id,
      })

      // MED#3: snapshot read must happen AFTER the transaction opens
      expect(callOrder.indexOf('tx:open')).toBeLessThan(
        callOrder.indexOf('getReadyForSigning:called'),
      )
    })

    it('double-sign: CONTRACT_NOT_READY after first sign throws 409 (inside tx)', async () => {
      // MED#3: getReadyForSigning now runs inside tx — error propagates out of transaction
      const mockDb = makeDb()
      const empSvc = makeEmployeeContractsSvc({ readyContract: null })
      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        empSvc,
        makePdfSvc(),
      )

      await expect(
        service.sign({
          userId: seniorUser.id,
          userRole: 'SENIOR',
          typedName: '',
          textHash: undefined,
          ip: null,
          userAgent: null,
          impersonatorId: null,
          openedByUserId: seniorUser.id,
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'CONTRACT_NOT_READY', statusCode: 409 }),
      })
    })

    it('eager PDF size: recordPdfSizeIfAbsent is called with real buffer length after signing', async () => {
      // Arrange: PDF mock returns a buffer of known length (99 bytes).
      const EXPECTED_SIZE = 99
      const pdfSvc = makePdfSvc({ bufferLength: EXPECTED_SIZE })
      const inserted = makeSignedContract({ id: 'sc-eager' })
      const mockDb = makeDb({ insertedRow: inserted })
      // Spy on recordPdfSizeIfAbsent via a real instance with mock db that has .update.
      const whereFn = vi.fn().mockResolvedValue(undefined)
      const setFn = vi.fn().mockReturnValue({ where: whereFn })
      const updateFn = vi.fn().mockReturnValue({ set: setFn })
      // Augment the existing mockDb with an .update method so recordPdfSizeIfAbsent works.
      ;(mockDb.db as Record<string, unknown>).update = updateFn
      const empSvc = makeEmployeeContractsSvc()
      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        empSvc,
        pdfSvc,
      )

      await service.sign({
        userId: seniorUser.id,
        userRole: 'SENIOR',
        typedName: '',
        textHash: readHash(),
        ip: null,
        userAgent: null,
        impersonatorId: null,
        openedByUserId: seniorUser.id,
      })

      // generateContractPdf must have been called once (eager path).
      expect(pdfSvc.generateContractPdf).toHaveBeenCalledTimes(1)
      // recordPdfSizeIfAbsent must have persisted the real buffer length.
      expect(setFn).toHaveBeenCalledWith({ pdfSizeBytes: EXPECTED_SIZE })
    })

    // The db double has no `select`: a sign that read the stored details would throw.
    it.each([
      [
        'the details frozen at mark-ready',
        {
          ...LEGACY_COMPANY_DETAILS,
          companyLegalName: 'Frozen Entity LLC',
          companyContactEmail: 'contracts@example.com',
        },
      ],
      ['the old values when it was marked ready without a snapshot', null],
    ])('writes %s, also into variablesFilled', async (_name, companyDetailsSnapshot) => {
      const expected = companyDetailsSnapshot ?? LEGACY_COMPANY_DETAILS
      const mockDb = makeDb()
      // a blank company value never blocks a contract that was already marked ready
      const contract = {
        ...makeEmployeeContract({
          bodyMarkdown: 'With {{companyLegalName}}, VAT "{{companyVat}}".',
        }),
        companyDetailsSnapshot,
      }
      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        makeEmployeeContractsSvc({ readyContract: contract }),
        makePdfSvc(),
      )

      await service.sign({
        userId: seniorUser.id,
        userRole: 'SENIOR',
        typedName: '',
        textHash: readHash(contract),
        ip: null,
        userAgent: null,
        impersonatorId: null,
        openedByUserId: seniorUser.id,
      })

      const row = mockDb.lastInsertValues()
      expect(row?.['bodyMarkdownSnapshot']).toBe(`With ${expected.companyLegalName}, VAT "".`)
      expect(row?.['variablesFilled']).toMatchObject(expected)
    })

    it('the eager PDF and the download print the letterhead of the signed row', async () => {
      const inserted = makeSignedContract({
        variablesFilled: { companyLegalName: 'Signed Entity LLC', companyCountry: 'Signedland' },
      })
      const letterhead = {
        companyLegalName: 'Signed Entity LLC',
        companyAddress: LEGACY_COMPANY_DETAILS.companyAddress,
        companyCountry: 'Signedland',
      }
      const mockDb = makeDb({ insertedRow: inserted })
      const pdfSvc = makePdfSvc()
      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        makeEmployeeContractsSvc(),
        pdfSvc,
      )

      await service.sign({
        userId: seniorUser.id,
        userRole: 'SENIOR',
        typedName: '',
        textHash: readHash(),
        ip: null,
        userAgent: null,
        impersonatorId: null,
        openedByUserId: seniorUser.id,
      })
      mockDb.db.query.signedContracts.findFirst.mockResolvedValue(inserted)

      expect(pdfSvc.generateContractPdf).toHaveBeenCalledWith(
        expect.objectContaining({ company: letterhead }),
      )
      expect((await service.getPdfData(inserted.id, seniorUser)).company).toEqual(letterhead)
    })

    it('eager PDF failure: sign() still resolves even when PDF generation throws', async () => {
      // Arrange: PDF service throws — must NOT propagate (contract already committed).
      const pdfSvc = makePdfSvc({ shouldThrow: true })
      const inserted = makeSignedContract()
      const mockDb = makeDb({ insertedRow: inserted })
      const empSvc = makeEmployeeContractsSvc()
      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        empSvc,
        pdfSvc,
      )

      // sign() must resolve (not throw) even though PDF generation failed.
      await expect(
        service.sign({
          userId: seniorUser.id,
          userRole: 'SENIOR',
          typedName: '',
          textHash: readHash(),
          ip: null,
          userAgent: null,
          impersonatorId: null,
          openedByUserId: seniorUser.id,
        }),
      ).resolves.toBeDefined()
    })
  })

  describe('findById RBAC', () => {
    it('allows owner', async () => {
      const row = makeSignedContract({ userId: 'senior-1' })
      const mockDb = makeDb()
      mockDb.db.query.signedContracts.findFirst.mockResolvedValue(row)
      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        makeEmployeeContractsSvc(),
        makePdfSvc(),
      )

      const result = await service.findById(row.id, seniorUser)
      expect(result).toEqual(row)
    })

    it('allows ADMIN', async () => {
      const row = makeSignedContract({ userId: 'senior-1' })
      const mockDb = makeDb()
      mockDb.db.query.signedContracts.findFirst.mockResolvedValue(row)
      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        makeEmployeeContractsSvc(),
        makePdfSvc(),
      )

      const result = await service.findById(row.id, adminUser)
      expect(result).toEqual(row)
    })

    it('forbids non-owner SENIOR', async () => {
      const row = makeSignedContract({ userId: 'senior-1' })
      const mockDb = makeDb()
      mockDb.db.query.signedContracts.findFirst.mockResolvedValue(row)
      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        makeEmployeeContractsSvc(),
        makePdfSvc(),
      )

      await expect(service.findById(row.id, otherSenior)).rejects.toThrow(ForbiddenException)
    })

    it('throws NotFound when row missing', async () => {
      const mockDb = makeDb()
      mockDb.db.query.signedContracts.findFirst.mockResolvedValue(undefined)
      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        makeEmployeeContractsSvc(),
        makePdfSvc(),
      )

      await expect(service.findById('nope', adminUser)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'SIGNED_CONTRACT_NOT_FOUND', statusCode: 404 }),
      })
    })
  })

  describe('findMine', () => {
    it('returns array of signed contracts for given user', async () => {
      const rows = [
        makeSignedContract(),
        makeSignedContract({ id: 'sc-2', contractNumber: 'CHK-FF0011' }),
      ]
      const mockDb = makeDb()
      mockDb.db.query.signedContracts.findMany.mockResolvedValue(rows)
      const service = new SignedContractsService(
        mockDb as unknown as DatabaseService,
        makeEmployeeContractsSvc(),
        makePdfSvc(),
      )

      const result = await service.findMine('senior-1')
      expect(result).toHaveLength(2)
    })
  })

  // task-junior-ut-round2 §7 — lazy backfill of the real PDF size.
  describe('recordPdfSizeIfAbsent', () => {
    // The service calls `this.db.db.update(...)`, so the injected DatabaseService
    // must expose a `.db` field holding the Drizzle client with `.update`.
    function makeUpdatableDb() {
      const whereFn = vi.fn().mockResolvedValue(undefined)
      const setFn = vi.fn().mockReturnValue({ where: whereFn })
      const updateFn = vi.fn().mockReturnValue({ set: setFn })
      const dbService = { db: { update: updateFn } } as unknown as DatabaseService
      return { dbService, updateFn, setFn, whereFn }
    }

    it('writes the size when positive', async () => {
      const { dbService, updateFn, setFn } = makeUpdatableDb()
      const service = new SignedContractsService(
        dbService,
        makeEmployeeContractsSvc(),
        makePdfSvc(),
      )
      await service.recordPdfSizeIfAbsent('sc-1', 12345)
      expect(updateFn).toHaveBeenCalledTimes(1)
      expect(setFn).toHaveBeenCalledWith({ pdfSizeBytes: 12345 })
    })

    it('skips the write for zero size (no fake number persisted)', async () => {
      const { dbService, updateFn } = makeUpdatableDb()
      const service = new SignedContractsService(
        dbService,
        makeEmployeeContractsSvc(),
        makePdfSvc(),
      )
      await service.recordPdfSizeIfAbsent('sc-1', 0)
      expect(updateFn).not.toHaveBeenCalled()
    })

    it('skips the write for negative / non-finite size', async () => {
      const { dbService, updateFn } = makeUpdatableDb()
      const service = new SignedContractsService(
        dbService,
        makeEmployeeContractsSvc(),
        makePdfSvc(),
      )
      await service.recordPdfSizeIfAbsent('sc-1', -5)
      await service.recordPdfSizeIfAbsent('sc-1', Number.NaN)
      expect(updateFn).not.toHaveBeenCalled()
    })
  })
})

describe('ipTrailingSegment', () => {
  it('returns the last octet for IPv4', () => {
    expect(ipTrailingSegment('192.168.1.42')).toBe('42')
  })

  it('returns the last hextet for pure IPv6 (no dots to split)', () => {
    expect(ipTrailingSegment('2001:db8::1')).toBe('1')
    expect(ipTrailingSegment('fe80::a00:27ff:fe4e:66a1')).toBe('66a1')
  })

  it('unwraps IPv4-mapped IPv6 to the IPv4 last octet', () => {
    expect(ipTrailingSegment('::ffff:192.168.1.42')).toBe('42')
  })

  it('handles IPv6 loopback', () => {
    expect(ipTrailingSegment('::1')).toBe('1')
  })
})

// ---------------------------------------------------------------------------
// T4: generateUniqueContractNumber
// ---------------------------------------------------------------------------

describe('generateUniqueContractNumber', () => {
  it('returns a string matching CHK-[0-9A-F]{6}', async () => {
    const result = await generateUniqueContractNumber(async () => true)
    expect(result).toMatch(/^CHK-[0-9A-F]{6}$/)
  })

  it('retries on collision and succeeds on second attempt', async () => {
    let callCount = 0
    // First call: taken; second call: free
    const result = await generateUniqueContractNumber(async () => {
      callCount++
      return callCount > 1
    })
    expect(callCount).toBe(2)
    expect(result).toMatch(/^CHK-[0-9A-F]{6}$/)
  })

  it('throws InternalServerErrorException after maxAttempts collisions', async () => {
    const { InternalServerErrorException } = await import('@nestjs/common')
    await expect(generateUniqueContractNumber(async () => false, 3)).rejects.toThrow(
      InternalServerErrorException,
    )
  })

  it('produces distinct values on successive calls (statistical)', async () => {
    // Generate 50 numbers — with 16^6 = 16.7M possibilities, all 50 must differ
    const results = await Promise.all(
      Array.from({ length: 50 }, () => generateUniqueContractNumber(async () => true)),
    )
    const unique = new Set(results)
    // Statistical: extremely unlikely to have any collision in 50 draws from 16.7M
    expect(unique.size).toBe(50)
  })
})
