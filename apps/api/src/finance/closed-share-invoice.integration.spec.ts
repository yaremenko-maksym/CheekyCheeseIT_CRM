import { createHash, randomUUID } from 'node:crypto'
import type { ConfigService } from '@nestjs/config'
import type { SessionUser } from '@crm/shared'
import { MAKSYM_ID, roundShareAmount } from '@crm/shared'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HrAccessService } from '../common/hr-access.service'
import { PdfGenerationService } from '../common/pdf/pdf-generation.service'
import type { Env } from '../config/env'
import type { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import {
  documents,
  invoiceSignatures,
  notifications,
  pendingObligations,
  projects,
  transactionAuditLog,
  transactions,
  users,
} from '../database/schema'
import type { CompressionService } from '../documents/compression.service'
import { DocumentsService } from '../documents/documents.service'
import type { S3Service } from '../documents/s3.service'
import { InvoicePdfService } from '../invoices/invoice-pdf.service'
import { InvoicesService } from '../invoices/invoices.service'
import { NotificationsService } from '../notifications/notifications.service'
import { makeTelemetryErrorsStub } from '../telemetry/__test-helpers__/telemetry-errors-stub'
import { hasDatabaseUrl } from '../test/require-real-db'
import { sweepOrphanConsumedTxHashes } from './__test-helpers__/consumed-tx-hashes'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { outcomeOf } from './__test-helpers__/real-locks'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'
import { InvoiceRetryCronService } from './invoice-retry.cron'
import type { NbuCurrencyService } from './nbu-currency.service'
import { PendingSettlementService } from './pending-settlement.service'
import { TransactionLifecycleService } from './transaction-lifecycle.service'
import type { TransactionsService } from './transactions.service'

/**
 * PR #1904 fix round 1 (SR-M-1): the invoice of a senior share that an edit reopened and a later
 * edit closed. Real Postgres and the REAL InvoicesService, PDF included; only S3 is in memory.
 * The mutation gate cannot run this file; its unit side is `invoice-reissue.unit.spec.ts`,
 * `invoice-creation.service.spec.ts` and `edit-cascade-apply.unit.spec.ts`.
 *
 * Run against a scratch DB (NEVER the live crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa \
 *     pnpm --filter @crm/api exec vitest run closed-share-invoice.integration.spec
 */

class FakeS3Service {
  readonly store = new Map<string, Buffer>()
  failUploads = false
  /** Uploads that wait here until their `release` is called, in arrival order. */
  private gates: { entered: () => void; opened: Promise<void> }[] = []

  reset(): void {
    this.failUploads = false
    this.gates = []
  }

  /** Hold the next upload: `entered` resolves when it arrives, `release` lets it go. */
  holdNextUpload(): { entered: Promise<void>; release: () => void } {
    let release = () => {}
    const opened = new Promise<void>((resolve) => {
      release = resolve
    })
    const entered = new Promise<void>((resolve) => {
      this.gates.push({ entered: resolve, opened })
    })
    return { entered, release }
  }

  async upload(key: string, body: Buffer): Promise<void> {
    const gate = this.gates.shift()
    gate?.entered()
    await gate?.opened
    if (this.failUploads) throw new Error('FakeS3Service: upload refused')
    this.store.set(key, body)
  }

  getObject(key: string): Promise<Buffer> {
    const body = this.store.get(key)
    return body ? Promise.resolve(body) : Promise.reject(new Error(`FakeS3Service: no ${key}`))
  }

  delete(key: string): Promise<void> {
    this.store.delete(key)
    return Promise.resolve()
  }
}

const SENIOR: SessionUser = {
  id: 'd1ec7c10-0000-4000-bb00-000000000011',
  email: 'closed-invoice-senior@test.spec',
  displayName: 'Closed Invoice Senior',
  avatarUrl: null,
  role: 'SENIOR',
  seniorSharePercent: 26,
  legalFullName: null,
  locale: 'uk',
}
const DROP: SessionUser = {
  ...SENIOR,
  id: 'd1ec7c10-0000-4000-bb00-000000000012',
  email: 'closed-invoice-drop@test.spec',
  displayName: 'Closed Invoice Drop',
  role: 'DROP',
}
const ADMIN: SessionUser = {
  ...SENIOR,
  id: MAKSYM_ID,
  email: 'closed-invoice-admin@test.spec',
  displayName: 'Closed Invoice Admin',
  role: 'ADMIN',
  seniorSharePercent: 0,
}

const OWN_USER_IDS = [SENIOR.id, DROP.id]
const PROJECT = 'd1ec7c10-0000-4000-dd00-000000000011'
const SENIOR_SHARE = 26
const DROP_SHARE = 5
const SETTLED_INCOME = 1000
const REOPENED_INCOME = 2000
const RAISED_INCOME = 3000
const PAID = roundShareAmount(SETTLED_INCOME, SENIOR_SHARE)
const DROP_PAID = roundShareAmount(SETTLED_INCOME, DROP_SHARE)

const RATES = { usdUah: '40.0000', usdtUah: '40.0000', eurUah: '44.0000', date: '20261225' }
const fakeNbu = {
  getRates: () => Promise.resolve(RATES),
  getRatesForDays: (days: readonly string[]) =>
    Promise.resolve(new Map(days.map((day) => [day, RATES]))),
} as unknown as NbuCurrencyService

const sha256 = (body: Buffer) => createHash('sha256').update(body).digest('hex')

describe.skipIf(!hasDatabaseUrl())('the invoice of a share an edit closed — real Postgres', () => {
  let pool: Pool
  let db: ReturnType<typeof drizzle<typeof schema>>
  let s3: FakeS3Service
  let docs: DocumentsService
  let svc: TransactionsService
  let settleSvc: PendingSettlementService
  let notices: NotificationsService
  let retryJobs: InvoiceRetryCronService[]
  /** Amount printed on each generated PDF, by the hash its signature carries. */
  const printedAmount = new Map<string, number>()

  async function shareOf(creditorId: string) {
    const obligation = await db.query.pendingObligations.findFirst({
      where: eq(pendingObligations.creditorUserId, creditorId),
    })
    if (!obligation) throw new Error(`no obligation for creditor ${creditorId}`)
    const row = await db.query.transactions.findFirst({
      where: eq(transactions.id, obligation.sourceTransactionId),
    })
    if (!row) throw new Error('no share row for the obligation')
    return { obligation, row }
  }

  async function editIncome(amount: number) {
    const source = await db.query.transactions.findFirst({
      where: and(eq(transactions.projectId, PROJECT), eq(transactions.type, 'ADMIN_INCOME')),
    })
    if (!source) throw new Error('no source income row')
    const preview = await svc.getEditCascadePreview(source.id, amount, ADMIN)
    return svc.adminUpdateTransaction(
      source.id,
      { amount, cascadeVersion: preview.version! },
      ADMIN,
    )
  }

  const editShare = async (
    data: Parameters<TransactionsService['adminUpdateTransaction']>[1],
    creditorId = SENIOR.id,
  ) => svc.adminUpdateTransaction((await shareOf(creditorId)).row.id, data, ADMIN)

  const liveInvoices = (ownerId: string) =>
    db.query.documents.findMany({
      where: and(
        eq(documents.ownerId, ownerId),
        eq(documents.category, 'INVOICE'),
        isNull(documents.deletedAt),
      ),
    })

  const signaturesOf = (transactionId: string) =>
    db.query.invoiceSignatures.findMany({
      where: eq(invoiceSignatures.transactionId, transactionId),
    })

  /** One live document, linked to the row, printed with `amount` and signed over its own bytes. */
  async function expectOneCurrentInvoice(amount: number): Promise<string> {
    const { row } = await shareOf(SENIOR.id)
    expect(row.status).toBe('PAID')
    const live = await liveInvoices(SENIOR.id)
    expect(live.map((doc) => doc.id)).toEqual([row.invoiceDocumentId])
    const active = (await signaturesOf(row.id)).filter((signature) => !signature.voidedAt)
    expect(active.map((signature) => signature.signerRole)).toEqual(['COMPANY'])
    expect(active[0]!.pdfHash).toBe(sha256(await s3.getObject(live[0]!.s3Key)))
    expect(printedAmount.get(active[0]!.pdfHash)).toBe(amount)
    return live[0]!.id
  }

  async function expectNoCurrentInvoice() {
    const { row } = await shareOf(SENIOR.id)
    expect(row.invoiceDocumentId).toBeNull()
    expect(await liveInvoices(SENIOR.id)).toEqual([])
    expect((await signaturesOf(row.id)).filter((signature) => !signature.voidedAt)).toEqual([])
  }

  const reissueFailures = (targetId: string) =>
    db.query.transactionAuditLog.findMany({
      where: and(
        eq(transactionAuditLog.targetId, targetId),
        eq(transactionAuditLog.action, 'INVOICE_REISSUE_FAILED'),
      ),
    })

  /** Declare the income with both shares, neither paid yet. */
  const declareIncome = () =>
    svc.declareUsdtProjectIncome(
      {
        projectId: PROJECT,
        amount: SETTLED_INCOME,
        receiverId: ADMIN.id,
        idempotencyKey: randomUUID(),
        receiptExternalUrl: `https://etherscan.io/address/0x${randomUUID().replace(/-/g, '')}`,
      },
      ADMIN,
    )

  const settle = async (creditorId: string) =>
    settleSvc.settleByAdmin((await shareOf(creditorId)).obligation.id, ADMIN)

  /** Declare the income and pay both shares; the settle issues the senior's invoice. */
  async function settleBoth() {
    await declareIncome()
    for (const creditor of OWN_USER_IDS) await settle(creditor)
  }

  /** settle -> invoice; reopen -> voided. Returns the id of the voided document. */
  async function reopenedWithVoidedInvoice(): Promise<string> {
    await settleBoth()
    const first = await expectOneCurrentInvoice(PAID)
    await editIncome(REOPENED_INCOME)
    expect((await shareOf(SENIOR.id)).row.status).toBe('PENDING_PAYMENT')
    await expectNoCurrentInvoice()
    return first
  }

  async function clearLedger() {
    const own = await db
      .select({ id: transactions.id })
      .from(transactions)
      .where(eq(transactions.projectId, PROJECT))
    const ids = own.map((row) => row.id)
    await db
      .delete(pendingObligations)
      .where(inArray(pendingObligations.creditorUserId, OWN_USER_IDS))
    if (ids.length > 0) {
      await db.delete(invoiceSignatures).where(inArray(invoiceSignatures.transactionId, ids))
      await db.delete(transactionAuditLog).where(inArray(transactionAuditLog.targetId, ids))
      await db.delete(transactions).where(inArray(transactions.id, ids))
    }
    await db.delete(documents).where(inArray(documents.ownerId, OWN_USER_IDS))
    await db.delete(notifications).where(inArray(notifications.userId, OWN_USER_IDS))
    await sweepOrphanConsumedTxHashes({ db } as unknown as DatabaseService)
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    const which = await pool.query('SELECT current_database() AS db')
    if (which.rows[0]?.db === 'crm_db') {
      throw new Error('[closed-share-invoice] REFUSING to run against the live crm_db')
    }
    db = drizzle(pool, { schema })
    const dbService = { db } as unknown as DatabaseService

    const pdf = new InvoicePdfService(new PdfGenerationService())
    const generate = pdf.generateSignableInvoicePdf.bind(pdf)
    pdf.generateSignableInvoicePdf = async (input) => {
      const result = await generate(input)
      printedAmount.set(result.sha256Hash, Number(input.transaction.amount))
      return result
    }
    s3 = new FakeS3Service()
    docs = new DocumentsService(
      dbService,
      s3 as unknown as S3Service,
      {} as unknown as CompressionService,
      {} as unknown as HrAccessService,
    )
    notices = new NotificationsService(dbService, makeTelemetryErrorsStub())
    const invoices = new InvoicesService(
      dbService,
      pdf,
      docs,
      s3 as unknown as S3Service,
      notices,
      { get: () => 'https://verify.test' } as unknown as ConfigService<Env, true>,
    )
    svc = makeTransactionsService({
      db: dbService,
      invoicesService: invoices,
      nbuCurrencyService: fakeNbu,
    })
    settleSvc = new PendingSettlementService(dbService, invoices, fakeNbu)
    const lifecycle = new TransactionLifecycleService(notices, dbService, invoices)
    retryJobs = [1, 2].map(
      () => new InvoiceRetryCronService(dbService, lifecycle, makeTelemetryErrorsStub()),
    )

    await clearLedger()
    await db.delete(projects).where(eq(projects.id, PROJECT))
    await db.delete(users).where(inArray(users.id, OWN_USER_IDS))
    await db
      .insert(users)
      .values(
        [SENIOR, DROP, ADMIN].map((user) => ({
          id: user.id,
          email: user.email,
          displayName: user.displayName,
          role: user.role,
          seniorSharePercent: user.role === 'SENIOR' ? SENIOR_SHARE : 0,
          ...(user.role === 'DROP' && { dropSharePercent: DROP_SHARE }),
          googleId: `test-google-${user.id}`,
        })),
      )
      .onConflictDoNothing()
    await db.insert(projects).values({
      id: PROJECT,
      name: 'Closed Invoice Project',
      companyName: 'Closed Invoice Co',
      domain: 'fintech',
      startDate: new Date('2025-01-01'),
      seniorId: SENIOR.id,
      dropId: DROP.id,
      currency: 'USDT',
      rate: 1000,
      paymentType: 'USDT',
    })
  }, 60_000)

  let restoreSoleAdmin: (() => Promise<void>) | undefined
  beforeEach(async () => {
    await clearLedger()
    s3.reset()
    restoreSoleAdmin = await isolateSoleAdmin(db as never, MAKSYM_ID)
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await restoreSoleAdmin?.()
    restoreSoleAdmin = undefined
  })

  afterAll(async () => {
    if (db) {
      await clearLedger()
      await db.delete(projects).where(eq(projects.id, PROJECT))
      await db.delete(users).where(inArray(users.id, OWN_USER_IDS))
    }
    await pool?.end()
  })

  /** Past the job's grace for a payment that may still be printing. */
  async function ageJournalByAnHour(targetId: string): Promise<void> {
    await db
      .update(transactionAuditLog)
      .set({ createdAt: new Date(Date.now() - 3_600_000) })
      .where(eq(transactionAuditLog.targetId, targetId))
  }

  // ── the print that failed at the payment ─────────────────────────────────

  describe('a settled share whose invoice could not be printed', () => {
    beforeEach(async () => {
      s3.failUploads = true
      await settleBoth()
      s3.failUploads = false
      await ageJournalByAnHour((await shareOf(SENIOR.id)).row.id)
      await expectNoCurrentInvoice()
    })

    const signRequests = async () =>
      (
        await db.query.notifications.findMany({ where: eq(notifications.userId, SENIOR.id) })
      ).filter((notice) => notice.type === 'INVOICE_SIGN_REQUIRED').length

    it('gets it from the job, with one request to sign', async () => {
      await retryJobs[0]!.handleMissingInvoices()

      await expectOneCurrentInvoice(PAID)
      expect(await signRequests()).toBe(1)
    })

    it('gets one invoice and one request from two jobs at once', async () => {
      await Promise.all(retryJobs.map((job) => job.handleMissingInvoices()))

      await expectOneCurrentInvoice(PAID)
      expect(await signRequests()).toBe(1)
    })

    it('keeps no document of a run whose request to sign failed, and the next run repairs it', async () => {
      const request = vi.spyOn(notices, 'createInTx').mockRejectedValue(new Error('no request'))
      for (let run = 0; run < 3; run += 1) await retryJobs[0]!.handleMissingInvoices()
      expect(request).toHaveBeenCalledTimes(3)
      await expectNoCurrentInvoice()
      expect(await signRequests()).toBe(0)

      request.mockRestore()
      await retryJobs[0]!.handleMissingInvoices()
      await expectOneCurrentInvoice(PAID)
      expect(await signRequests()).toBe(1)
    })
  })

  // ── both ways to close ───────────────────────────────────────────────────

  describe.each([
    { path: 'a direct edit', close: () => editShare({ amount: PAID }) },
    { path: 'a cascade edit', close: () => editIncome(SETTLED_INCOME) },
  ])('closed by $path', ({ close }) => {
    it('gets exactly one new current invoice, for the amount it closed at', async () => {
      const voided = await reopenedWithVoidedInvoice()

      const result = await close()

      expect(await expectOneCurrentInvoice(PAID)).not.toBe(voided)
      expect(result).not.toHaveProperty('invoiceReissueIncomplete')
    })

    it('a second save makes no second invoice', async () => {
      await reopenedWithVoidedInvoice()
      await close()
      const issued = await expectOneCurrentInvoice(PAID)

      await close()
      await editShare({ amount: PAID, notes: 'saved again' })

      expect(await expectOneCurrentInvoice(PAID)).toBe(issued)
    })

    it('a share that never had an invoice closes without one, and the job prints it', async () => {
      await settleBoth()
      const { row } = await shareOf(SENIOR.id)
      await db.delete(invoiceSignatures).where(eq(invoiceSignatures.transactionId, row.id))
      await db
        .update(transactions)
        .set({ invoiceDocumentId: null })
        .where(eq(transactions.id, row.id))
      await db.delete(documents).where(eq(documents.id, row.invoiceDocumentId!))
      await editIncome(REOPENED_INCOME)

      const result = await close()

      expect((await shareOf(SENIOR.id)).row.status).toBe('PAID')
      await expectNoCurrentInvoice()
      expect(result).not.toHaveProperty('invoiceReissueIncomplete')

      await ageJournalByAnHour(row.id)
      await retryJobs[0]!.handleMissingInvoices()
      await expectOneCurrentInvoice(PAID)
    })

    it('a share reopened while its first invoice was uploading gets one when it closes', async () => {
      await declareIncome()
      await settle(DROP.id)
      const upload = s3.holdNextUpload()
      const slowSettle = settle(SENIOR.id)
      await Promise.race([upload.entered, slowSettle])
      await editIncome(REOPENED_INCOME)
      expect((await shareOf(SENIOR.id)).row.status).toBe('PENDING_PAYMENT')
      upload.release()
      await slowSettle
      await expectNoCurrentInvoice()

      const result = await close()

      await expectOneCurrentInvoice(PAID)
      expect(result).not.toHaveProperty('invoiceReissueIncomplete')
    })

    it('a discard that fails in the database keeps the voided signature, so the close still issues the invoice', async () => {
      await declareIncome()
      await settle(DROP.id)
      const upload = s3.holdNextUpload()
      const slowSettle = settle(SENIOR.id)
      await Promise.race([upload.entered, slowSettle])
      await editIncome(REOPENED_INCOME)
      // A real SQL error on the handle the discard was given: without the savepoint it aborts
      // the whole transaction, the voided signature included.
      const discard = vi
        .spyOn(docs, 'softDeleteInternal')
        .mockImplementationOnce(async (_id, _by, tx) => {
          await tx!.execute(sql`select 1 / 0`)
        })
      upload.release()
      await slowSettle

      expect(discard).toHaveBeenCalledTimes(1)
      const reopened = (await shareOf(SENIOR.id)).row
      expect(reopened.invoiceDocumentId).toBeNull()
      expect(await signaturesOf(reopened.id)).toEqual([
        expect.objectContaining({ signerRole: 'COMPANY', voidedAt: expect.any(Date) }),
      ])
      const [leftover, ...others] = await liveInvoices(SENIOR.id)
      expect(leftover!.id).toBe(discard.mock.calls[0]![0])
      expect(others).toEqual([])

      const result = await close()

      // The leftover stays live without a link; without it the usual picture must hold.
      await db.delete(documents).where(eq(documents.id, leftover!.id))
      await expectOneCurrentInvoice(PAID)
      expect(result).not.toHaveProperty('invoiceReissueIncomplete')
    })

    it('a failing upload leaves the save done and is reported', async () => {
      await reopenedWithVoidedInvoice()
      s3.failUploads = true

      const result = await close()

      const { obligation, row } = await shareOf(SENIOR.id)
      expect(obligation.status).toBe('PAID')
      expect(row.status).toBe('PAID')
      await expectNoCurrentInvoice()
      expect(result).toHaveProperty('invoiceReissueIncomplete', 'MANUAL_CHECK')
      const failures = await reissueFailures(row.id)
      expect(failures.map((entry) => entry.metadata)).toEqual([
        expect.objectContaining({ stage: 'REISSUE' }),
      ])
    })
  })

  it('a cascade that closes a share without moving its amount issues the invoice too', async () => {
    await reopenedWithVoidedInvoice()
    // The state a direct edit left behind before the owner's decision: nothing to pay, still open.
    const { obligation, row } = await shareOf(SENIOR.id)
    const stored = PAID.toFixed(6)
    await db.update(transactions).set({ amount: stored }).where(eq(transactions.id, row.id))
    await db
      .update(pendingObligations)
      .set({ amount: stored })
      .where(eq(pendingObligations.id, obligation.id))

    await editIncome(SETTLED_INCOME)

    await expectOneCurrentInvoice(PAID)
  })

  it('a closed drop share has no invoice, as after its settle', async () => {
    await reopenedWithVoidedInvoice()

    const result = await editShare({ amount: DROP_PAID }, DROP.id)

    const { row } = await shareOf(DROP.id)
    expect(row.status).toBe('PAID')
    expect(row.invoiceDocumentId).toBeNull()
    expect(await liveInvoices(DROP.id)).toEqual([])
    expect(result).not.toHaveProperty('invoiceReissueIncomplete')
  })

  // ── parallel saves ───────────────────────────────────────────────────────

  describe('parallel saves', () => {
    it('two closing saves sent together run one after the other on the row lock: one invoice', async () => {
      await reopenedWithVoidedInvoice()

      const outcomes = await Promise.all([
        outcomeOf(editShare({ amount: PAID })),
        outcomeOf(editShare({ amount: PAID })),
      ])

      expect(outcomes).toContain(null)
      await expectOneCurrentInvoice(PAID)
    })

    it('a close whose invoice is still uploading while the share is reopened and closed again: one invoice', async () => {
      await reopenedWithVoidedInvoice()
      const upload = s3.holdNextUpload()
      const slowClose = editShare({ amount: PAID })
      await Promise.race([upload.entered, slowClose])
      await editIncome(RAISED_INCOME)
      expect((await shareOf(SENIOR.id)).row.status).toBe('PENDING_PAYMENT')
      await editIncome(SETTLED_INCOME)

      upload.release()
      await slowClose

      await expectOneCurrentInvoice(PAID)
    })

    it('a share reopened while the invoice of its close is uploading does not get that invoice', async () => {
      await reopenedWithVoidedInvoice()
      const upload = s3.holdNextUpload()
      const slowClose = editShare({ amount: PAID })
      await Promise.race([upload.entered, slowClose])
      await editIncome(RAISED_INCOME)
      expect((await shareOf(SENIOR.id)).row.status).toBe('PENDING_PAYMENT')

      upload.release()
      await slowClose
      await expectNoCurrentInvoice()

      await settle(SENIOR.id)
      await expectOneCurrentInvoice(3 * PAID)
    })
  })
})
