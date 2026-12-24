/**
 * Real-DB integration test: which company details a contract is rendered and signed with.
 *
 * Run only against a scratch database, never `crm_db`. Skipped without DATABASE_URL.
 */
import { randomUUID } from 'node:crypto'
import type { SessionUser } from '@crm/shared'
import { eq, inArray } from 'drizzle-orm'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import type { FastifyReply } from 'fastify'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { captureRejection } from '../common/testing/capture-rejection'
import { PdfGenerationService } from '../common/pdf/pdf-generation.service'
import { DatabaseService } from '../database/database.service'
import { contractTemplates, employeeContracts, signedContracts, users } from '../database/schema'
import * as schema from '../database/schema'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  keepCompanyDetails,
  storeCompanyDetails,
  TEST_COMPANY_DETAILS,
} from './__test-helpers__/company-details-row'
import { LEGACY_COMPANY_DETAILS } from './company-details.store'
import { ContractPdfService, type GenerateContractPdfParams } from './contract-pdf.service'
import type { ContractTemplatesService } from './contract-templates.service'
import { EmployeeContractsController } from './employee-contracts.controller'
import { EmployeeContractsService } from './employee-contracts.service'
import { OnboardingContractController } from './onboarding-contract.controller'
import { SignedContractsService } from './signed-contracts.service'
import { readContractHash } from './__test-helpers__/read-contract-hash'

const SEED_ADMIN_ID = 'a8f4d3b1-c2e5-4a1f-9b3d-8c7e6f5a4b21'
const ADMIN = { id: SEED_ADMIN_ID, role: 'ADMIN' } as SessionUser

const OLD = TEST_COMPANY_DETAILS
const NEW = {
  ...TEST_COMPANY_DETAILS,
  companyName: 'Renamed Company',
  companyLegalName: 'Renamed Company Legal B.V.',
  companyAddress: 'Other Street 2, Other City',
  companyCountry: 'Otherland',
  companyBank: 'Other Bank',
}

const BODY_WITH_BANK = [
  '# Test contract',
  '',
  'Company: {{companyName}}, {{companyLegalName}}',
  '',
  'Bank: {{companyBank}}',
  '',
  'Employee: {{employeeName}}',
].join('\n')
const BODY_WITHOUT_BANK =
  '# Test contract\n\nCompany: {{companyName}}\n\nEmployee: {{employeeName}}'

const headerOf = (d: {
  companyLegalName: string
  companyAddress: string
  companyCountry: string
}) => ({
  companyLegalName: d.companyLegalName,
  companyAddress: d.companyAddress,
  companyCountry: d.companyCountry,
})

describe.skipIf(!hasDatabaseUrl())('company details of a contract (real DB)', () => {
  let pool: Pool
  let db: NodePgDatabase<typeof schema>
  let restoreCompanyDetails: (() => Promise<void>) | undefined
  let service: EmployeeContractsService
  let signed: SignedContractsService
  let controller: EmployeeContractsController
  let onboarding: OnboardingContractController
  let pdf: ContractPdfService
  const templateId = randomUUID()
  const userIds: string[] = []

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    const { rows } = await pool.query<{ db: string }>('SELECT current_database() AS db')
    if (rows[0]?.db === 'crm_db') throw new Error('refusing the live database')
    db = drizzle(pool, { schema })
    restoreCompanyDetails = await keepCompanyDetails(db)

    const dbSvc = Object.create(DatabaseService.prototype) as DatabaseService
    Object.assign(dbSvc, { pool, db })
    service = new EmployeeContractsService(
      dbSvc,
      {} as ContractTemplatesService,
      makeNotificationsStub(),
    )
    pdf = new ContractPdfService(new PdfGenerationService())
    signed = new SignedContractsService(dbSvc, service, pdf)
    controller = new EmployeeContractsController(service, pdf, dbSvc, signed)
    onboarding = new OnboardingContractController(service, pdf, dbSvc)

    // Inactive, so no other spec sees it; no custom variables, so only company fields can be blank.
    await db.insert(contractTemplates).values({
      id: templateId,
      targetRole: 'JUNIOR',
      version: 800_000 + Math.floor(Math.random() * 99_999),
      bodyMarkdown: BODY_WITH_BANK,
      isActive: false,
      createdByUserId: SEED_ADMIN_ID,
    })
  }, 30_000)

  beforeEach(async () => {
    await storeCompanyDetails(db, OLD)
  })

  afterAll(async () => {
    if (pool === undefined) return
    try {
      if (userIds.length > 0) {
        await db.delete(employeeContracts).where(inArray(employeeContracts.userId, userIds))
        await db.delete(signedContracts).where(inArray(signedContracts.userId, userIds))
        await db.delete(users).where(inArray(users.id, userIds))
      }
      await db.delete(contractTemplates).where(eq(contractTemplates.id, templateId))
    } finally {
      try {
        await restoreCompanyDetails?.()
      } finally {
        await pool.end()
      }
    }
  }, 30_000)

  async function makeContract(
    values: Partial<typeof employeeContracts.$inferInsert> = {},
  ): Promise<string> {
    const userId = randomUUID()
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.com`,
      displayName: 'Freeze Spec',
      legalFullName: 'Freeze Spec Legal',
      role: 'JUNIOR',
      googleId: `test-google-${userId}`,
    })
    userIds.push(userId)
    await db.insert(employeeContracts).values({
      userId,
      sourceTemplateId: templateId,
      bodyMarkdown: BODY_WITH_BANK,
      createdByUserId: SEED_ADMIN_ID,
      ...values,
    })
    return userId
  }

  async function contractRow(userId: string) {
    const [row] = await db
      .select()
      .from(employeeContracts)
      .where(eq(employeeContracts.userId, userId))
    return row!
  }

  const readHash = (userId: string) => readContractHash(onboarding, { ...ADMIN, id: userId })

  const sign = async (userId: string, textHash?: string) =>
    signed.sign({
      userId,
      userRole: 'JUNIOR',
      typedName: undefined,
      textHash: textHash ?? (await readHash(userId)),
      ip: null,
      userAgent: null,
      impersonatorId: null,
      openedByUserId: userId,
    })

  /** What the PDF preview / download of the contract page prints. */
  async function printed(
    userId: string,
  ): Promise<{ params: GenerateContractPdfParams; sha: string }> {
    const spy = vi.spyOn(pdf, 'generateContractPdf')
    try {
      const reply = { header: () => reply, send: async () => undefined }
      await controller.getPdf(userId, ADMIN, reply as unknown as FastifyReply)
      const { sha256Hash } = await spy.mock.results[0]!.value
      return { params: spy.mock.calls[0]![0], sha: sha256Hash }
    } finally {
      spy.mockRestore()
    }
  }

  async function shownValue(userId: string, key: string) {
    const { variables } = await service.getContractVariables(userId, ADMIN)
    return variables.find((v) => v.key === key)
  }

  it('(a) mark ready freezes the details for the preview and the signature', async () => {
    const userId = await makeContract()
    await service.markReady(userId, ADMIN)
    expect((await contractRow(userId)).companyDetailsSnapshot).toEqual(OLD)

    await storeCompanyDetails(db, NEW)

    expect(await shownValue(userId, 'companyName')).toMatchObject({ value: OLD.companyName })
    const preview = (await printed(userId)).params
    expect(headerOf(preview.company)).toEqual(headerOf(OLD))
    expect(preview.bodyMarkdown).toContain(`Company: ${OLD.companyName}, ${OLD.companyLegalName}`)

    const row = await sign(userId)
    expect(row.bodyMarkdownSnapshot).toContain(
      `Company: ${OLD.companyName}, ${OLD.companyLegalName}`,
    )
    expect(row.bodyMarkdownSnapshot).toContain('Bank: Test Bank\u2028Account: TEST-ACC-000')
    expect(row.bodyMarkdownSnapshot).not.toContain('Renamed')
    expect(row.variablesFilled).toMatchObject(headerOf(OLD))
    expect((await printed(userId)).params.company).toEqual(headerOf(OLD))
  }, 30_000)

  it('(b) a reverted contract follows the stored details again', async () => {
    const userId = await makeContract()
    await service.markReady(userId, ADMIN)
    await storeCompanyDetails(db, NEW)

    await service.revert(userId, 'READY_TO_SIGN', ADMIN)
    expect((await contractRow(userId)).companyDetailsSnapshot).toBeNull()
    expect(await shownValue(userId, 'companyName')).toMatchObject({ value: NEW.companyName })

    await service.markReady(userId, ADMIN)
    expect((await contractRow(userId)).companyDetailsSnapshot).toEqual(NEW)
    expect((await sign(userId)).bodyMarkdownSnapshot).toContain(`Company: ${NEW.companyName}`)
  }, 30_000)

  it('(b2) a page opened before the revert cannot sign the new text', async () => {
    const userId = await makeContract()
    await service.markReady(userId, ADMIN)
    const read = await readHash(userId)
    await storeCompanyDetails(db, NEW)
    await service.revert(userId, 'READY_TO_SIGN', ADMIN)
    await service.markReady(userId, ADMIN)

    await expect(sign(userId, read)).rejects.toMatchObject({
      status: 409,
      response: { code: 'CONTRACT_TEXT_CHANGED' },
    })

    expect((await contractRow(userId)).status).toBe('READY_TO_SIGN')
    expect(
      await db.select().from(signedContracts).where(eq(signedContracts.userId, userId)),
    ).toEqual([])
    expect((await sign(userId)).bodyMarkdownSnapshot).toContain(`Company: ${NEW.companyName}`)
  }, 30_000)

  it('(c) a contract marked ready before the change signs with the old values, blank ones too', async () => {
    const userId = await makeContract({ status: 'READY_TO_SIGN' })
    expect((await contractRow(userId)).companyDetailsSnapshot).toBeNull()

    const row = await sign(userId)

    expect(row.bodyMarkdownSnapshot).toContain(
      `Company: ${LEGACY_COMPANY_DETAILS.companyName}, ${LEGACY_COMPANY_DETAILS.companyLegalName}`,
    )
    expect(row.bodyMarkdownSnapshot).toMatch(/^Bank: ?$/m)
    expect(row.variablesFilled).toMatchObject(headerOf(LEGACY_COMPANY_DETAILS))
    expect(row.variablesFilled).not.toHaveProperty('companyContactEmail')
  }, 30_000)

  it.each([
    ['the values it was signed with', { ...headerOf(OLD) }, headerOf(OLD)],
    ['no stored values', {}, headerOf(LEGACY_COMPANY_DETAILS)],
  ])(
    '(d) a contract signed before, with %s, never changes',
    async (_name, variablesFilled, expectedHeader) => {
      const userId = await makeContract()
      const signedId = randomUUID()
      const body = '# Test contract\n\nCompany: signed text\n\nEmployee: Freeze Spec Legal'
      await db.insert(signedContracts).values({
        id: signedId,
        userId,
        templateId,
        bodyMarkdownSnapshot: body,
        variablesFilled,
        signedTypedName: 'Freeze Spec Legal',
        signedAt: new Date('2026-06-01T10:00:00Z'),
        contractNumber: `TEST-${signedId.slice(0, 8)}`,
      })
      await db
        .update(employeeContracts)
        .set({ status: 'SIGNED', signedContractId: signedId })
        .where(eq(employeeContracts.userId, userId))

      const both = async () => {
        const download = await signed.getPdfData(signedId, ADMIN)
        return {
          contractPage: await printed(userId),
          download,
          downloadSha: (await pdf.generateContractPdf(download)).sha256Hash,
        }
      }
      const before = await both()
      expect(before.download.company).toEqual(expectedHeader)
      expect(before.contractPage.params.company).toEqual(expectedHeader)
      expect(before.download.bodyMarkdown).toBe(body)

      await storeCompanyDetails(db, NEW)

      expect(await both()).toEqual(before)
    },
    30_000,
  )

  it('(e) mark ready is refused while the bank details the text uses are blank', async () => {
    await storeCompanyDetails(db, { ...OLD, companyBank: '' })
    const refused = await makeContract()

    const error = await captureRejection(() => service.markReady(refused, ADMIN, 'en'))
    expect(error).toMatchObject({
      status: 400,
      response: { code: 'CONTRACT_COMPANY_DETAILS_MISSING' },
    })
    expect(await contractRow(refused)).toMatchObject({
      status: 'DRAFT',
      companyDetailsSnapshot: null,
    })

    const allowed = await makeContract({ bodyMarkdown: BODY_WITHOUT_BANK })
    await service.markReady(allowed, ADMIN, 'en')
    expect((await contractRow(allowed)).status).toBe('READY_TO_SIGN')
  }, 30_000)
})
