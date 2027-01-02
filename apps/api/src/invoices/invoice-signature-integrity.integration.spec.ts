/**
 * task-invoice-signature-integrity — integration spec (AC4, + round-2/3
 * security-review closures: HIGH-1, HIGH-2, MED-1, MED-4, MED-B).
 *
 * Deliberately a REAL-Postgres test, not a mock-heavy unit test: AC4 is
 * about an EXTERNAL divergence — does the public /verify endpoint ever show
 * a live `transactions.amount` as "confirmed" when it no longer matches
 * what the counterparty actually signed. A mocked DB harness would just
 * replay whatever the test told it to return and could never demonstrate
 * that. Real PDF generation + a real (in-memory) S3 fake + a real Postgres
 * connection exercise the ACTUAL SQL (partial unique index, voided-row
 * filtering) this fix depends on.
 *
 * Round 2 (PR #600 security review) added three more real-DB-only proofs
 * to this same file, for the same reason each is here and not in the
 * mocked unit spec:
 *   - HIGH-1: executes the shipped migration FILE (not a re-typed snippet)
 *     to prove its backfill closes the legacy NULL-snapshot fallback gap —
 *     a mocked harness cannot run a .sql file at all.
 *   - MED-1: reproduces the void<->sign race via single-threaded async
 *     interleaving (a one-shot S3-download hook) and proves the OUTCOME
 *     (409, no corruption). CORRECTION (round 3, MED-B): this alone does
 *     NOT prove the `FOR UPDATE` lock itself is contested — see the MED-B
 *     test below, added specifically because this one does not (a prior
 *     round's commit message claimed mutation-tally's 61 `NoCoverage`
 *     entries were "covered by the integration spec" without that
 *     qualification; `.claude/rules/common/mutation-gate-integration-specs.md`
 *     is explicit that `NoCoverage` says nothing about whether a covering
 *     test actually EXERCISES the mutated branch under contention).
 *   - MED-4: calls `listInvoices` directly against the real DB, the one
 *     thing the mocked unit spec structurally cannot check (it synthesises
 *     `signedFlag` itself instead of executing the SQL text).
 *
 * Round 3 (PR #600 security review) added two more:
 *   - HIGH-2: executes the shipped migration file again, this time on a
 *     PAYOUT row — the one case where the backfill's source (`tx.amount`)
 *     and the signed source (the aggregated linked-income sum) structurally
 *     differ; the HIGH-1 test above only exercises SALARY, where they are
 *     the same column by construction and could never have caught this.
 *   - MED-B: races `signInvoice`'s own `FOR UPDATE` select against a void
 *     transaction that is deliberately held open (paused mid-transaction
 *     via a spied `documentsService.softDeleteInternal`) — proves real
 *     Postgres row-lock contention, which MED-1's already-committed-by-the-
 *     time-signInvoice-starts race never did.
 *
 * Round 4 (PR #600 security review) added the AC2-bis tests: HIGH-3 proved
 * a NULL-snapshot PAYOUT row must recompute through
 * `resolvePayoutAggregateAmount` (the aggregated linked-income sum), never
 * fall back to `tx.amount` (the unrelated USDT payable) — with two edge
 * cases the helper refused to resolve: zero linked incomes, and linked
 * incomes spanning more than one currency.
 *
 * Round 5 (PR #600 security review) added HIGH-4 and revised the
 * mixed-currency AC2-bis test:
 *   - HIGH-4: round 4's mixed-currency refusal never reached `verifyInvoice`
 *     at all when the drift was present AT SIGN TIME — `signInvoice`'s `??
 *     tx.amount` fallback swallowed it and silently wrote the unrelated
 *     USDT payable into `amountSnapshot`, the exact defect this file exists
 *     to catch, moved from a read-time bug to a write-time one. The new
 *     HIGH-4 test below proves the fix: mixed currency is counted (the same
 *     blind sum the printed PDF always showed), never refused and never
 *     substituted.
 *   - The mixed-currency AC2-bis test (drift AFTER signing, not at sign
 *     time) is revised in place: it used to assert the round-4 refusal;
 *     round 5 replaced that refusal with a counted-and-flagged result, so
 *     the test now asserts `mixedCurrency: true` instead of a thrown
 *     `ConflictException`. The zero-linked-incomes AC2-bis test is
 *     unchanged — that case is still genuinely unresolvable (no aggregate
 *     to compute at all), not a currency-quality concern, so it still
 *     refuses.
 *   - MED-F: the new HIGH-4 test's second linked-income row is DROP_INCOME
 *     (this file had none before) — closes a compensating-control gap on
 *     `resolvePayoutAggregateAmount`'s `inArray([...])` mutation
 *     suppression (see that test's own comment).
 *
 * DB-SKIP-GUARD: describe.skipIf(!hasDatabaseUrl()) — reports SKIPPED (not
 * silently-passed with zero assertions) when DATABASE_URL is unset. A
 * DATABASE_URL that is set but unreachable throws in beforeAll (FAILED).
 *
 * Run explicitly (per task-file environment rules):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:<scratch-port>/<scratch-db> \
 *     pnpm --filter @crm/api exec vitest run invoice-signature-integrity.integration.spec
 *
 * Fixtures are created directly in beforeAll (own users + own transactions,
 * random UUIDs) and cleaned up in afterAll — no dependency on any global
 * seed data.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ConfigService } from '@nestjs/config'
import type { FastifyRequest } from 'fastify'
import type { SessionUser } from '@crm/shared'
import type { Env } from '../config/env'
import type { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import {
  documents,
  invoiceSignatures,
  payoutRequests,
  transactions,
  users,
} from '../database/schema'
import { InvoicesService } from './invoices.service'
import { InvoicePdfService } from './invoice-pdf.service'
import { PdfGenerationService } from '../common/pdf/pdf-generation.service'
import { DocumentsService } from '../documents/documents.service'
import type { S3Service } from '../documents/s3.service'
import type { CompressionService } from '../documents/compression.service'
import type { HrAccessService } from '../common/hr-access.service'
import { NotificationsService } from '../notifications/notifications.service'
import { makeTelemetryErrorsStub } from '../telemetry/__test-helpers__/telemetry-errors-stub'
import { hasDatabaseUrl } from '../test/require-real-db'
import { resolveTransactionDate } from '../finance/transaction-date.util'
import { withPeriodMonth } from '../finance/period-month.util'

/** In-memory S3 fake — no real bucket needed for this spec. */
class FakeS3Service {
  readonly store = new Map<string, Buffer>()
  /**
   * MED-1 race test hook (security-review round 2, PR #600). When set,
   * awaited ONCE inside `getObject` right before it returns — `signInvoice`
   * has read the COMPANY signature/document by then and has not written its
   * own COUNTERPARTY row yet, so it is
   * where a test can inject a concurrent `voidAndReissueInvoiceForAmountEdit`
   * to land "mid-flight" without any real threads. One-shot: cleared before
   * the hook body runs, so a nested/second `getObject` call inside the
   * injected work (e.g. the reissue's own auto-sign PDF round-trip) never
   * re-triggers it.
   */
  onGetObject: (() => Promise<void>) | null = null
  upload(key: string, body: Buffer): Promise<void> {
    this.store.set(key, body)
    return Promise.resolve()
  }
  async getObject(key: string): Promise<Buffer> {
    const buf = this.store.get(key)
    if (!buf) return Promise.reject(new Error(`FakeS3Service: no object at ${key}`))
    if (this.onGetObject) {
      const hook = this.onGetObject
      this.onGetObject = null
      await hook()
    }
    return buf
  }
  delete(key: string): Promise<void> {
    this.store.delete(key)
    return Promise.resolve()
  }
}

const TAG = 'invsig-integrity'

const sessionOf = (row: {
  id: string
  role: SessionUser['role']
  displayName: string
}): SessionUser => ({
  id: row.id,
  role: row.role,
  displayName: row.displayName,
  email: `${row.id}@x.test`,
  avatarUrl: null,
  locale: 'uk',
  seniorSharePercent: 26,
  legalFullName: null,
})

const fakeReq = (ip: string) =>
  ({ ip, headers: { 'user-agent': 'vitest-invsig' } }) as unknown as FastifyRequest

describe.skipIf(!hasDatabaseUrl())(
  'task-invoice-signature-integrity — AC4 real-DB integration',
  () => {
    let pool: Pool
    let db: ReturnType<typeof drizzle<typeof schema>>
    let invoices: InvoicesService
    let fakeS3: FakeS3Service
    let documentsService: DocumentsService
    let invoicePdf: InvoicePdfService

    const ADMIN_ID = randomUUID()
    const JUNIOR_ID = randomUUID() // SALARY counterparty — the AC2-bis leaf case
    const SENIOR_ID = randomUUID() // PAYOUT counterparty — HIGH-2 regression (aggregated income snapshot, structurally != tx.amount)

    beforeAll(async () => {
      pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
      try {
        await pool.query('SELECT 1')
      } catch {
        throw new Error(
          '[invoice-signature-integrity] FAILED — no DB reachable at DATABASE_URL (expected in CI unit job; run explicitly against a scratch DB per live-db-access.md)',
        )
      }
      db = drizzle(pool, { schema })

      await db
        .insert(users)
        .values([
          {
            id: ADMIN_ID,
            email: `${TAG}-admin@x.test`,
            displayName: 'Admin',
            role: 'ADMIN',
            createdAt: new Date('2020-01-01T00:00:00Z'),
          },
          {
            id: JUNIOR_ID,
            email: `${TAG}-junior@x.test`,
            displayName: 'Junior',
            role: 'JUNIOR',
          },
          {
            id: SENIOR_ID,
            email: `${TAG}-senior@x.test`,
            displayName: 'Senior',
            role: 'SENIOR',
          },
        ])
        .onConflictDoNothing()

      const dbService = { db } as unknown as DatabaseService
      const pdfGen = new PdfGenerationService()
      invoicePdf = new InvoicePdfService(pdfGen)
      const fakeS3Impl = new FakeS3Service()
      fakeS3 = fakeS3Impl
      documentsService = new DocumentsService(
        dbService,
        fakeS3Impl as unknown as S3Service,
        {} as unknown as CompressionService,
        {} as unknown as HrAccessService,
      )
      const notifications = new NotificationsService(dbService, makeTelemetryErrorsStub())
      const fakeConfig = {
        get: () => 'https://verify.test',
      } as unknown as ConfigService<Env, true>

      invoices = new InvoicesService(
        dbService,
        invoicePdf,
        documentsService,
        fakeS3Impl as unknown as S3Service,
        notifications,
        fakeConfig,
      )
    }, 60_000)

    afterAll(async () => {
      const txIds = await db
        .select({ id: transactions.id })
        .from(transactions)
        .where(eq(transactions.createdBy, ADMIN_ID))
      const ids = txIds.map((r) => r.id)
      if (ids.length > 0) {
        await db.delete(invoiceSignatures).where(inArray(invoiceSignatures.transactionId, ids))
        await db.delete(documents).where(inArray(documents.ownerId, [JUNIOR_ID, SENIOR_ID]))
        await db.delete(transactions).where(inArray(transactions.id, ids))
      }
      // payoutRequests rows cascade-delete via seniorId's `onDelete: 'cascade'`
      // FK when SENIOR_ID is removed below — no separate delete needed.
      await db.delete(users).where(inArray(users.id, [ADMIN_ID, JUNIOR_ID, SENIOR_ID]))
      await pool.end()
    }, 30_000)

    /**
     * AC4 core scenario, and AC2-bis closed in the same flow (SALARY is
     * exactly the leaf type AC2-bis identifies as never re-transitioning to
     * PAID on its own — see `reissueInvoiceIfStillPaid`'s doc comment).
     */
    it('void + reissue: a signed SALARY invoice survives an amount edit as a FRESH invoice with the NEW amount; old signatures do not carry over; verify never confirms the stale live amount', async () => {
      const txId = randomUUID()
      await db.insert(transactions).values(
        withPeriodMonth({
          id: txId,
          type: 'SALARY',
          status: 'PAID',
          amount: '1000',
          currency: 'USD',
          receiverId: JUNIOR_ID,
          createdBy: ADMIN_ID,
          txDate: resolveTransactionDate(null),
        }),
      )

      // ---- 1. Auto-create (COMPANY signs) + counterparty signs ----
      await invoices.autoCreateForSalary(txId)
      const signed = await invoices.signInvoice(
        sessionOf({ id: JUNIOR_ID, role: 'JUNIOR', displayName: 'Junior' }),
        txId,
        fakeReq('203.0.113.10'),
      )
      expect(signed.status).toBe('SIGNED')

      const beforeVerify = await invoices.verifyInvoice(txId)
      expect(beforeVerify.status).toBe('SIGNED')
      expect(beforeVerify.amount).toBe('1000.000000')

      const oldCounterpartySig = await db
        .select()
        .from(invoiceSignatures)
        .where(eq(invoiceSignatures.transactionId, txId))
      const oldActiveCount = oldCounterpartySig.filter((s) => s.voidedAt === null).length
      expect(oldActiveCount).toBe(2) // COMPANY + COUNTERPARTY, both active

      // ---- 2. AC2-bis gap, demonstrated directly: void ALONE leaves a
      // still-PAID SALARY row invoice-less, because nothing else will ever
      // re-trigger autoCreate* for it (no cascade, no re-transition). ----
      const voidResult = await invoices.voidInvoiceForAmountEdit(txId, ADMIN_ID)
      expect(voidResult).toEqual({ hadInvoice: true, wasSigned: true })

      const [afterVoidOnly] = await db.select().from(transactions).where(eq(transactions.id, txId))
      expect(afterVoidOnly!.invoiceDocumentId).toBeNull()
      expect(afterVoidOnly!.status).toBe('PAID') // still PAID — the gap PM flagged

      // Public verify must be honest: no document, no confirmation of
      // ANY amount — not the old one, not a live one.
      // i18n stage 4 Task 2: apiError() throws a base HttpException, not a
      // NotFoundException instance — assert on the code (lesson 14).
      await expect(invoices.verifyInvoice(txId)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'INVOICE_NOT_GENERATED_YET' }),
      })

      // ---- 3. Simulate task-3's amount edit landing on the now-voided row
      // (any means — direct SQL here, exactly per AC4's "external
      // divergence" framing: this test does not care HOW the amount
      // changed) ----
      await db.update(transactions).set({ amount: '1500' }).where(eq(transactions.id, txId))

      // ---- 4. AC2-bis fix: reissue closes the gap — SALARY is still PAID,
      // so a fresh invoice is generated immediately, with the NEW amount ----
      await invoices.reissueInvoiceIfStillPaid(txId)
      const [afterReissue] = await db.select().from(transactions).where(eq(transactions.id, txId))
      expect(afterReissue!.invoiceDocumentId).not.toBeNull()
      expect(afterReissue!.invoiceDocumentId).not.toBe(afterVoidOnly!.invoiceDocumentId)

      // The freshly-reissued invoice is COMPANY-signed only — NOT
      // COUNTERPARTY-signed. The OLD counterparty signature must not have
      // carried over (it is a HISTORICAL fact about the VOIDED invoice).
      const notYetSigned = await invoices.getInvoice(
        sessionOf({ id: ADMIN_ID, role: 'ADMIN', displayName: 'Admin' }),
        txId,
      )
      expect(notYetSigned.status).toBe('PENDING')
      expect(notYetSigned.amount).toBe('1500.000000')

      await expect(invoices.verifyInvoice(txId)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'INVOICE_NOT_FOUND' }),
      })

      // security-review round 2 (PR #600, MED-4): listInvoices' status
      // filter is computed via a `voided_at IS NULL`-scoped EXISTS on
      // `invoice_signatures` — unit-tested only against a MOCKED Drizzle
      // layer that never executes the SQL text (invoices.service.spec.ts),
      // so this real-DB assertion is the only thing that can catch the
      // clause being dropped: the freshly-reissued (still-unsigned)
      // invoice must show up as PENDING, and must NOT show up under the
      // SIGNED filter — a stale VOIDED COUNTERPARTY row from the prior
      // invoice generation must not leak forward and report "already
      // signed" for a document nobody has seen yet.
      const pendingList = await invoices.listInvoices(
        sessionOf({ id: ADMIN_ID, role: 'ADMIN', displayName: 'Admin' }),
        { status: 'PENDING' },
      )
      expect(pendingList.some((i) => i.transactionId === txId)).toBe(true)

      const signedList = await invoices.listInvoices(
        sessionOf({ id: ADMIN_ID, role: 'ADMIN', displayName: 'Admin' }),
        { status: 'SIGNED' },
      )
      expect(signedList.some((i) => i.transactionId === txId)).toBe(false)

      // ---- 5. Counterparty re-signs the FRESH invoice — this must
      // succeed (the partial unique index scopes uniqueness to ACTIVE
      // rows only, so a second, unrelated COUNTERPARTY row for the same
      // transaction+role does not collide with the voided one) ----
      const resigned = await invoices.signInvoice(
        sessionOf({ id: JUNIOR_ID, role: 'JUNIOR', displayName: 'Junior' }),
        txId,
        fakeReq('203.0.113.20'),
      )
      expect(resigned.status).toBe('SIGNED')

      // MED-4, round-trip: now that the FRESH invoice is actually signed,
      // listInvoices' SIGNED filter must flip to true for it — closes the
      // loop so the PENDING-side assertion above cannot pass merely by
      // coincidence (e.g. an always-false EXISTS would satisfy BOTH
      // "PENDING contains it" and "SIGNED excludes it" without this).
      const signedListAfterResign = await invoices.listInvoices(
        sessionOf({ id: ADMIN_ID, role: 'ADMIN', displayName: 'Admin' }),
        { status: 'SIGNED' },
      )
      expect(signedListAfterResign.some((i) => i.transactionId === txId)).toBe(true)

      const afterVerify = await invoices.verifyInvoice(txId)
      expect(afterVerify.status).toBe('SIGNED')
      // AC4 core assertion: verify shows the NEW, freshly-signed amount —
      // not because it trusts the live column, but because that IS what
      // this second signature actually attests to.
      expect(afterVerify.amount).toBe('1500.000000')

      // ---- 6. Old (voided) COUNTERPARTY row is still in the DB
      // (audit trail, AC2), but is no longer "the" signature — the new one
      // has a different id and a fresh, un-voided row. ----
      const allSigRows = await db
        .select()
        .from(invoiceSignatures)
        .where(eq(invoiceSignatures.transactionId, txId))
      const voidedRows = allSigRows.filter((s) => s.voidedAt !== null)
      const activeRows = allSigRows.filter((s) => s.voidedAt === null)
      expect(voidedRows.length).toBe(2) // old COMPANY + old COUNTERPARTY
      expect(activeRows.length).toBe(2) // new COMPANY + new COUNTERPARTY
      const activeCounterparty = activeRows.find((s) => s.signerRole === 'COUNTERPARTY')
      expect(activeCounterparty?.amountSnapshot).toBe('1500.000000')
    }, 30_000)

    /**
     * AC3, isolated: even when SOMETHING bypasses the AC2 void path
     * entirely (a bug, a future feature, a manual data fix — exactly the
     * "external divergence, not internal consistency" framing of AC4) and
     * mutates `transactions.amount` on an already-signed row directly, the
     * public verify endpoint must still never surface that live value as
     * "confirmed". This is what makes AC3 true "independent of the AC2
     * choice" — it does not rely on void having been called at all.
     */
    it('AC3 backstop: verify keeps returning the signed snapshot even if a write bypasses the AC2 void path entirely', async () => {
      const txId = randomUUID()
      await db.insert(transactions).values(
        withPeriodMonth({
          id: txId,
          type: 'SALARY',
          status: 'PAID',
          amount: '800',
          currency: 'USD',
          receiverId: JUNIOR_ID,
          createdBy: ADMIN_ID,
          txDate: resolveTransactionDate(null),
        }),
      )

      await invoices.autoCreateForSalary(txId)
      await invoices.signInvoice(
        sessionOf({ id: JUNIOR_ID, role: 'JUNIOR', displayName: 'Junior' }),
        txId,
        fakeReq('203.0.113.30'),
      )

      // Bypass AC2 entirely — raw write, no void call. This is the exact
      // "printed copy says 8000, live says 10000" scenario from the task
      // brief, engineered directly at the DB layer.
      await db.update(transactions).set({ amount: '10000' }).where(eq(transactions.id, txId))

      const verify = await invoices.verifyInvoice(txId)
      // MUST still be the signed amount (800), never the tampered live one.
      expect(verify.amount).toBe('800.000000')
      expect(verify.amount).not.toBe('10000.000000')
    }, 30_000)

    /**
     * HIGH-1 (security-review round 2, PR #600). The migration's DDL adds
     * `amount_snapshot` with NO backfill on its own — every row that was
     * ALREADY an active COUNTERPARTY signature when it first ran would keep
     * `amount_snapshot IS NULL` forever, and `verifyInvoice`'s legacy
     * fallback (`?? tx.amount`) would keep surfacing the LIVE amount for
     * exactly those rows — the one thing AC3 requires it never do
     * "independent of the AC2 choice". This reads and executes the ACTUAL
     * migration file that ships in this PR (never a hand-copied snippet) so
     * a future edit to the backfill's WHERE clause is caught here too.
     */
    it('HIGH-1: the migration file backfills a legacy NULL-snapshot row from live tx.amount, closing the fallback gap for a LATER divergence', async () => {
      const txId = randomUUID()
      await db.insert(transactions).values(
        withPeriodMonth({
          id: txId,
          type: 'SALARY',
          status: 'PAID',
          amount: '1000',
          currency: 'USD',
          receiverId: JUNIOR_ID,
          createdBy: ADMIN_ID,
          txDate: resolveTransactionDate(null),
        }),
      )

      await invoices.autoCreateForSalary(txId)
      await invoices.signInvoice(
        sessionOf({ id: JUNIOR_ID, role: 'JUNIOR', displayName: 'Junior' }),
        txId,
        fakeReq('203.0.113.40'),
      )

      // Simulate a LEGACY row — signed before the snapshot mechanism
      // existed (or before MED-3's same-INSERT write) — by forcing the
      // just-written snapshot back to NULL directly at the DB layer. This
      // is the ONLY way to produce that state today: MED-3 makes it
      // structurally impossible via the service layer going forward.
      await db
        .update(invoiceSignatures)
        .set({ amountSnapshot: null, currencySnapshot: null })
        .where(
          and(
            eq(invoiceSignatures.transactionId, txId),
            eq(invoiceSignatures.signerRole, 'COUNTERPARTY'),
          ),
        )

      // Before the backfill: verify falls back to the live amount — still
      // HONEST at this exact instant, because nothing has diverged yet
      // (this is the pre-migration invariant the fallback's own comment,
      // and the backfill's safety argument, both rely on).
      const beforeBackfill = await invoices.verifyInvoice(txId)
      expect(beforeBackfill.amount).toBe('1000.000000')

      // Execute the REAL migration file end-to-end (idempotent DDL +
      // backfill) against this real Postgres connection.
      const migrationSql = readFileSync(
        join(__dirname, '../../drizzle/manual/2026-08-22_invoice_signature_void_and_snapshot.sql'),
        'utf-8',
      )
      await pool.query(migrationSql)

      const [backfilled] = await db
        .select()
        .from(invoiceSignatures)
        .where(
          and(
            eq(invoiceSignatures.transactionId, txId),
            eq(invoiceSignatures.signerRole, 'COUNTERPARTY'),
          ),
        )
      expect(backfilled!.amountSnapshot).toBe('1000.000000')
      expect(backfilled!.currencySnapshot).toBe('USD')

      // THE actual HIGH-1 scenario: a live amount edit lands on the
      // transaction AFTER the backfill ran. The backstop must now hold for
      // this legacy-but-backfilled row exactly as it does for a
      // freshly-signed one — this is what was impossible before the fix
      // (the fallback would have leaked '9999' here).
      await db.update(transactions).set({ amount: '9999' }).where(eq(transactions.id, txId))

      const afterBackfill = await invoices.verifyInvoice(txId)
      expect(afterBackfill.amount).toBe('1000.000000')
      expect(afterBackfill.amount).not.toBe('9999.000000')
    }, 30_000)

    /**
     * HIGH-2 (security-review round 3, PR #600). The HIGH-1 test above only
     * exercises SALARY, where the backfill source (`tx.amount`) and the
     * signed source (also `tx.amount`, via `InvoicesService.signInvoice`'s
     * non-PAYOUT branch) are the SAME column by construction — that test
     * could not have caught a backfill that reads the wrong source, because
     * for SALARY there IS no wrong source to pick. PAYOUT is the one type
     * where they diverge: `signInvoice`'s BIZ-05 branch snapshots the
     * AGGREGATED linked-income sum, never the live `tx.amount` (the USDT
     * payable — a different number, in a different currency, by
     * construction). This proves, against the ACTUAL shipped migration
     * file: (a) a PAYOUT COUNTERPARTY row is left NULL rather than
     * backfilled with the wrong number, and (b) the migration's own
     * fail-loud verify block does not RAISE EXCEPTION on that intentional
     * gap (it would abort Step 2af of `.github/workflows/deploy.yml` on
     * prod if it did).
     */
    it('HIGH-2: the migration file does NOT backfill a legacy PAYOUT COUNTERPARTY row from tx.amount (structurally the wrong number/currency) — and its verify block does not RAISE EXCEPTION on that gap', async () => {
      const payoutRequestId = randomUUID()
      // incomeAmount (1000 USD, what was actually signed via the aggregated
      // linked-income sum) deliberately differs from payableAmount (740
      // USDT, what `transactions.amount` holds on the PAYOUT row) — mirrors
      // the real BIZ-05 divergence: payable = income * (1 - share%), plus a
      // currency change (USD -> USDT).
      await db.insert(payoutRequests).values({
        id: payoutRequestId,
        seniorId: SENIOR_ID,
        incomeAmount: '1000',
        payableAmount: '740',
        contractAddress: `0x${'1'.repeat(40)}`,
        status: 'PAID',
      })

      const incomeTxId = randomUUID()
      await db.insert(transactions).values(
        withPeriodMonth({
          id: incomeTxId,
          type: 'SENIOR_INCOME',
          status: 'PAID',
          amount: '1000',
          currency: 'USD',
          receiverId: SENIOR_ID,
          payoutRequestId,
          createdBy: ADMIN_ID,
          txDate: resolveTransactionDate(null),
        }),
      )

      const payoutTxId = randomUUID()
      await db.insert(transactions).values(
        withPeriodMonth({
          id: payoutTxId,
          type: 'PAYOUT',
          status: 'PAID',
          // BIZ-05: the USDT payable — intentionally NOT the 1000 signed above.
          amount: '740',
          currency: 'USDT',
          senderId: SENIOR_ID,
          payoutRequestId,
          createdBy: ADMIN_ID,
          txDate: resolveTransactionDate(null),
        }),
      )

      await invoices.autoCreateForPayout(payoutTxId)
      const signResult = await invoices.signInvoice(
        sessionOf({ id: SENIOR_ID, role: 'SENIOR', displayName: 'Senior' }),
        payoutTxId,
        fakeReq('203.0.113.60'),
      )
      // The signer is answered with the amount of the document just signed, not with the payable.
      expect(signResult).toMatchObject({ amount: '1000.000000', currency: 'USD', status: 'SIGNED' })

      // Confirm signInvoice actually wrote the AGGREGATED income amount
      // (1000), never the live tx.amount (740) — the BIZ-05 invariant HIGH-2
      // depends on. If this ever fails, the rest of this test is moot.
      const [signedRow] = await db
        .select()
        .from(invoiceSignatures)
        .where(
          and(
            eq(invoiceSignatures.transactionId, payoutTxId),
            eq(invoiceSignatures.signerRole, 'COUNTERPARTY'),
          ),
        )
      expect(signedRow!.amountSnapshot).toBe('1000.000000')
      expect(signedRow!.currencySnapshot).toBe('USD')

      // Simulate a LEGACY PAYOUT row — signed before this migration (or
      // MED-3's same-INSERT write) existed — same technique as the HIGH-1
      // test above.
      await db
        .update(invoiceSignatures)
        .set({ amountSnapshot: null, currencySnapshot: null })
        .where(
          and(
            eq(invoiceSignatures.transactionId, payoutTxId),
            eq(invoiceSignatures.signerRole, 'COUNTERPARTY'),
          ),
        )

      // Execute the REAL migration file end-to-end. Must NOT throw — a
      // verify block that still counted PAYOUT rows would RAISE EXCEPTION
      // here, exactly as it would on prod (Step 2af).
      // LOW-2 (security-review round 4, PR #600): `.resolves.not.toThrow()`
      // on a non-function short-circuits to "the promise settled" — it does
      // not actually assert anything useful beyond that. A plain `await`
      // makes an unexpected rejection fail this test loudly instead.
      const migrationSql = readFileSync(
        join(__dirname, '../../drizzle/manual/2026-08-22_invoice_signature_void_and_snapshot.sql'),
        'utf-8',
      )
      await pool.query(migrationSql)

      // Core HIGH-2 assertion: the backfill must NOT have touched this row.
      // Backfilling it would have written '740.000000'/'USDT' (the wrong,
      // never-signed number) and made that indistinguishable from a real
      // signature forever.
      const [afterMigration] = await db
        .select()
        .from(invoiceSignatures)
        .where(
          and(
            eq(invoiceSignatures.transactionId, payoutTxId),
            eq(invoiceSignatures.signerRole, 'COUNTERPARTY'),
          ),
        )
      expect(afterMigration!.amountSnapshot).toBeNull()
      expect(afterMigration!.currencySnapshot).toBeNull()

      // HIGH-3 (security-review round 4, PR #600): this is the core
      // assertion this whole test exists to make now. Round 3 left this
      // exact scenario asserting the OLD, WRONG behavior right here (see
      // git blame) — "verifyInvoice must still return exactly what it
      // always returned for this row (no user-visible regression) — the
      // live tx.amount fallback" — and that comment was the false
      // obligation HIGH-3 identified: it locked in an external-facing
      // discrepancy (signed 1000.000000 USD, verify answered
      // 740.000000 USDT — a synced-in-time, not merely internally
      // consistent, contradiction on the SAME printed document) as if it
      // were a requirement. verifyInvoice must now recompute the aggregate
      // from the still-live linked-income rows (the same
      // 1000/USD `signInvoice` actually signed above), not fall back to
      // the PAYOUT row's own `tx.amount` (740/USDT, the unrelated USDT
      // payable — BIZ-05).
      const verify = await invoices.verifyInvoice(payoutTxId)
      expect(verify.amount).toBe('1000.000000')
      expect(verify.currency).toBe('USD')
    }, 30_000)

    /**
     * HIGH-4 (security-review round 5, PR #600): the core scenario the
     * finding is about — mixed currency present AT SIGN TIME (not drifted
     * in afterward, see the AC2-bis test below for that separate case).
     * Round 4 made `resolvePayoutAggregateAmount` REFUSE (return `null`)
     * for this exact input; round 3's `signInvoice` swallowed that refusal
     * via `payoutAggregatedAmount ?? tx.amount` and silently wrote the
     * UNRELATED USDT payable into `amountSnapshot` instead — a COMPANY
     * signs a blind-sum PDF, the counterparty signs THAT SAME PDF, and the
     * snapshot records a different number nobody actually signed. This
     * proves the fix: mixed currency is COUNTED (the same blind sum
     * `autoCreateForPayout` prints), never refused and never substituted —
     * `amountSnapshot` matches the printed aggregate, not `tx.amount`.
     */
    it('HIGH-4: signInvoice never substitutes tx.amount for a mixed-currency PAYOUT batch — the snapshot equals the printed blind sum, not the unrelated USDT payable', async () => {
      const payoutRequestId = randomUUID()
      await db.insert(payoutRequests).values({
        id: payoutRequestId,
        seniorId: SENIOR_ID,
        incomeAmount: '1500',
        payableAmount: '740',
        contractAddress: `0x${'4'.repeat(40)}`,
        status: 'PAID',
      })

      // Two linked incomes in DIFFERENT currencies, present from the
      // START — mixed currency is an intentionally SUPPORTED
      // configuration (transactions.service.ts's mixed-currency PAYOUT
      // guard was removed as a bug fix, not tightened), not an edge case.
      // Explicit `createdAt` a day apart pins the deterministic `ORDER BY`
      // this round's fix depends on: USD is the earliest row, so it is the
      // currency the aggregate settles on.
      //
      // security-review round 5 (PR #600, MED-F): the second row is
      // DROP_INCOME, not another SENIOR_INCOME — this file had ZERO
      // DROP_INCOME fixtures before this test, so a mutant narrowing
      // `resolvePayoutAggregateAmount`'s `inArray(...,
      // ['SENIOR_INCOME', 'DROP_INCOME'])` down to `['SENIOR_INCOME']`
      // alone was invisible to both the mocked unit harness AND this
      // integration spec at once (DROP payouts issue PAYOUT invoices the
      // same way SENIOR payouts do — `transactions.service.ts:759`). With
      // the mutant, this row would be silently excluded and the aggregate
      // would settle on `1000.000000`/`USD` instead of the asserted
      // `1500.000000` — the suppression below finally has a real
      // compensating control.
      const incomeUsdTxId = randomUUID()
      await db.insert(transactions).values(
        withPeriodMonth({
          id: incomeUsdTxId,
          type: 'SENIOR_INCOME',
          status: 'PAID',
          amount: '1000',
          currency: 'USD',
          receiverId: SENIOR_ID,
          payoutRequestId,
          createdBy: ADMIN_ID,
          createdAt: new Date('2026-08-01T00:00:00Z'),
          txDate: resolveTransactionDate(null, new Date('2026-08-01T00:00:00Z')),
        }),
      )
      const incomeDropTxId = randomUUID()
      await db.insert(transactions).values(
        withPeriodMonth({
          id: incomeDropTxId,
          type: 'DROP_INCOME',
          status: 'PAID',
          amount: '500',
          currency: 'EUR',
          receiverId: SENIOR_ID,
          payoutRequestId,
          createdBy: ADMIN_ID,
          createdAt: new Date('2026-08-02T00:00:00Z'),
          txDate: resolveTransactionDate(null, new Date('2026-08-02T00:00:00Z')),
        }),
      )

      const payoutTxId = randomUUID()
      await db.insert(transactions).values(
        withPeriodMonth({
          id: payoutTxId,
          type: 'PAYOUT',
          status: 'PAID',
          // The USDT payable — deliberately UNRELATED to the aggregate
          // below. Pre-round-5, this is exactly the number the `??
          // tx.amount` fallback smuggled into the snapshot for this input.
          amount: '740',
          currency: 'USDT',
          senderId: SENIOR_ID,
          payoutRequestId,
          createdBy: ADMIN_ID,
          txDate: resolveTransactionDate(null),
        }),
      )

      await invoices.autoCreateForPayout(payoutTxId)
      await invoices.signInvoice(
        sessionOf({ id: SENIOR_ID, role: 'SENIOR', displayName: 'Senior' }),
        payoutTxId,
        fakeReq('203.0.113.70'),
      )

      const [signedRow] = await db
        .select()
        .from(invoiceSignatures)
        .where(
          and(
            eq(invoiceSignatures.transactionId, payoutTxId),
            eq(invoiceSignatures.signerRole, 'COUNTERPARTY'),
          ),
        )
      // Core HIGH-4 assertion: the snapshot is the blind sum ACTUALLY
      // printed (1000 + 500 = 1500, numeric(18,6) formatted), currency
      // from the earliest-created linked income (USD) — never the
      // unrelated USDT payable the pre-round-5 fallback used to smuggle
      // in.
      expect(signedRow!.amountSnapshot).toBe('1500.000000')
      expect(signedRow!.currencySnapshot).toBe('USD')
      expect(signedRow!.amountSnapshot).not.toBe('740.000000')
      expect(signedRow!.currencySnapshot).not.toBe('USDT')

      // verifyInvoice (the public QR target) must confirm exactly that
      // same number — "paper == snapshot == QR", the invariant this whole
      // file protects. round 5 also removed the 409 that a mixed-currency
      // NULL-snapshot PAYOUT row used to hit here — irrelevant to THIS
      // scenario (the snapshot is populated at sign time either way), but
      // asserted anyway as the end-to-end proof of the fix.
      const verify = await invoices.verifyInvoice(payoutTxId)
      expect(verify.amount).toBe('1500.000000')
      expect(verify.currency).toBe('USD')
      // security-review round 6 (PR #600, MED-G): snapshot present — the
      // recompute branch never runs, so this response never actually
      // inspected the linked incomes. `false` here used to assert
      // "confirmed not mixed" for exactly this 1000 USD + 500 EUR batch —
      // an affirmative lie about the one case the flag exists to catch.
      // `null` ("not determined on this path") is the honest answer.
      expect(verify.mixedCurrency).toBe(null)
    }, 30_000)

    /**
     * HIGH-3 edge case, AC2-bis (round 4, security-review, PR #600) —
     * REVISED round 5 (HIGH-4). `resolvePayoutAggregateAmount`'s round-4
     * version refused (returned `null`) whenever the linked incomes spanned
     * more than one currency; this test originally proved that refusal by
     * drifting a NULL-snapshot legacy PAYOUT row into mixed currency AFTER
     * it was signed. Round 5 found that refusal was the wrong lever (see
     * the HIGH-4 test above, and `resolvePayoutAggregateAmount`'s doc
     * comment): mixed currency is a supported configuration, and a
     * counterparty holding a validly signed act is entitled to see the
     * confirmed amount, not a 409. The helper now COUNTS the blind sum
     * (same arithmetic this test always exercised — the PRE-round-4 inline
     * version had no `ORDER BY`, i.e. was non-deterministic; round 4 pinned
     * that down, round 5 kept the ordering fix and dropped only the
     * refusal) and raises `mixedCurrency: true` instead of throwing.
     */
    it('AC2-bis / HIGH-4: verifyInvoice recomputes and confirms the blind sum for a NULL-snapshot legacy PAYOUT row whose linked incomes have since drifted into more than one currency, flagging mixedCurrency instead of refusing', async () => {
      const payoutRequestId = randomUUID()
      await db.insert(payoutRequests).values({
        id: payoutRequestId,
        seniorId: SENIOR_ID,
        incomeAmount: '1000',
        payableAmount: '740',
        contractAddress: `0x${'2'.repeat(40)}`,
        status: 'PAID',
      })

      const incomeTxId = randomUUID()
      await db.insert(transactions).values(
        withPeriodMonth({
          id: incomeTxId,
          type: 'SENIOR_INCOME',
          status: 'PAID',
          amount: '1000',
          currency: 'USD',
          receiverId: SENIOR_ID,
          payoutRequestId,
          createdBy: ADMIN_ID,
          txDate: resolveTransactionDate(null),
        }),
      )

      const payoutTxId = randomUUID()
      await db.insert(transactions).values(
        withPeriodMonth({
          id: payoutTxId,
          type: 'PAYOUT',
          status: 'PAID',
          amount: '740',
          currency: 'USDT',
          senderId: SENIOR_ID,
          payoutRequestId,
          createdBy: ADMIN_ID,
          txDate: resolveTransactionDate(null),
        }),
      )

      // Sign honestly FIRST, while there is exactly one linked-income
      // currency. The currency drift below happens AFTER signing,
      // mirroring how a real legacy row would age.
      await invoices.autoCreateForPayout(payoutTxId)
      await invoices.signInvoice(
        sessionOf({ id: SENIOR_ID, role: 'SENIOR', displayName: 'Senior' }),
        payoutTxId,
        fakeReq('203.0.113.61'),
      )

      // Simulate a LEGACY row (same technique as HIGH-1/HIGH-2 above).
      await db
        .update(invoiceSignatures)
        .set({ amountSnapshot: null, currencySnapshot: null })
        .where(
          and(
            eq(invoiceSignatures.transactionId, payoutTxId),
            eq(invoiceSignatures.signerRole, 'COUNTERPARTY'),
          ),
        )

      // Currency drift: a SECOND linked income for the SAME payoutRequestId
      // shows up in a DIFFERENT currency, inserted strictly AFTER the first
      // (defaultNow() ordering) — `resolvePayoutAggregateAmount`'s
      // deterministic `ORDER BY createdAt ASC` settles on USD (the first
      // row) as the aggregate's currency.
      const secondIncomeTxId = randomUUID()
      await db.insert(transactions).values(
        withPeriodMonth({
          id: secondIncomeTxId,
          type: 'SENIOR_INCOME',
          status: 'PAID',
          amount: '500',
          currency: 'EUR',
          receiverId: SENIOR_ID,
          payoutRequestId,
          createdBy: ADMIN_ID,
          txDate: resolveTransactionDate(null),
        }),
      )

      // security-review round 5 (PR #600, HIGH-4): no longer refuses — the
      // counterparty sees the blind sum (1000 + 500 = 1500), flagged as
      // mixed currency, never a 409 for a validly signed act.
      const verify = await invoices.verifyInvoice(payoutTxId)
      expect(verify.amount).toBe('1500.000000')
      expect(verify.currency).toBe('USD')
      expect(verify.mixedCurrency).toBe(true)

      // Cleanup — this row is NOT covered by afterAll's createdBy filter for
      // `payoutTxId`/`incomeTxId` (both created here), but IS its own row
      // with the same createdBy, so it is in fact covered. Left explicit
      // for a future reader who moves this fixture out of `createdBy:
      // ADMIN_ID` scope.
    }, 30_000)

    /**
     * HIGH-3 edge case, AC2-bis (round 4, security-review, PR #600): the
     * "zero linked incomes" case — `resolvePayoutAggregateAmount` returns
     * `null` immediately (`linkedIncomes.length === 0`), same as the
     * mixed-currency case above, and for the same reason: nothing here to
     * honestly reconstruct. Modelled as the income row being soft-deleted
     * AFTER the PAYOUT invoice was signed (a correction reversing the
     * income), which is exactly how `nonDeletedTransactions` stops counting
     * a row without physically removing history.
     */
    it('AC2-bis: verifyInvoice refuses to confirm an amount for a NULL-snapshot PAYOUT row with zero (still-live) linked incomes, instead of falling back to the unrelated tx.amount', async () => {
      const payoutRequestId = randomUUID()
      await db.insert(payoutRequests).values({
        id: payoutRequestId,
        seniorId: SENIOR_ID,
        incomeAmount: '1000',
        payableAmount: '740',
        contractAddress: `0x${'3'.repeat(40)}`,
        status: 'PAID',
      })

      const incomeTxId = randomUUID()
      await db.insert(transactions).values(
        withPeriodMonth({
          id: incomeTxId,
          type: 'SENIOR_INCOME',
          status: 'PAID',
          amount: '1000',
          currency: 'USD',
          receiverId: SENIOR_ID,
          payoutRequestId,
          createdBy: ADMIN_ID,
          txDate: resolveTransactionDate(null),
        }),
      )

      const payoutTxId = randomUUID()
      await db.insert(transactions).values(
        withPeriodMonth({
          id: payoutTxId,
          type: 'PAYOUT',
          status: 'PAID',
          amount: '740',
          currency: 'USDT',
          senderId: SENIOR_ID,
          payoutRequestId,
          createdBy: ADMIN_ID,
          txDate: resolveTransactionDate(null),
        }),
      )

      await invoices.autoCreateForPayout(payoutTxId)
      await invoices.signInvoice(
        sessionOf({ id: SENIOR_ID, role: 'SENIOR', displayName: 'Senior' }),
        payoutTxId,
        fakeReq('203.0.113.62'),
      )
      await db
        .update(invoiceSignatures)
        .set({ amountSnapshot: null, currencySnapshot: null })
        .where(
          and(
            eq(invoiceSignatures.transactionId, payoutTxId),
            eq(invoiceSignatures.signerRole, 'COUNTERPARTY'),
          ),
        )

      // The linked income vanishes from `nonDeletedTransactions` AFTER
      // signing — a correction reversing it, discovered after the
      // counterparty already signed.
      await db
        .update(transactions)
        .set({ deletedAt: new Date() })
        .where(eq(transactions.id, incomeTxId))

      await expect(invoices.verifyInvoice(payoutTxId)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'INVOICE_AMOUNT_VERIFICATION_FAILED' }),
      })

      // Undo the soft-delete so afterAll's plain `transactions` delete
      // (not `nonDeletedTransactions`-scoped) still finds and removes this
      // fixture row like every other one in this suite.
      await db.update(transactions).set({ deletedAt: null }).where(eq(transactions.id, incomeTxId))
    }, 30_000)

    /**
     * MED-1 (security-review round 2, PR #600). `signInvoice` and
     * `voidInvoiceForAmountEdit` take no shared lock across the S3
     * render/upload `signInvoice` does — a concurrent void→reissue landing
     * in that window used to let `signInvoice`'s COUNTERPARTY insert (and,
     * before the fix, its unconditional final repoint) survive against a
     * document that had already been superseded. Simulated here via
     * `FakeS3Service.onGetObject` — the ONLY await point in `signInvoice`
     * between it reading the COMPANY signature/document and inserting its
     * own COUNTERPARTY row — no real threads needed, single-threaded
     * async interleaving is enough to reproduce the race deterministically.
     */
    it('MED-1: a void->reissue racing signInvoice mid-flight makes it throw 409 instead of corrupting invoiceDocumentId or leaving an orphaned active signature', async () => {
      const txId = randomUUID()
      await db.insert(transactions).values(
        withPeriodMonth({
          id: txId,
          type: 'SALARY',
          status: 'PAID',
          amount: '500',
          currency: 'USD',
          receiverId: JUNIOR_ID,
          createdBy: ADMIN_ID,
          txDate: resolveTransactionDate(null),
        }),
      )

      await invoices.autoCreateForSalary(txId)
      const [beforeRace] = await db.select().from(transactions).where(eq(transactions.id, txId))
      const originalDocId = beforeRace!.invoiceDocumentId
      expect(originalDocId).not.toBeNull()

      // Inject the race exactly where signInvoice downloads the CURRENT
      // PDF to verify its hash.
      fakeS3.onGetObject = async () => {
        await invoices.voidAndReissueInvoiceForAmountEdit(txId, ADMIN_ID)
      }

      await expect(
        invoices.signInvoice(
          sessionOf({ id: JUNIOR_ID, role: 'JUNIOR', displayName: 'Junior' }),
          txId,
          fakeReq('203.0.113.50'),
        ),
      ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'INVOICE_VOIDED' }) })

      // The reissue's FRESH invoiceDocumentId must survive completely
      // untouched — the losing signInvoice call must not have repointed
      // onto its own stale render (the original corruption HIGH's fix
      // targets).
      const [afterRace] = await db.select().from(transactions).where(eq(transactions.id, txId))
      expect(afterRace!.invoiceDocumentId).not.toBeNull()
      expect(afterRace!.invoiceDocumentId).not.toBe(originalDocId)

      // The losing call's COUNTERPARTY row must never have been inserted at
      // all — the insert-side FOR UPDATE guard refuses BEFORE writing, so
      // no orphaned "active" signature (attesting to the superseded
      // document's bytes) is left behind for the fresh reissue to
      // incorrectly inherit as "SIGNED".
      const sigsAfterRace = await db
        .select()
        .from(invoiceSignatures)
        .where(eq(invoiceSignatures.transactionId, txId))
      const activeCounterparty = sigsAfterRace.filter(
        (s) => s.signerRole === 'COUNTERPARTY' && s.voidedAt === null,
      )
      expect(activeCounterparty.length).toBe(0)

      // The fresh reissue is honestly PENDING — nobody has signed it.
      const freshInvoice = await invoices.getInvoice(
        sessionOf({ id: ADMIN_ID, role: 'ADMIN', displayName: 'Admin' }),
        txId,
      )
      expect(freshInvoice.status).toBe('PENDING')
    }, 30_000)

    const signableSalary = async () => {
      const txId = randomUUID()
      await db.insert(transactions).values(
        withPeriodMonth({
          id: txId,
          type: 'SALARY',
          status: 'PAID',
          amount: '500',
          currency: 'USD',
          receiverId: JUNIOR_ID,
          createdBy: ADMIN_ID,
          txDate: resolveTransactionDate(null),
        }),
      )
      await invoices.autoCreateForSalary(txId)
      return { txId, oldDocId: (await linkOf(txId))! }
    }
    const linkOf = async (txId: string) =>
      (await db.select().from(transactions).where(eq(transactions.id, txId)))[0]!.invoiceDocumentId
    const archived = async (docId: string) =>
      (await db.select().from(documents).where(eq(documents.id, docId)))[0]!.deletedAt !== null
    const sign = (txId: string) =>
      invoices.signInvoice(
        sessionOf({ id: JUNIOR_ID, role: 'JUNIOR', displayName: 'Junior' }),
        txId,
        fakeReq('203.0.113.51'),
      )

    const activeSignatures = (txId: string) =>
      db
        .select()
        .from(invoiceSignatures)
        .where(and(eq(invoiceSignatures.transactionId, txId), isNull(invoiceSignatures.voidedAt)))
    const counterpartySignatures = async (txId: string) =>
      (await activeSignatures(txId)).filter((s) => s.signerRole === 'COUNTERPARTY')
    const signedName = (txId: string) => `invoice-${txId.slice(0, 8)}-signed.pdf`
    const signedDocs = (txId: string) =>
      db
        .select()
        .from(documents)
        .where(and(eq(documents.ownerId, JUNIOR_ID), eq(documents.name, signedName(txId))))
    const signedFiles = (txId: string) =>
      [...fakeS3.store.keys()].filter((key) => key.endsWith(signedName(txId)))
    /** Runs `work` while the signed file is being stored, before the storage has it. */
    const duringUpload = (work: () => Promise<unknown>) => {
      const upload = fakeS3.upload.bind(fakeS3)
      return vi.spyOn(fakeS3, 'upload').mockImplementationOnce(async (...args) => {
        await work()
        await upload(...args)
      })
    }
    const refused = (code: string) => ({ response: expect.objectContaining({ code }) })
    const expectSignedOnce = async (txId: string) => {
      const [row, ...more] = await counterpartySignatures(txId)
      expect(row).toBeDefined()
      expect(more).toEqual([])
      const docs = await signedDocs(txId)
      expect(docs.map((d) => [d.id, d.deletedAt])).toEqual([[await linkOf(txId), null]])
      expect(signedFiles(txId)).toEqual([docs[0]!.s3Key])
    }

    const failures: Array<[string, () => { mockRestore: () => void }]> = [
      [
        'the render',
        () =>
          vi
            .spyOn(invoicePdf, 'generateSignableInvoicePdf')
            .mockRejectedValueOnce(new Error('connection lost')),
      ],
      [
        'the upload',
        () => vi.spyOn(fakeS3, 'upload').mockRejectedValueOnce(new Error('connection lost')),
      ],
      [
        'the link',
        () => {
          const transaction = db.transaction.bind(db)
          return vi.spyOn(db, 'transaction').mockImplementation((work) =>
            transaction((dbtx) =>
              work(
                new Proxy(dbtx, {
                  get: (target, key) => {
                    if (key === 'update') throw new Error('connection lost')
                    return Reflect.get(target, key, target)
                  },
                }),
              ),
            ),
          )
        },
      ],
      [
        'the archive',
        () =>
          vi
            .spyOn(documentsService, 'softDeleteInternal')
            .mockRejectedValueOnce(new Error('connection lost')),
      ],
    ]
    it.each(failures)(
      '%s fails: no signature row, the old invoice stays linked, and the second try signs',
      async (_step, breakIt) => {
        const { txId, oldDocId } = await signableSalary()
        const spy = breakIt()
        try {
          await expect(sign(txId)).rejects.toThrow('connection lost')
        } finally {
          spy.mockRestore()
        }

        expect(await counterpartySignatures(txId)).toEqual([])
        expect(await signedDocs(txId)).toEqual([])
        expect(await linkOf(txId)).toBe(oldDocId)
        expect(await archived(oldDocId)).toBe(false)

        expect((await sign(txId)).status).toBe('SIGNED')
        expect(await counterpartySignatures(txId)).toHaveLength(1)
        expect((await signedDocs(txId)).map((d) => d.id)).toEqual([await linkOf(txId)])
        expect(await archived(oldDocId)).toBe(true)
      },
      30_000,
    )

    it('the COMPANY signature fails after the link: neither is kept, and the next try makes the invoice (backlog 555)', async () => {
      const txId = randomUUID()
      await db.insert(transactions).values(
        withPeriodMonth({
          id: txId,
          type: 'SALARY',
          status: 'PAID',
          amount: '500',
          currency: 'USD',
          receiverId: JUNIOR_ID,
          createdBy: ADMIN_ID,
          txDate: resolveTransactionDate(null),
        }),
      )
      let failed = 0
      const transaction = db.transaction.bind(db)
      const spy = vi.spyOn(db, 'transaction').mockImplementation((work) =>
        transaction((dbtx) =>
          work(
            new Proxy(dbtx, {
              get: (target, key) => {
                if (key !== 'insert') return Reflect.get(target, key, target)
                return (table: Parameters<typeof target.insert>[0]) => {
                  if (table !== invoiceSignatures) return target.insert(table)
                  failed++
                  throw new Error('connection lost')
                }
              },
            }),
          ),
        ),
      )
      try {
        await expect(invoices.autoCreateForSalary(txId)).rejects.toThrow('connection lost')
      } finally {
        spy.mockRestore()
      }
      expect(failed).toBe(1)
      expect([await linkOf(txId), await activeSignatures(txId)]).toEqual([null, []])

      await invoices.autoCreateForSalary(txId)
      expect(await linkOf(txId)).not.toBeNull()
      expect((await activeSignatures(txId)).map((s) => s.signerRole)).toEqual(['COMPANY'])
    }, 30_000)

    it('signature, link and archive are one step: nobody sees half of it', async () => {
      const { txId, oldDocId } = await signableSalary()
      const seenByOthers: unknown[] = []
      const softDelete = documentsService.softDeleteInternal.bind(documentsService)
      const spy = vi
        .spyOn(documentsService, 'softDeleteInternal')
        .mockImplementationOnce(async (...args) => {
          await softDelete(...args)
          seenByOthers.push(
            (await counterpartySignatures(txId)).length,
            await linkOf(txId),
            await archived(oldDocId),
          )
        })
      try {
        await sign(txId)
      } finally {
        spy.mockRestore()
      }

      expect(seenByOthers).toEqual([0, oldDocId, false])
      await expectSignedOnce(txId)
      expect(await archived(oldDocId)).toBe(true)
    }, 30_000)

    it('a notification the database refuses is skipped, the invoice stays signed (backlog 186)', async () => {
      const { txId, oldDocId } = await signableSalary()
      const spy = vi
        .spyOn(NotificationsService.prototype, 'createInTx')
        .mockImplementationOnce(async (sp) => {
          await sp.execute(sql`select 1 / 0`)
          return null
        })
      try {
        await sign(txId)
        expect(spy).toHaveBeenCalledTimes(1)
      } finally {
        spy.mockRestore()
      }

      await expectSignedOnce(txId)
      expect(await archived(oldDocId)).toBe(true)
    }, 30_000)

    it('a deadlock at the notification runs the whole step again: signed once', async () => {
      const { txId, oldDocId } = await signableSalary()
      const spy = vi
        .spyOn(NotificationsService.prototype, 'createInTx')
        .mockRejectedValueOnce(Object.assign(new Error('deadlock detected'), { code: '40P01' }))
      try {
        await sign(txId)
        expect(spy).toHaveBeenCalledTimes(2)
      } finally {
        spy.mockRestore()
      }

      await expectSignedOnce(txId)
      expect(await archived(oldDocId)).toBe(true)
    }, 30_000)

    it('the PDF prints what the signature rows store: signer, time, method, hash and amount', async () => {
      const { txId } = await signableSalary()
      const render = vi.spyOn(invoicePdf, 'generateSignableInvoicePdf')
      let printed: Parameters<InvoicePdfService['generateSignableInvoicePdf']>[0]
      try {
        await sign(txId)
        printed = render.mock.calls[0]![0]
      } finally {
        render.mockRestore()
      }

      const rows = (await activeSignatures(txId)).sort((a, b) =>
        a.signerRole.localeCompare(b.signerRole),
      )
      expect(rows.map((r) => r.signerRole)).toEqual(['COMPANY', 'COUNTERPARTY'])
      const signers = await db
        .select()
        .from(users)
        .where(
          inArray(
            users.id,
            rows.map((r) => r.signerId),
          ),
        )
      expect(printed.signatures.map(({ ipLastOctet: _ip, ...block }) => block)).toEqual(
        rows.map((r) => ({
          role: r.signerRole,
          signerName: signers.find((u) => u.id === r.signerId)!.displayName,
          signedAt: r.signedAt,
          method: r.method,
          pdfHashFull: r.pdfHash,
        })),
      )
      expect(Number(rows[1]!.amountSnapshot)).toBe(Number(printed.transaction.amount))
      expect(rows[1]!.currencySnapshot).toBe(printed.transaction.currency)
    }, 30_000)

    it('while the file is stored nothing is written and the transaction row is not locked', async () => {
      const { txId, oldDocId } = await signableSalary()
      const seen: unknown[] = []
      const spy = duringUpload(async () => {
        const { rowCount } = await pool.query(
          'SELECT id FROM transactions WHERE id = $1 FOR UPDATE NOWAIT',
          [txId],
        )
        seen.push(rowCount, (await counterpartySignatures(txId)).length, await linkOf(txId))
      })
      try {
        await sign(txId)
      } finally {
        spy.mockRestore()
      }

      expect(seen).toEqual([1, 0, oldDocId])
      await expectSignedOnce(txId)
    }, 30_000)

    it('the same person signs twice at once: one signature, the other request is ALREADY_SIGNED', async () => {
      const { txId } = await signableSalary()
      // Both requests have passed the early "already signed" check before either goes on.
      const getObject = fakeS3.getObject.bind(fakeS3)
      let waiting = 0
      let release: () => void = () => {}
      const bothRead = new Promise<void>((resolve) => {
        release = resolve
      })
      const spy = vi.spyOn(fakeS3, 'getObject').mockImplementation(async (key) => {
        const file = await getObject(key)
        waiting += 1
        if (waiting === 2) release()
        await bothRead
        return file
      })
      let results: PromiseSettledResult<unknown>[]
      try {
        results = await Promise.allSettled([sign(txId), sign(txId)])
      } finally {
        spy.mockRestore()
      }

      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
      expect(results.find((r) => r.status === 'rejected')).toMatchObject({
        reason: refused('INVOICE_ALREADY_SIGNED'),
      })
      await expectSignedOnce(txId)
    }, 30_000)

    it('a void with a reissue lands while the signed file is stored: 409, the fresh invoice can be signed', async () => {
      const { txId, oldDocId } = await signableSalary()
      const spy = duringUpload(() => invoices.voidAndReissueInvoiceForAmountEdit(txId, ADMIN_ID))
      try {
        await expect(sign(txId)).rejects.toMatchObject(refused('INVOICE_VOIDED'))
      } finally {
        spy.mockRestore()
      }

      // The company's fresh signature is kept, and the linked PDF shows exactly that one.
      const freshLink = await linkOf(txId)
      expect(freshLink).not.toBeNull()
      expect(freshLink).not.toBe(oldDocId)
      expect(await archived(freshLink!)).toBe(false)
      expect(await archived(oldDocId)).toBe(true)
      expect((await activeSignatures(txId)).map((s) => s.signerRole)).toEqual(['COMPANY'])
      // Nothing unlinked stays, neither in the table nor in the storage.
      expect(await signedDocs(txId)).toEqual([])
      expect(signedFiles(txId)).toEqual([])

      await sign(txId)
      await expectSignedOnce(txId)
    }, 30_000)

    it('the transaction is deleted while the signed file is stored: refused, nothing is written', async () => {
      const { txId, oldDocId } = await signableSalary()
      const spy = duringUpload(() =>
        db.update(transactions).set({ deletedAt: new Date() }).where(eq(transactions.id, txId)),
      )
      try {
        await expect(sign(txId)).rejects.toMatchObject(refused('INVOICE_VOIDED'))
      } finally {
        spy.mockRestore()
      }

      expect(await counterpartySignatures(txId)).toEqual([])
      expect(await linkOf(txId)).toBe(oldDocId)
      expect(await signedDocs(txId)).toEqual([])
      expect(signedFiles(txId)).toEqual([])
    }, 30_000)

    /**
     * MED-B (security-review round 3, PR #600). The MED-1 test above proves
     * the OUTCOME (409, no corruption) but does NOT contest the
     * `SELECT ... FOR UPDATE` lock itself: `fakeS3.onGetObject` `await`s
     * `voidAndReissueInvoiceForAmountEdit` to FULL COMPLETION (including its
     * commit) before `signInvoice`'s own transaction ever opens — the void
     * has already released any lock by the time signInvoice's `FOR UPDATE`
     * select runs, so that select never actually waits on anything. The 409
     * there comes entirely from the plain `invoiceDocumentId !== doc.id`
     * comparison; a mutant that deleted `.for('update')` from signInvoice's
     * select would still pass that test unchanged (mutation-tally's
     * `NoCoverage` count says nothing about it either — see
     * `.claude/rules/common/mutation-gate-integration-specs.md`: `NoCoverage`
     * is silent on mutants that are never contested, only on mutants the
     * gate cannot SEE at all).
     *
     * This test genuinely contests the lock: `documentsService
     * .softDeleteInternal` — the first call INSIDE `voidInvoiceForAmountEdit`'s
     * transaction after it acquires `FOR UPDATE`, still on the same open
     * `dbtx` — is intercepted to pause on a promise this test controls. While
     * paused, void's transaction is genuinely open with the row lock held.
     * `signInvoice` is started concurrently, racing to acquire its OWN
     * `FOR UPDATE` on the same row.
     *
     * PROOF MECHANISM (deterministic, not a timing heuristic): a first
     * version of this test asserted "signInvoice has not settled after a
     * fixed 200ms delay" — that turned out to be a FALSE POSITIVE. Verified
     * by hand: with `.for('update')` removed from signInvoice's select, the
     * test still passed, because signInvoice's own PDF-generation +
     * multiple preceding DB round-trips happened to still be in flight past
     * the 200ms mark for reasons that have nothing to do with locking, and
     * by the time its (now-unguarded) SELECT actually ran, this test had
     * already released the void anyway — so it read the post-void state by
     * SCHEDULING LUCK, not by waiting on Postgres. A fixed delay cannot
     * distinguish "blocked by the lock" from "just slow for unrelated
     * reasons". Instead, this test polls `pg_stat_activity` for a backend
     * that is ACTUALLY `wait_event_type = 'Lock'` on a query touching
     * `transactions ... for update` — the ONLY way that state can exist is
     * a second session's `FOR UPDATE` genuinely contending for a row
     * another open transaction already holds. If `.for('update')` is ever
     * removed from signInvoice's select, no such row can ever appear (a
     * plain `SELECT` never blocks on another transaction's row lock under
     * READ COMMITTED) and the wait below times out — a hard, unambiguous
     * failure, not a flaky race. (Confirmed both ways by hand: with the
     * lock removed, this polling wait times out as expected; restored, it
     * detects the blocked backend well within the timeout.)
     */
    it('MED-B: signInvoice truly BLOCKS on Postgres row-level locking while a void is still in flight (not just after it has already committed)', async () => {
      const txId = randomUUID()
      await db.insert(transactions).values(
        withPeriodMonth({
          id: txId,
          type: 'SALARY',
          status: 'PAID',
          amount: '600',
          currency: 'USD',
          receiverId: JUNIOR_ID,
          createdBy: ADMIN_ID,
          txDate: resolveTransactionDate(null),
        }),
      )
      await invoices.autoCreateForSalary(txId)

      let releaseVoid: () => void = () => {}
      const voidPaused = new Promise<void>((resolve) => {
        releaseVoid = resolve
      })
      const originalSoftDelete = documentsService.softDeleteInternal.bind(documentsService)
      const softDeleteSpy = vi
        .spyOn(documentsService, 'softDeleteInternal')
        .mockImplementation(async (docId, deletedById, tx) => {
          await voidPaused
          return originalSoftDelete(docId, deletedById, tx)
        })

      // Fire the void — its transaction acquires FOR UPDATE, runs the
      // activeSigs select (same dbtx, lock still held), then blocks on the
      // patched softDeleteInternal above. No `await` here on purpose: the
      // whole point is to race it against signInvoice below.
      const voidPromise = invoices.voidInvoiceForAmountEdit(txId, ADMIN_ID)

      const signPromise = invoices.signInvoice(
        sessionOf({ id: JUNIOR_ID, role: 'JUNIOR', displayName: 'Junior' }),
        txId,
        fakeReq('203.0.113.70'),
      )
      // Swallow a rejection observed before the `expect().rejects` below
      // attaches its own handler — otherwise Node logs an
      // unhandledRejection warning for the (expected, awaited-later) 409.
      signPromise.catch(() => {})

      // try/finally: if the assertion below ever fails (this test itself
      // regresses, or is run against a build where the lock genuinely is
      // gone), `releaseVoid()` MUST still run — otherwise void's
      // transaction stays open forever holding the row lock, and every
      // later `DELETE FROM transactions ...` in `afterAll` hangs on it
      // (observed by hand: a first version of this test without the
      // finally left `afterAll` timing out at 30s after an assertion
      // failure here, for exactly this reason).
      try {
        // Deterministic proof: poll until a SECOND backend (not this
        // test's own connection, not void's) is genuinely parked waiting
        // on a lock for a query that touches `transactions ... for
        // update`. Fails the assertion below if that state is never
        // observed within the budget — see the doc comment above for why
        // this replaces a fixed delay.
        const deadline = Date.now() + 10_000
        let observedBlockedWaiter = false
        while (Date.now() < deadline) {
          const { rows } = await pool.query<{ pid: number }>(
            `SELECT pid FROM pg_stat_activity
               WHERE datname = current_database()
                 AND wait_event_type = 'Lock'
                 AND query ILIKE '%transactions%'
                 AND query ILIKE '%for update%'`,
          )
          if (rows.length > 0) {
            observedBlockedWaiter = true
            break
          }
          await new Promise((resolve) => setTimeout(resolve, 25))
        }
        expect(observedBlockedWaiter).toBe(true)

        // Release the void — its transaction commits (invoiceDocumentId
        // nulled), freeing the row lock that signInvoice was just proven
        // to be genuinely waiting on.
        releaseVoid()
        await voidPromise

        // NOW signInvoice's own FOR UPDATE select proceeds, observes the
        // post-void state, and correctly refuses — the SAME assertion
        // MED-1 makes, but this time reached through PROVEN genuine lock
        // contention rather than a pre-committed void or scheduling luck.
        await expect(signPromise).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'INVOICE_VOIDED' }),
        })
      } finally {
        releaseVoid()
        await voidPromise.catch(() => {})
        await signPromise.catch(() => {})
        softDeleteSpy.mockRestore()
      }
    }, 30_000)
  },
)
