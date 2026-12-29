import type { SessionUser } from '@crm/shared'
import type { Transaction } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { isInternalCompanySide, isTxDateLocked } from './finance-predicates.util'
import {
  isManagerOwnReceipt,
  isManagerPayKeepingReceipt,
  isManagerReceiptBindable,
  isManagerSalaryRow,
  isSalaryProjectHidden,
  managerConfirmablePayoutIds,
  managerSettleableIouIds,
  type ManagerRowFacts,
} from './manager-cash-write.policy'
import { LEGACY_LAST_PERIOD_MONTH } from './period-month.util'

export type TxWithRelations = Transaction & {
  // task-counterparty-role-masking: `role` is joined so mapTx can tell whether
  // a party is an ADMIN partner (Максим/Константин) and mask their identity for
  // non-privileged viewers. Nullable to stay resilient if a legacy row points
  // at a since-deleted user (the relation resolves to null).
  sender: { displayName: string; role: string } | null
  // `archivedAt` is loaded only by the reads a MANAGER reaches (fix round 6, SO-3); absent elsewhere.
  receiver: { displayName: string; role: string; archivedAt?: Date | null } | null
  // `archivedAt` (D-PAYEE) and `managerId` are loaded only by the reads a MANAGER reaches; absent elsewhere.
  project: { name: string; archivedAt?: Date | null; managerId?: string | null } | null
  // Fix round 5 (SO-1): loaded only by the reads a MANAGER reaches, for `isManagerOwnReceipt`;
  // absent elsewhere (fails closed).
  receiptDocument?: { uploadedBy: string } | null
  receiptAttachActorId?: string | null
  // D-RECEIPT: loaded only by the reads a MANAGER reaches (`managerPaidRowSql`); absent elsewhere (fails closed).
  paidByHim?: boolean | null
  // Set by `mapTxsForManagerRead` only; absent elsewhere (fails closed).
  canConfirmPayout?: boolean
  canSettlePendingPayout?: boolean
  payoutRequest?: {
    seniorId: string
    incomeAmount: string
    payableAmount: string
    seniorSharePercent: number | null
    seniorSharePercentSource?: 'PROJECT' | 'TEAM' | 'USER_DEFAULT' | null
  } | null
}

/**
 * RBAC view-masking mapper: shapes a transaction row into the DTO for a given
 * viewer. Pure (no instance state); the masking decisions below are the core
 * identity-redaction surface of the finance module.
 */
export function mapTx(tx: TxWithRelations, viewer: SessionUser) {
  const hidesSeniorSnapshot = tx.type === 'DROP_INCOME' || tx.type === 'ADMIN_INCOME'
  // Only ADMIN may see the real identity of an internal company
  // party. All other roles get the brand + null id (RBAC, not CSS-hiding).
  const privileged = viewer.role === 'ADMIN'

  const senderMasked =
    !privileged &&
    isInternalCompanySide(tx.senderId, tx.senderLabel, tx.sender?.role, tx.fundingSource)
  const receiverMasked =
    !privileged &&
    isInternalCompanySide(tx.receiverId, tx.receiverLabel, tx.receiver?.role, tx.fundingSource)

  return {
    id: tx.id,
    type: tx.type,
    status: tx.status,
    amount: tx.amount,
    currency: tx.currency,
    // task-salary-pay-amount — the OBLIGATION this row settled, kept
    // alongside the FACT of the payment above (`amount`/`currency`).
    // Deliberately NOT masked: these are the same amount that `amount`
    // already exposes to this viewer, merely in its pre-payment
    // denomination — masking one without the other would only make the two
    // numbers contradict each other. Counterparty masking (who paid whom)
    // is unaffected. NULL on every row not paid through this flow.
    originalAmount: tx.originalAmount,
    originalCurrency: tx.originalCurrency,
    exchangeRate: tx.exchangeRate,
    // task-cascade-preview-ui (task 5) — the settle accumulator (task 1, PR
    // #599) reaches the operator, unmasked.
    //
    // SR-M-2 (security-review): the reason is NOT «same rule as the triplet
    // above». That analogy broke inside task 5 itself — the triplet is gated
    // behind `privileged` in the detail dialog while this figure is shown to
    // everyone — so leaning on it would read as permission to whoever adds
    // the next money field.
    //
    // The reason that holds is checkable: THE VIEWER IS A PARTY TO THIS ROW.
    // Every non-privileged path scopes rows on senderId/receiverId before
    // `mapTx` runs (findAll's role filters, findOne's visibility assertions,
    // findPayoutRequest's creditor filter), so this says how much of the
    // viewer's OWN money has left the account. It carries no counterparty
    // identity, and masking it while `amount` stays visible would only set
    // the two figures against each other on one screen. The premise is pinned
    // negatively by SE-6/SE-7 in
    // `transaction-settled-exposure.unit.spec.ts`, so widening a caller goes
    // red instead of silently carrying the accumulator along.
    settledAmount: tx.settledAmount,
    settledCurrency: tx.settledCurrency,
    senderId: senderMasked ? null : tx.senderId,
    senderLabel: senderMasked ? 'CheekyCheeseIT' : tx.senderLabel,
    senderName: senderMasked ? null : (tx.sender?.displayName ?? null),
    receiverId: receiverMasked ? null : tx.receiverId,
    receiverLabel: receiverMasked ? 'CheekyCheeseIT' : tx.receiverLabel,
    receiverName: receiverMasked ? null : (tx.receiver?.displayName ?? null),
    projectId: tx.projectId,
    projectName: tx.project?.name ?? null,
    payoutRequestId: tx.payoutRequestId,
    // security-review PR #443 (MED-1, round 4): expose the SAME origin
    // marker settleByAdmin's HIGH-1/MED-B guard authoritatively reads
    // (pending-settlement.service.ts), so the settle dialog can mirror the
    // server's actual decision instead of re-deriving a weaker,
    // FK-dependent approximation from payoutRequestId.
    dropCascadeOrigin: tx.dropCascadeOrigin,
    payoutRequest: tx.payoutRequest ?? null,
    // Manager-role plan PR 5b: DROP_INCOME / ADMIN_INCOME rows now keep a senior% snapshot for the
    // payout. It is not their own share (the web reads this field as the row's share), so the DTO
    // keeps them null as before.
    seniorSharePercent: hidesSeniorSnapshot ? null : tx.seniorSharePercent,
    // task-team-senior-share-override. Snapshot source of the % above.
    // Legacy rows (created before column existed) return null and the UI
    // hides the source badge.
    seniorSharePercentSource: hidesSeniorSnapshot
      ? null
      : (((
          tx as Transaction & {
            seniorSharePercentSource?: string | null
          }
        ).seniorSharePercentSource ?? null) as 'PROJECT' | 'TEAM' | 'USER_DEFAULT' | null),
    receiptDocumentId: tx.receiptDocumentId,
    receiptExternalUrl: tx.receiptExternalUrl,
    txHash: tx.txHash,
    // task-onchain-payment-integrity. On-chain SENDER of the transfer behind
    // this row (payout settlement / company deposit) — recorded for audit,
    // never a gate. ADMIN only: it is investigation data, and the
    // same masking rationale as the counterparty/validatedBy fields applies
    // (a raw wallet address of another party must not leak to SENIOR/DROP).
    txFromAddress: privileged
      ? ((tx as Transaction & { txFromAddress?: string | null }).txFromAddress ?? null)
      : null,
    // RBAC identity-masking (follow-up to createdBy masking, security review
    // PR #385; same class as counterparty masking, PR #384). `validatedBy` is
    // the audit UUID of the validator — validation is ADMIN-only
    // (`PATCH /transactions/:id/validate` is @Roles('ADMIN')), so
    // a non-privileged viewer is NEVER the validator and the raw admin UUID
    // would otherwise leak on their own VALIDATED rows (e.g. a SENIOR seeing
    // which admin approved their SENIOR_INCOME). Disclose the real id ONLY to
    // ADMIN; for every other viewer strip it. Mirrors the
    // `createdBy` self-preserve form below for consistency (the
    // `=== viewer.id` branch never fires for validatedBy in practice — kept so
    // the two audit fields stay structurally identical and no future
    // self-validation path can silently leak).
    validatedBy: privileged || tx.validatedBy === viewer.id ? tx.validatedBy : null,
    validatedAt: tx.validatedAt ? tx.validatedAt.toISOString() : null,
    rejectionReason: tx.rejectionReason,
    notes: tx.notes,
    salaryMonth: tx.salaryMonth,
    txDate: tx.txDate.toISOString(),
    // UX-M-2 / QA-LOW-3 — the admin edit form disables the date on a row the
    // guard would refuse. Allowlist: only ADMIN (the one role that can move a
    // date) gets the real answer; everyone else gets `false`, so the flag can
    // never act as a proxy for a lock cause hidden from them.
    isDateLocked: viewer.role === 'ADMIN' && isTxDateLocked(tx),
    // Drop role - phase 2. Optional explicit recipient — populated on
    // PAYOUT_DROP today; null on every legacy row. Exposing on the DTO so
    // the frontend list/detail views can distinguish drop payouts cleanly.
    recipientId: (tx as Transaction & { recipientId?: string | null }).recipientId ?? null,
    // RBAC identity-masking (follow-up to counterparty masking, security
    // review PR #384). `createdBy` is the audit UUID of the registrar — an
    // ADMIN on virtually every row, or the SENIOR/DROP themselves
    // on self-declared income (createSeniorIncome / createDropIncome stamp
    // createdBy = receiverId = self). Disclose the real id ONLY to
    // ADMIN; for every other viewer strip it so a
    // SENIOR/JUNIOR/DROP/HR can never harvest which admin booked a payout.
    //
    // Exception — the viewer's OWN id is preserved: it leaks nothing (they
    // already know it) and it keeps the frontend author gate working
    // (`canAttachReceipt` treats `createdBy === currentUserId` as the author,
    // who may attach/replace a receipt on their own self-declared income).
    // A blank null here would silently remove that affordance for SENIOR/DROP.
    createdBy: privileged || tx.createdBy === viewer.id ? tx.createdBy : null,
    createdAt: tx.createdAt.toISOString(),
    updatedAt: tx.updatedAt.toISOString(),
    // task-soft-delete-and-money-audit. No masking needed here: mapTx only
    // ever receives a deleted row for a privileged (ADMIN)
    // viewer — findAll's default query excludes deleted rows for everyone,
    // findOne's assertVisibleDespiteDeletion 404s a non-privileged caller
    // BEFORE mapTx is ever reached.
    deletedAt: tx.deletedAt ? tx.deletedAt.toISOString() : null,
    deletedBy: tx.deletedBy ?? null,
    deletionReason: tx.deletionReason ?? null,
    // Manager-role plan PR 5c (AC 2, AC 4). ADMIN only, null for every other viewer: the expense
    // classification is management data. A MANAGER also
    // gets null through the `mapTxForManager` allowlist.
    expenseCategory: privileged ? (tx.expenseCategory ?? null) : null,
    expenseScope: privileged ? (tx.expenseScope ?? null) : null,
    // The dialog that changes them shows what is stored now (backlog 587).
    managerId: privileged ? (tx.managerId ?? null) : null,
    managerSharePercent: privileged ? (tx.managerSharePercent ?? null) : null,
  }
}

/**
 * The `ManagerRowFacts` of a loaded row: a project that was not loaded reads as `undefined`; a
 * receipt file whose uploader was not loaded reads as `null`, which is never his.
 */
function managerRowFacts(tx: TxWithRelations): ManagerRowFacts {
  return {
    ...tx,
    projectArchivedAt: tx.project?.archivedAt,
    receiverArchivedAt: tx.receiver?.archivedAt,
    receiverRole: tx.receiver?.role,
    projectManagerId: tx.project?.managerId,
    receiptUploadedBy: tx.receiptDocument?.uploadedBy ?? null,
    receiptAttachActorId: tx.receiptAttachActorId,
  }
}

/**
 * Every row a MANAGER reads (`managerReadScope`: rows with his snapshot, his own party cash rows, and
 * the salaries he may pay or paid) reaches him stripped of counterparties. Allowlist projection (security-review
 * pattern 3): every key of the full DTO starts as null and only the fields named below are copied
 * back — the amount, its denomination, the status, the project and the dates, plus the row-gated
 * fields (the party names, `createdBy`, the receipt pair). A field added to `mapTx` later reaches
 * him as null until it is named here. Keys stay present because the web schema requires them;
 * `isDateLocked` is the one non-nullable flag and is `false` for every non-ADMIN already.
 */
export function mapTxForManager(tx: TxWithRelations, viewer: SessionUser) {
  const full = mapTx(tx, viewer)
  const facts = managerRowFacts(tx)
  // Fail closed for any other viewer this projection might ever be handed.
  const isManager = viewer.role === 'MANAGER'
  // Fix round 5 (SO-1, Master A1): the receipt only where he bound it himself.
  const ownReceipt = isManager && isManagerOwnReceipt(facts, viewer.id)
  // Fix round 5 (QA-LOW-5, Master A1): his own handover names both parties, himself and the ADMIN
  // he picked in the form; ids stay masked.
  const ownHandover = isManager && tx.type === 'ADMIN_TRANSFER' && tx.senderId === viewer.id
  // Fix round 6 (QA-LOW-7): an expense he authored and paid himself names him as its sender and
  // keeps its category (the receiver label); every other expense hides both the payer and the category.
  const ownExpense =
    isManager &&
    tx.type === 'EXPENSE' &&
    tx.deletedAt === null &&
    tx.createdBy === viewer.id &&
    tx.senderId === viewer.id
  const adminPaidExpense =
    tx.type === 'EXPENSE' &&
    isInternalCompanySide(tx.senderId, tx.senderLabel, tx.sender?.role, tx.fundingSource)
  const hideProject = isSalaryProjectHidden(facts, viewer.id)
  const blank = Object.fromEntries(Object.keys(full).map((k) => [k, null])) as {
    [K in keyof typeof full]: null
  }
  return {
    ...blank,
    id: full.id,
    type: full.type,
    status: full.status,
    amount: full.amount,
    currency: full.currency,
    originalAmount: full.originalAmount,
    originalCurrency: full.originalCurrency,
    exchangeRate: full.exchangeRate,
    projectId: hideProject ? null : full.projectId,
    projectName: hideProject ? null : full.projectName,
    senderId: ownExpense ? viewer.id : null,
    senderName: ownHandover || ownExpense ? (tx.sender?.displayName ?? null) : null,
    // Owner 2026-12-27: an expense an ADMIN paid names the company, never the person.
    senderLabel: isManager && adminPaidExpense ? 'CheekyCheeseIT' : null,
    receiverLabel: ownExpense ? full.receiverLabel : null,
    // Owner D-PAYEE / D-PAY-SCOPE: the receiver of a salary he may pay.
    receiverName:
      isManager && isManagerSalaryRow(facts, viewer.id)
        ? full.receiverName
        : ownHandover
          ? (tx.receiver?.displayName ?? null)
          : null,
    // His own authorship only (the web attach gate).
    createdBy: isManager && tx.deletedAt === null && tx.createdBy === viewer.id ? viewer.id : null,
    receiptDocumentId: ownReceipt ? full.receiptDocumentId : null,
    receiptExternalUrl: ownReceipt ? full.receiptExternalUrl : null,
    // Fix round 6 (SO-2 = CR-L-1 = QA-MED-6): the server's answer to "may he attach here", from the
    // one predicate the attach path and the RECEIPT upload gate use; the web shows the control on it.
    canAttachReceipt: isManager && isManagerReceiptBindable(facts, viewer.id, 'attach'),
    // Fix round 7 (owner decision 2026-12-08): his pay or settle keeps the receipt on this row (one he
    // did not bind); the web then asks for none. The flag names no receipt field (D-RECEIPT).
    payKeepsReceipt: isManager && isManagerPayKeepingReceipt(facts, viewer.id),
    // QA-LOW-5 (#1721): the answer of the scope check that refuses the confirmation itself.
    canConfirmPayout: isManager && tx.canConfirmPayout === true,
    // #1721: the same for the settle of a senior's or a drop's pending payout.
    canSettlePendingPayout: isManager && tx.canSettlePendingPayout === true,
    salaryMonth: full.salaryMonth,
    txDate: full.txDate,
    validatedAt: full.validatedAt,
    isDateLocked: false,
    createdAt: full.createdAt,
    updatedAt: full.updatedAt,
    adminPeriod: false,
  }
}

/**
 * Former partner history (design 2026-12-12 §5.1): a row up to `LEGACY_LAST_PERIOD_MONTH` reaches a
 * former partner marked `adminPeriod: true` and with no action affordance: the row is read-only for
 * him (every write path keeps `managerMoneyScope`). Only `mapTxForManagerRead` calls it, for exactly
 * those rows.
 *
 * Allowlist projection, like `mapTxForManager` (fix round 1, F1): every key of the full DTO starts as
 * null; the `mapTxForManager` base fields are copied back, plus only what he saw as an ADMIN and
 * needs to read the row: both parties (ids, labels and names, unmasked, read from the row itself), the
 * notes, the hash and the receipt (document or external link). Audit and management data (`txFromAddress`, `validatedBy`,
 * `createdBy`, the expense classification, the cascade origin) stays null,
 * and a field added to `mapTx` later reaches him as null until it is named here.
 */
export function mapTxForFormerPartnerHistory(tx: TxWithRelations, viewer: SessionUser) {
  const full = mapTx(tx, viewer)
  const blank = Object.fromEntries(Object.keys(full).map((k) => [k, null])) as {
    [K in keyof typeof full]: null
  }
  return {
    ...blank,
    id: full.id,
    type: full.type,
    status: full.status,
    amount: full.amount,
    currency: full.currency,
    originalAmount: full.originalAmount,
    originalCurrency: full.originalCurrency,
    exchangeRate: full.exchangeRate,
    projectId: full.projectId,
    projectName: full.projectName,
    senderId: tx.senderId,
    senderLabel: tx.senderLabel,
    senderName: tx.sender?.displayName ?? null,
    receiverId: tx.receiverId,
    receiverLabel: tx.receiverLabel,
    receiverName: tx.receiver?.displayName ?? null,
    notes: tx.notes,
    txHash: tx.txHash,
    receiptDocumentId: tx.receiptDocumentId,
    receiptExternalUrl: tx.receiptExternalUrl,
    createdBy: null,
    canAttachReceipt: false,
    payKeepsReceipt: false,
    canConfirmPayout: false,
    canSettlePendingPayout: false,
    salaryMonth: full.salaryMonth,
    txDate: full.txDate,
    validatedAt: full.validatedAt,
    isDateLocked: false,
    createdAt: full.createdAt,
    updatedAt: full.updatedAt,
    adminPeriod: true,
  }
}

/** A MANAGER's row: the history allowlist when he is a former partner and the row is pre-cutoff. */
export function mapTxForManagerRead(
  tx: TxWithRelations,
  viewer: SessionUser,
  formerPartner: boolean,
) {
  return formerPartner && isAdminPeriodRow(tx)
    ? mapTxForFormerPartnerHistory(tx, viewer)
    : mapTxForManager(tx, viewer)
}

/**
 * The rows a MANAGER's list or single read returns. The one place that loads `canConfirmPayout` and
 * `canSettlePendingPayout`, each in one query for all rows, so both reads give a row the same answer.
 */
export async function mapTxsForManagerRead(
  conn: Pick<DrizzleTx, 'select'>,
  txs: readonly TxWithRelations[],
  viewer: SessionUser,
  formerPartner: boolean,
) {
  const confirmable = await managerConfirmablePayoutIds(conn, viewer, txs)
  const settleable = await managerSettleableIouIds(conn, viewer, txs)
  return txs.map((tx) =>
    mapTxForManagerRead(
      {
        ...tx,
        canConfirmPayout: confirmable.has(tx.id),
        canSettlePendingPayout: settleable.has(tx.id),
      },
      viewer,
      formerPartner,
    ),
  )
}

export function isAdminPeriodRow(tx: Pick<Transaction, 'periodMonth'>): boolean {
  return tx.periodMonth <= LEGACY_LAST_PERIOD_MONTH
}
