/**
 * InvoiceCreationService — auto-create side of the Invoice Signing Epic,
 * extracted from InvoicesService (giant-decomposition leaf L5, behavior-preserving MOVE).
 *
 * Owns the three triggers (`autoCreateForSeniorPayout`, `autoCreateForPayout`,
 * `autoCreateForSalary`) and the shared `autoCreate` implementation. It is a plain
 * class built inside the InvoicesService constructor (no DI registration): it reuses
 * the facade's already-injected `DocumentsService` (forwardRef-resolved there), so no
 * new provider edge and no module cycle appear.
 *
 * Helpers that `signInvoice` / `verifyInvoice` share with the triggers (`getAdminId` with
 * its in-memory cache, `resolvePayoutAggregateAmount`, `lookupContractNumber`,
 * `buildVerifyUrl`) stay on the facade and are reached through late-bound callbacks,
 * so there is exactly one copy of each and spies on the facade keep working.
 */
import { Logger } from '@nestjs/common'
import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import type { ContractTargetRole } from '@crm/shared'
import { NOTIFICATION_TITLES } from '@crm/shared'
import { errorName } from '../common/error-name'
import { lockUserRowFirst } from '../common/lock-order'
import { DatabaseService } from '../database/database.service'
import { withDeadlockRetry } from '../database/pg-errors'
import {
  invoiceSignatures,
  nonDeletedTransactions,
  projects,
  transactions,
  users,
  type Transaction,
} from '../database/schema'
import { DocumentsService } from '../documents/documents.service'
import { sameStoredTxDate } from '../finance/finance-predicates.util'
import { NotificationsService } from '../notifications/notifications.service'
import {
  InvoicePdfService,
  type InvoiceSignatureInfo,
  type InvoiceTransactionInfo,
} from './invoice-pdf.service'
import { buildCounterpartyInfo, getCounterpartyId } from './invoice-counterparty.util'
import { COMPANY_INFO } from './invoice-company-info.const'
import { resolveProjectNames } from './invoice-project-names.util'

/** Facade-owned helpers shared with the sign / verify paths (see file header). */
export interface InvoiceCreationDeps {
  getAdminId: () => Promise<string>
  resolvePayoutAggregateAmount: (payoutRequestId: string | null) => Promise<{
    amount: string
    currency: Transaction['currency']
    mixedCurrency: boolean
  } | null>
  lookupContractNumber: (userId: string, userRole: ContractTargetRole) => Promise<string | null>
  buildVerifyUrl: (transactionId: string) => string
}

/** An uploaded invoice and whom to ask to sign it, for the amount it shows. */
interface PrintedInvoice {
  documentId: string
  adminId: string
  pdfHash: string
  request: { userId: string; amount: string; currency: Transaction['currency'] }
}

/** Prints one run may make while the row keeps changing under it. */
const MAX_INVOICE_PRINTS = 3

export class InvoiceCreationService {
  // Same log context as before the extraction (the facade's name).
  private readonly logger = new Logger('InvoicesService')

  constructor(
    private readonly db: DatabaseService,
    private readonly pdfService: InvoicePdfService,
    private readonly documentsService: DocumentsService,
    private readonly notificationsService: NotificationsService,
    private readonly deps: InvoiceCreationDeps,
  ) {}

  /**
   * Trigger 1: SENIOR_INCOME → invoice. Called from
   * `TransactionsService.payPayoutRequest` after the payout request flips to
   * PAID. The senior themselves is the counterparty (the invoice represents
   * the 74% they're paying back to the company).
   *
   * task-aggregate-invoice-per-payout: this trigger is kept for legacy /
   * settle-by-company callers (`PendingSettlementService.settleByAdmin`)
   * that still create one invoice per SENIOR_INCOME row. The main payout
   * flow now uses `autoCreateForPayout` (one invoice per PAYOUT, aggregating
   * all linked income rows).
   */
  async autoCreateForSeniorPayout(transactionId: string): Promise<void> {
    // security-review PR #456 round 2: sourced from `nonDeletedTransactions`
    // (VIEW) — "row not found" now structurally covers "deleted" too, no
    // separate `if (tx.deletedAt) return` needed (there is nothing to forget:
    // a deleted row cannot be returned by this query at all).
    const [tx] = await this.db.db
      .select()
      .from(nonDeletedTransactions)
      .where(eq(nonDeletedTransactions.id, transactionId))
      .limit(1)
    if (!tx) return // tx gone (or soft-deleted) — nothing to do (defensive)
    if (tx.type !== 'SENIOR_INCOME') return
    await this.autoCreate(tx)
  }

  /**
   * task-aggregate-invoice-per-payout. Trigger 3: PAYOUT → invoice. Called
   * from `TransactionsService.payPayoutRequest` after the cascade flips the
   * PAYOUT row to PAID. Aggregates every SENIOR_INCOME / DROP_INCOME row that
   * shares the same `payoutRequestId` into a single invoice:
   *
   *   - Amount = sum of linked income amounts (defensive: also matches the
   *     PAYOUT row's own amount for the senior-keeps share, but we use the
   *     income sum so the invoice text aligns with what the SENIOR billed
   *     the company for).
   *   - Currency = resolved via `resolvePayoutAggregateAmount` (the earliest
   *     linked income by `createdAt`, deterministic `ORDER BY`). Mixed
   *     currency is a SUPPORTED configuration (the helper counts the blind
   *     sum and flags `mixedCurrency` rather than refusing) — corrected
   *     security-review round 6, MED-I: this used to say "unsupported edge
   *     case" and pointed at PHASE 8 smart-contracts, which were cancelled
   *     2026-06-17 (see `resolvePayoutAggregateAmount`'s own doc comment
   *     below for the current, load-bearing rule).
   *   - Description = "Contractor's services under contract № <N>" where
   *     `<N>` is the placeholder formula `CHK-<userId-prefix>-<year>` per
   *     spec AC3 Variant B (no migration).
   *   - Counterparty = receiver of the PAYOUT cascade. In senior-projects
   *     this is the senior themselves (= receiver of the income); in
   *     drop-projects this is the drop user (project.dropId). We resolve via
   *     the first linked income's `receiverId` which is the correct field for
   *     both flows.
   *
   * Idempotency anchor: `transactions.invoice_document_id` on the PAYOUT row
   * itself. Replaying the trigger (e.g. retry after S3 outage) is a no-op
   * once the doc is linked.
   */
  async autoCreateForPayout(payoutTxId: string): Promise<void> {
    // security-review PR #456 round 2: see autoCreateForSeniorPayout — sourced
    // from the view, "not found" covers "deleted" structurally.
    const [payoutTx] = await this.db.db
      .select()
      .from(nonDeletedTransactions)
      .where(eq(nonDeletedTransactions.id, payoutTxId))
      .limit(1)
    if (!payoutTx) return
    if (payoutTx.type !== 'PAYOUT') return
    await this.printPayoutInvoice(payoutTx)
  }

  private async printPayoutInvoice(payoutTx: Transaction, printsDone = 0): Promise<void> {
    const payoutTxId = payoutTx.id
    if (!payoutTx.payoutRequestId) {
      this.logger.warn(`autoCreateForPayout: PAYOUT tx=${payoutTxId} has no payoutRequestId`)
      return
    }

    // Idempotency guard on the PAYOUT row.
    if (payoutTx.invoiceDocumentId) {
      this.logger.debug(`autoCreateForPayout: PAYOUT ${payoutTxId} already has invoice — skip`)
      return
    }

    // Fetch all linked income rows that contributed to this payout.
    // security-review PR #456 round 2: sourced from `nonDeletedTransactions`
    // (VIEW) — `adminDeleteTransaction` already refuses to delete any row
    // with `payoutRequestId` set, so this is defensive-only, but the view
    // means there is no filter to forget either way.
    const linkedIncomes = await this.db.db
      .select()
      .from(nonDeletedTransactions)
      .where(
        and(
          eq(nonDeletedTransactions.payoutRequestId, payoutTx.payoutRequestId),
          inArray(nonDeletedTransactions.type, ['SENIOR_INCOME', 'DROP_INCOME']),
        ),
      )
      .orderBy(asc(nonDeletedTransactions.createdAt), asc(nonDeletedTransactions.id))
    if (linkedIncomes.length === 0) {
      this.logger.warn(
        `autoCreateForPayout: PAYOUT ${payoutTxId} has no linked SENIOR_INCOME/DROP_INCOME — skip`,
      )
      return
    }

    // Counterparty resolution: receiver of the income rows (drop owner or
    // senior). All linked incomes share the same receiver in practice — a
    // payout_request is per-senior (or per-drop in the drop flow). We pick
    // the first non-null receiver defensively.
    const firstWithReceiver = linkedIncomes.find((i) => i.receiverId)
    const counterpartyId = firstWithReceiver?.receiverId ?? null
    if (!counterpartyId) {
      this.logger.warn(
        `autoCreateForPayout: PAYOUT ${payoutTxId} — no receiver found on linked incomes`,
      )
      return
    }

    const counterpartyRow = await this.db.db.query.users.findFirst({
      where: eq(users.id, counterpartyId),
    })
    if (!counterpartyRow) {
      this.logger.warn(`autoCreateForPayout: counterparty ${counterpartyId} missing`)
      return
    }

    const adminId = await this.deps.getAdminId()
    const adminRow = await this.db.db.query.users.findFirst({
      where: eq(users.id, adminId),
    })
    if (!adminRow) {
      this.logger.error(`autoCreateForPayout: ADMIN user ${adminId} not found`)
      return
    }

    // security-review round 5 (PR #600, HIGH-4): amount/currency now come
    // from `resolvePayoutAggregateAmount` — the SAME helper `signInvoice`
    // and `verifyInvoice` use. This used to be a THIRD, independently
    // maintained copy of the same arithmetic, with a comment asking future
    // edits to keep it "in sync" with signInvoice's copy by hand — exactly
    // the drift class round 5's finding is about. `linkedIncomes` (fetched
    // above) stays in scope below for project-name resolution, which this
    // helper does not need.
    const resolvedAmount = await this.deps.resolvePayoutAggregateAmount(payoutTx.payoutRequestId)
    if (!resolvedAmount) {
      // Defensive-only: `payoutRequestId` was already confirmed truthy and
      // `linkedIncomes.length > 0` was already confirmed above — this call
      // re-queries the same rows and should always resolve. "Should never
      // happen in production" per the same trade-off as the
      // `linkedIncomes.length === 0` check above.
      this.logger.error(
        `autoCreateForPayout: PAYOUT ${payoutTxId} — aggregate amount could not be resolved despite ${linkedIncomes.length} linked income(s) present — skip`,
      )
      return
    }
    const aggregatedAmount = resolvedAmount.amount
    const aggregatedCurrency = resolvedAmount.currency
    // security-review round 6 (PR #600, LOW): `salaryMonth` below reads the
    // "first" linked income by the SAME deterministic order the amount/
    // currency above were just resolved with: both reads order by
    // `createdAt, id`, and this stable sort keeps the `id` order of a tie.
    // It sorts a copy: the project-name lookup below keeps the fetched order.
    const earliestLinkedIncome = [...linkedIncomes].sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
    )[0]
    const projectNames = await resolveProjectNames(this.db.db, linkedIncomes)

    // Resolve txDate for the invoice payload. The PAYOUT row itself is what
    // the SENIOR signed on-chain — its txDate (= request paid moment) is
    // the most precise stamp.
    const txDate = payoutTx.txDate
    // ADMIN doesn't sign contracts (see signed_contracts CHECK constraint).
    // Counterparty is JUNIOR/HR/SENIOR/DROP in practice; defensive null for ADMIN and MANAGER
    // (no contract template targets either role).
    const contractNumber =
      counterpartyRow.role === 'ADMIN' || counterpartyRow.role === 'MANAGER'
        ? null
        : await this.deps.lookupContractNumber(counterpartyRow.id, counterpartyRow.role)

    // PDF generation — aggregated invoice uses the new contract-line
    // description, with the project list as a secondary line if any are
    // known.
    const txInfo: InvoiceTransactionInfo = {
      id: payoutTx.id,
      type: 'SENIOR_INCOME',
      amount: aggregatedAmount,
      currency: aggregatedCurrency,
      projectName: null,
      projectNames,
      contractNumber,
      // Use the salary month of the earliest linked income (by createdAt —
      // same order as `aggregatedAmount`/`aggregatedCurrency` above) — they
      // all belong to the same payout cycle so the month is consistent.
      // NULL falls through to "no period line". `!` (not `?.`), matching
      // `resolvePayoutAggregateAmount`'s own `linkedIncomes[0]!.currency` a
      // few hundred lines down: `linkedIncomes.length === 0` already
      // returned above, so `[...linkedIncomes].sort(...)[0]` cannot be
      // undefined — `?.` here would silently accept a `never`-in-practice
      // path that mutation testing cannot tell apart from the real one
      // (security-review round 6, mutation-gate closure).
      salaryMonth: earliestLinkedIncome!.salaryMonth ?? null,
      txDate,
    }
    const counterpartyInfo = buildCounterpartyInfo(counterpartyRow)
    const verifyUrl = this.deps.buildVerifyUrl(payoutTx.id)
    const sigForAdmin: InvoiceSignatureInfo = {
      role: 'COMPANY',
      signerName: adminRow.displayName,
      signedAt: new Date(),
      method: 'AUTO_COMPANY',
    }

    const { pdfBuffer, sha256Hash } = await this.pdfService.generateSignableInvoicePdf({
      transaction: txInfo,
      company: COMPANY_INFO,
      counterparty: counterpartyInfo,
      signatures: [sigForAdmin],
      verifyUrl,
    })

    const doc = await this.documentsService.uploadInternal({
      category: 'INVOICE',
      ownerId: counterpartyRow.id,
      file: pdfBuffer,
      mimeType: 'application/pdf',
      name: `invoice-${payoutTx.id.slice(0, 8)}.pdf`,
      uploadedById: adminId,
    })

    const linked = await this.linkOrDiscard(payoutTx, {
      documentId: doc.id,
      adminId,
      pdfHash: sha256Hash,
      request: {
        userId: counterpartyRow.id,
        amount: aggregatedAmount,
        currency: aggregatedCurrency,
      },
    })
    if (!linked) return this.printAgain(payoutTx, printsDone + 1)

    this.logger.log(
      `autoCreateForPayout: PAYOUT=${payoutTx.id} req=${payoutTx.payoutRequestId} ` +
        `incomes=${linkedIncomes.length} projects=${projectNames.length} ` +
        `counterparty=${counterpartyRow.id} doc=${doc.id} hash=${sha256Hash.slice(0, 8)}`,
    )
  }

  /**
   * Trigger 2: SALARY → invoice. Called from `TransactionsService` whenever
   * a SALARY row transitions to PAID (either via createSalary with
   * status=PAID, or via paySalary). The receiver (JUNIOR / HR)
   * is the counterparty.
   */
  async autoCreateForSalary(transactionId: string): Promise<void> {
    // security-review PR #456 round 2: see autoCreateForSeniorPayout.
    const [tx] = await this.db.db
      .select()
      .from(nonDeletedTransactions)
      .where(eq(nonDeletedTransactions.id, transactionId))
      .limit(1)
    if (!tx) return
    if (tx.type !== 'SALARY') return
    await this.autoCreate(tx)
  }

  /**
   * Shared implementation. Idempotent: skips if `invoice_document_id` is
   * already populated (a previous trigger already generated the document).
   * The PDF and the S3 upload run outside any transaction, so the row can change
   * under them; see `linkOrDiscard` and `printAgain`. A failure before or during the
   * link stores no signature, so a re-issue reports the row for a manual check only
   * when it already has a voided one.
   */
  private async autoCreate(tx: Transaction, printsDone = 0): Promise<void> {
    // ---- Idempotency guard ----
    if (tx.invoiceDocumentId) {
      this.logger.debug(`autoCreate: tx ${tx.id} already has invoiceDocumentId, skipping`)
      return
    }

    const counterpartyId = getCounterpartyId(tx)
    if (!counterpartyId) {
      this.logger.warn(`autoCreate: tx ${tx.id} has no counterparty — skip`)
      return
    }

    const counterpartyRow = await this.db.db.query.users.findFirst({
      where: eq(users.id, counterpartyId),
    })
    if (!counterpartyRow) {
      this.logger.warn(`autoCreate: counterparty ${counterpartyId} missing`)
      return
    }

    const adminId = await this.deps.getAdminId()
    const adminRow = await this.db.db.query.users.findFirst({
      where: eq(users.id, adminId),
    })
    if (!adminRow) {
      this.logger.error(`autoCreate: ADMIN user ${adminId} not found`)
      return
    }

    // Resolve project name for SENIOR_INCOME so the PDF body can render
    // "Share for project ...". Skipped for SALARY (project is irrelevant).
    let projectName: string | null = null
    if (tx.type === 'SENIOR_INCOME' && tx.projectId) {
      const project = await this.db.db.query.projects.findFirst({
        where: eq(projects.id, tx.projectId),
      })
      if (project) projectName = project.name
    }

    // ---- 1. Generate the COMPANY-only PDF ----
    const txInfo: InvoiceTransactionInfo = {
      id: tx.id,
      type: tx.type as 'SENIOR_INCOME' | 'SALARY',
      amount: tx.amount,
      currency: tx.currency,
      projectName,
      salaryMonth: tx.salaryMonth ?? null,
      txDate: tx.txDate,
    }
    const counterpartyInfo = buildCounterpartyInfo(counterpartyRow)
    const verifyUrl = this.deps.buildVerifyUrl(tx.id)

    const sigForAdmin: InvoiceSignatureInfo = {
      role: 'COMPANY',
      signerName: adminRow.displayName,
      signedAt: new Date(),
      method: 'AUTO_COMPANY',
    }

    const { pdfBuffer, sha256Hash } = await this.pdfService.generateSignableInvoicePdf({
      transaction: txInfo,
      company: COMPANY_INFO,
      counterparty: counterpartyInfo,
      signatures: [sigForAdmin],
      verifyUrl,
    })

    // ---- 2. Upload as INVOICE document ----
    const doc = await this.documentsService.uploadInternal({
      category: 'INVOICE',
      ownerId: counterpartyRow.id,
      file: pdfBuffer,
      mimeType: 'application/pdf',
      name: `invoice-${tx.id.slice(0, 8)}.pdf`,
      uploadedById: adminId,
    })

    // ---- 3. Link the document, sign it for the company, ask the counterparty to sign ----
    const linked = await this.linkOrDiscard(tx, {
      documentId: doc.id,
      adminId,
      pdfHash: sha256Hash,
      request: { userId: counterpartyRow.id, amount: tx.amount, currency: tx.currency },
    })
    if (!linked) return this.printAgain(tx, printsDone + 1)

    this.logger.log(
      `autoCreate: tx=${tx.id} type=${tx.type} counterparty=${counterpartyRow.id} doc=${doc.id} hash=${sha256Hash.slice(0, 8)}`,
    )
  }

  /**
   * After a print that was not linked: prints the row as it is now, only if an
   * invoice is still due, at most `MAX_INVOICE_PRINTS` in one run. Past that the
   * row stays without an invoice, and a later run can issue it.
   */
  private async printAgain(tx: Transaction, printsDone: number): Promise<void> {
    this.logger.warn(`autoCreate: tx ${tx.id} changed while its invoice was rendering`)
    const [current] = await this.db.db
      .select()
      .from(nonDeletedTransactions)
      .where(eq(nonDeletedTransactions.id, tx.id))
      .limit(1)
    if (current?.status !== tx.status || current.invoiceDocumentId) return
    if (printsDone >= MAX_INVOICE_PRINTS) {
      this.logger.error(
        `autoCreate: tx ${tx.id} changed during each of ${printsDone} prints, left without an invoice`,
      )
      return
    }
    if (current.type === 'PAYOUT') await this.printPayoutInvoice(current, printsDone)
    else await this.autoCreate(current, printsDone)
  }

  /**
   * Links the uploaded invoice, with its COMPANY signature and the signing request,
   * only while the row is still what the PDF prints and has no other invoice.
   * Otherwise the document is discarded and its signature is stored already voided:
   * a row that is paid again later must show that an invoice is due, even if none
   * was ever linked to it.
   */
  private async linkOrDiscard(
    tx: Transaction,
    { documentId, adminId, pdfHash, request }: PrintedInvoice,
  ): Promise<boolean> {
    try {
      return await withDeadlockRetry(() =>
        this.db.db.transaction(async (dbtx) => {
          // The request below references this user: his row before the transaction's.
          await lockUserRowFirst(dbtx, request.userId)
          const [linked] = await dbtx
            .update(transactions)
            .set({ invoiceDocumentId: documentId, updatedAt: new Date() })
            .where(
              and(
                eq(transactions.id, tx.id),
                isNull(transactions.invoiceDocumentId),
                eq(transactions.status, tx.status),
                eq(transactions.amount, tx.amount),
                eq(transactions.currency, tx.currency),
                sameStoredTxDate(tx.txDate),
              ),
            )
            .returning({ id: transactions.id })
          await dbtx.insert(invoiceSignatures).values({
            transactionId: tx.id,
            signerRole: 'COMPANY',
            signerId: adminId,
            pdfHash,
            method: 'AUTO_COMPANY',
            // ip/user-agent NULL for auto-sign — recorded explicitly so a future
            // query "show only manual signatures" stays trivial.
            ipAddress: null,
            userAgent: null,
            voidedAt: linked ? null : new Date(),
          })
          if (linked) {
            // The service only logs a failed email row. Closing a savepoint after it throws,
            // where the outer COMMIT would undo the link and still report success.
            await dbtx.transaction((savepoint) =>
              this.notificationsService.createInTx(savepoint, {
                userId: request.userId,
                type: 'INVOICE_SIGN_REQUIRED',
                title: NOTIFICATION_TITLES.INVOICE_SIGN_REQUIRED,
                data: { amount: request.amount, currency: request.currency },
                // The popup drops the request once the transaction is in the trash.
                subjectType: 'TRANSACTION',
                subjectId: tx.id,
                link: `/documents?category=INVOICE&openTx=${tx.id}`,
              }),
            )
            return true
          }
          // A savepoint: a failure here must not take the voided signature with it.
          await this.discard(tx.id, documentId, () =>
            dbtx.transaction((savepoint) =>
              this.documentsService.softDeleteInternal(documentId, adminId, savepoint),
            ),
          )
          return false
        }),
      )
    } catch (err) {
      await this.discard(tx.id, documentId, async () => {
        // The commit may have succeeded although its answer was lost.
        const [linked] = await this.db.db
          .select({ id: transactions.id })
          .from(transactions)
          .where(eq(transactions.invoiceDocumentId, documentId))
          .limit(1)
        if (!linked) await this.documentsService.softDeleteInternal(documentId, adminId)
      })
      throw err
    }
  }

  private async discard(
    transactionId: string,
    documentId: string,
    softDelete: () => Promise<void>,
  ): Promise<void> {
    try {
      await softDelete()
    } catch (err) {
      // Ids and the error's name only: its message may quote row data.
      this.logger.error(
        `invoice doc=${documentId} of tx=${transactionId} was not linked and could not be discarded (${errorName(err)})`,
      )
    }
  }
}
