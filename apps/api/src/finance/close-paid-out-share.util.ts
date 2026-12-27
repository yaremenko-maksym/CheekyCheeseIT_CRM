import { HttpStatus, type Logger } from '@nestjs/common'
import { and, eq, sql, type SQL } from 'drizzle-orm'
import type { CurrencyEnum } from '@crm/shared'
import { closesReopenedShare, settledCurrencyMismatch } from '@crm/shared'
import { apiError } from '../common/api-error'
import {
  pendingObligations,
  transactionAuditLog,
  transactions,
  type Transaction,
} from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { finalizeDropPayout } from './pending-settlement-arithmetic.util'
import { settledObligationNote } from './pending-settlement-tx.util'

interface OpenObligation {
  id: string
  status: string
  currency: CurrencyEnum
}

interface PaidOutShareClose {
  shareId: string
  obligation: Pick<OpenObligation, 'id' | 'currency'>
  amount: number
  settledAmount: number
  sharePercent: number | null
  actorId: string
  /** `causedBy`: the row whose edit closed the share. */
  cause: { causedBy: string; directEdit?: true }
  /** Typed in the edit that closes the share: kept instead of the settle note. */
  typedNote?: string | null
  before: {
    amount: number
    type: string
    status: string
    originalAmount: number | null
    originalCurrency: string | null
    exchangeRate: string | null
  }
}

/**
 * Close a reopened share an edit left with nothing to pay, the way a settle with
 * nothing owed would (audit H; owner decisions 2026-12-23 for the cascade and
 * 2026-12-25 for the direct edit). WHETHER to close is `closesReopenedShare`.
 *
 * Every column the settle writes and the reopen rewrote is put back from a
 * stored fact: the status pair, the closed type, the live percent back into
 * `settled_share_percent`, the settle note, and on a drop row the triplet
 * a nothing-owed settle would stamp. The accumulator, payer, date, receipt
 * and funding were never cleared by the reopen and are not touched. Both
 * UPDATEs are scoped to the open state and counted: the caller holds both row
 * locks (obligation first), so zero means the invariant broke.
 */
export async function closePaidOutShare(dbtx: DrizzleTx, close: PaidOutShareClose): Promise<void> {
  const { shareId, obligation, amount, settledAmount, sharePercent, before } = close
  const isDrop = before.type === 'DROP_PENDING_PAYOUT'
  const closedType = isDrop ? 'PAYOUT_DROP' : 'SENIOR_INCOME'
  const closedObligation = await dbtx
    .update(pendingObligations)
    .set({
      status: 'PAID',
      closingTransactionId: shareId,
      amount: String(amount),
      updatedAt: new Date(),
    })
    .where(and(eq(pendingObligations.id, obligation.id), eq(pendingObligations.status, 'PENDING')))
    .returning({ id: pendingObligations.id })
  if (closedObligation.length === 0) {
    throw apiError('FINANCE_SHARE_LEFT_PENDING_DURING_SAVE', HttpStatus.BAD_REQUEST)
  }

  const closedRow = await dbtx
    .update(transactions)
    .set({
      type: closedType,
      status: 'PAID',
      amount: String(amount),
      seniorSharePercent: null,
      seniorSharePercentSource: null,
      dropSharePercent: null,
      dropSharePercentSource: null,
      settledSharePercent: sharePercent,
      ...(isDrop
        ? {
            originalAmount: String(amount),
            originalCurrency: obligation.currency,
            exchangeRate: finalizeDropPayout({
              obligationAmount: amount,
              owedNow: 0,
              paidAmount: 0,
              priorSettledAmount: settledAmount,
            }),
          }
        : {}),
      notes: close.typedNote ?? settledObligationNote(isDrop, obligation.id),
      updatedAt: new Date(),
    })
    .where(and(eq(transactions.id, shareId), eq(transactions.status, 'PENDING_PAYMENT')))
    .returning({ id: transactions.id })
  if (closedRow.length === 0) {
    throw apiError('FINANCE_SHARE_LEFT_PENDING_DURING_SAVE', HttpStatus.BAD_REQUEST)
  }

  await dbtx.insert(transactionAuditLog).values({
    actorId: close.actorId,
    targetId: shareId,
    action: 'CASCADE_CLOSE',
    metadata: {
      obligationId: obligation.id,
      ...close.cause,
      settledAmount,
      sharePercent,
      before: {
        amount: before.amount,
        type: before.type,
        status: before.status,
        originalAmount: before.originalAmount,
        originalCurrency: before.originalCurrency,
        exchangeRate: before.exchangeRate,
      },
      after: { amount, type: closedType, status: 'PAID' },
    },
  })
}

/**
 * task-fix-obligation-amount-divergence (backlog 181, L3 in
 * docs/architecture/2026-08-22-paid-transaction-edit-cascade.md).
 * `pending_obligations.amount` is a SEPARATE stored copy of the exact
 * same number `transactions.amount` gets on a direct edit — bookAdminObligations
 * inserts both rows with the identical share at booking time. The settle-time
 * money gate reads FROM `obligation.amount` while the company-account ledger
 * debits BY `transactions.amount` once the row flips to PAID
 * (company-account-balance.ts `sumLedgerTerms`). Editing only the
 * transactions row would let a future settle check solvency
 * against a stale sum while the ledger debits a different one. Scoped to
 * `status = 'PENDING'` (AC3): a CLOSED obligation's amount is a historical
 * record of a settlement that already happened (L4 in the same doc) and is
 * deliberately out of reach here.
 *
 * security-review round on PR #598 (MED-2, lock-order inversion): call this
 * BEFORE the `transactions` UPDATE — the lock order `settleByAdmin` already
 * takes (its own conditional claim UPDATEs `pending_obligations` first, THEN
 * flips `transactions`). The other way round is an ABBA lock order on the SAME
 * row pair — a Postgres deadlock (40P01) reachable the moment an admin edit
 * and a settle race on the same obligation.
 *
 * Returns the open obligation, now locked by this transaction; `undefined` when
 * the row has none. At most one: `source_transaction_id` is unique among PENDING.
 * No `amount` (an edit of the currency alone): locked and returned, the amount kept.
 * As in the cascade, a share and its open debt stay in one currency: an edit that leaves them
 * apart is refused, and the caller's transaction rolls back.
 */
export async function syncOpenObligation(
  dbtx: DrizzleTx,
  sourceTransactionId: string,
  logger: Logger,
  { amount, rowCurrency }: { amount: number | undefined; rowCurrency: CurrencyEnum },
): Promise<OpenObligation | undefined> {
  const [obligation] = await dbtx
    .update(pendingObligations)
    .set({ ...(amount !== undefined && { amount: String(amount) }), updatedAt: new Date() })
    .where(
      and(
        eq(pendingObligations.sourceTransactionId, sourceTransactionId),
        eq(pendingObligations.status, 'PENDING'),
      ),
    )
    .returning({
      id: pendingObligations.id,
      status: pendingObligations.status,
      currency: pendingObligations.currency,
    })
  if (obligation && obligation.currency !== rowCurrency) {
    logger.warn(
      `Direct edit of ${sourceTransactionId}: obligation currency mismatch ` +
        `(obligation=${obligation.currency}, row=${rowCurrency})`,
    )
    throw apiError('FINANCE_DERIVATIVE_ROW_OBLIGATION_CURRENCY_MISMATCH', HttpStatus.BAD_REQUEST)
  }
  return obligation
}

/**
 * A paid amount in another currency says nothing about what is left of this row, so a changed
 * amount or currency has no answer. Asked by the save and by its preview.
 */
export function assertPaidInRowCurrency(
  row: { settledAmount: number | string | null; settledCurrency: CurrencyEnum | null },
  rowCurrency: CurrencyEnum,
): void {
  if (settledCurrencyMismatch(Number(row.settledAmount), row.settledCurrency, rowCurrency)) {
    throw apiError('FINANCE_DERIVATIVE_ROW_CURRENCY_PAIR_UNRESOLVABLE', HttpStatus.BAD_REQUEST, {
      settledCurrency: row.settledCurrency ?? 'UNKNOWN',
      currency: rowCurrency,
    })
  }
}

/**
 * An amount means nothing without its currency, so an edit that writes either is bound to both
 * as it READ them: an amount or a currency committed since the read refuses the edit. That covers
 * an edit that closes a share, which always changes the amount. An edit that changes neither
 * writes neither and is not bound.
 */
export function amountSnapshotPredicates(
  tx: Pick<Transaction, 'amount' | 'currency'>,
  { amountChanged, currencyChanged }: { amountChanged: boolean; currencyChanged: boolean },
): SQL[] {
  return amountChanged || currencyChanged
    ? [eq(transactions.amount, tx.amount), eq(transactions.currency, tx.currency)]
    : []
}

/**
 * The same bond for the note and the category: an edit that writes one is refused when somebody else
 * changed it since the read, so no edit is lost and the journal names the value that was replaced.
 */
export function textSnapshotPredicates(
  tx: Pick<Transaction, 'notes' | 'receiverLabel'>,
  { notesChanged, receiverLabelChanged }: { notesChanged: boolean; receiverLabelChanged: boolean },
): SQL[] {
  return [
    ...(notesChanged ? [sql`${transactions.notes} IS NOT DISTINCT FROM ${tx.notes}`] : []),
    ...(receiverLabelChanged
      ? [sql`${transactions.receiverLabel} IS NOT DISTINCT FROM ${tx.receiverLabel}`]
      : []),
  ]
}

/** What the direct edit's own UPDATE returns, so the close is decided on the stored row. */
export const EDITED_ROW_COLUMNS = {
  id: transactions.id,
  type: transactions.type,
  amount: transactions.amount,
  currency: transactions.currency,
  settledAmount: transactions.settledAmount,
  settledCurrency: transactions.settledCurrency,
  seniorSharePercent: transactions.seniorSharePercent,
  dropSharePercent: transactions.dropSharePercent,
  notes: transactions.notes,
}

/**
 * Close the share a direct edit has just written, when nothing is left to pay.
 * `stored` is the row as the edit's own UPDATE returned it, so a currency or a
 * figure changed in the same edit is judged as it now stands. Returns whether
 * the share closed.
 */
export async function closeDirectlyEditedShare(
  dbtx: DrizzleTx,
  edit: {
    before: Pick<
      Transaction,
      | 'amount'
      | 'type'
      | 'status'
      | 'originalAmount'
      | 'originalCurrency'
      | 'exchangeRate'
      | 'notes'
    >
    stored: Pick<Transaction, keyof typeof EDITED_ROW_COLUMNS>
    obligation: OpenObligation
    actorId: string
  },
): Promise<boolean> {
  const { before, stored, obligation, actorId } = edit
  const amount = Number(stored.amount)
  const settledAmount = Number(stored.settledAmount)
  if (
    !closesReopenedShare({
      type: stored.type,
      obligation,
      amount,
      currency: stored.currency,
      settledAmount,
      settledCurrency: stored.settledCurrency,
    })
  ) {
    return false
  }
  await closePaidOutShare(dbtx, {
    shareId: stored.id,
    obligation,
    amount,
    settledAmount,
    sharePercent: stored.seniorSharePercent ?? stored.dropSharePercent,
    actorId,
    // The share itself, not another income: the same row as the entry's target.
    cause: { causedBy: stored.id, directEdit: true },
    // A request may carry the stored note back unchanged, as the edit form did with every save
    // before it sent only the changed fields. So only a changed note was typed.
    typedNote: stored.notes?.trim() && stored.notes !== before.notes ? stored.notes : null,
    before: {
      amount: Number(before.amount),
      type: before.type,
      status: before.status,
      originalAmount: before.originalAmount === null ? null : Number(before.originalAmount),
      originalCurrency: before.originalCurrency,
      exchangeRate: before.exchangeRate,
    },
  })
  return true
}
