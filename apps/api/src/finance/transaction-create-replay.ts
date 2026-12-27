import { ForbiddenException, HttpException, HttpStatus } from '@nestjs/common'
import { and, eq } from 'drizzle-orm'
import { amountsDiffer } from '@crm/shared'
import { apiError } from '../common/api-error'
import type { DatabaseService } from '../database/database.service'
import { transactions } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { assertManagerProjectInScope } from './manager-cash-write.policy'
import { formatTransactionBusinessDate } from './transaction-date.util'

type TransactionRow = typeof transactions.$inferSelect

/**
 * What the caller submitted, under the column that stores it, as the create path would store it.
 * A field left `undefined` was not submitted (the server chose the stored value) and is not
 * compared; `null` is a value. `amount` is the submitted number, `txDate` the submitted
 * `YYYY-MM-DD` day. Never put a server-derived value here: it can differ on an honest retry.
 */
export type SubmittedTransaction = {
  amount?: number
  txDate?: string | null | undefined
} & {
  [
    K in
      | 'currency'
      | 'senderId'
      | 'receiverId'
      | 'receiverLabel'
      | 'projectId'
      | 'managerId'
      | 'fundingSource'
      | 'expenseCategory'
      | 'expenseScope'
      | 'notes'
      | 'receiptDocumentId'
      | 'receiptExternalUrl'
      | 'txHash'
  ]?: TransactionRow[K] | undefined
}

/** Postgres stores a uuid in lower case, the request may carry it in upper case. */
const UUID_COLUMNS = new Set([
  'senderId',
  'receiverId',
  'projectId',
  'managerId',
  'receiptDocumentId',
])

function isSameSubmission(row: TransactionRow, submitted: SubmittedTransaction): boolean {
  const { amount, txDate, ...columns } = submitted
  if (amount !== undefined && amountsDiffer(amount, Number(row.amount))) return false
  if (txDate && txDate !== formatTransactionBusinessDate(row.txDate)) return false
  return Object.entries(columns).every(([column, value]) => {
    if (value === undefined) return true
    const sent = UUID_COLUMNS.has(column) ? (value?.toLowerCase() ?? null) : value
    return sent === row[column as keyof TransactionRow]
  })
}

/** 409 in the envelope of the salary path (`salary-creation-intent.ts`). */
function replayConflict(reason: 'DELETED' | 'INTENT_MISMATCH', existingTransactionId: string) {
  const envelope = apiError('FINANCE_CREATE_IDEMPOTENCY_CONFLICT', HttpStatus.CONFLICT, { reason })
  return new HttpException(
    { ...(envelope.getResponse() as Record<string, unknown>), reason, existingTransactionId },
    HttpStatus.CONFLICT,
  )
}

/**
 * A refusal behind the locks of a create. The first submit of the key may have committed since the
 * early lookup, so the route looks the key up again: a replay answers with its row, not a refusal.
 * An error of that lookup goes to the caller: whether an income was booked is unknown then, and a
 * refusal would say it was not.
 */
export const isLockedRefusal = (err: unknown): boolean => err instanceof HttpException

/**
 * The row an earlier create with this key wrote, or nothing. The order of the refusals matters:
 * another user's row answers 403 before anything about its state or data is compared.
 */
export async function findTransactionCreateReplay(
  db: DatabaseService['db'] | DrizzleTx,
  type: 'EXPENSE' | 'ADMIN_INCOME' | 'ADMIN_TRANSFER' | 'COMPANY_DEPOSIT' | 'MANAGER_PAYOUT',
  idempotencyKey: string,
  actor: { id: string; role: string },
  submitted: SubmittedTransaction,
): Promise<TransactionRow | undefined> {
  const row = await db.query.transactions.findFirst({
    where: and(eq(transactions.type, type), eq(transactions.idempotencyKey, idempotencyKey)),
  })
  if (!row) return undefined
  // The key names an intent belonging to the caller who created it.
  if (row.createdBy !== actor.id) throw new ForbiddenException()
  // The expense route checks a MANAGER's project only inside its write, which a replay never
  // reaches: a row of a project he no longer manages gets the same scope 403 here.
  if (row.projectId) await assertManagerProjectInScope(db, actor, row.projectId)
  // The caller would get a success for a record that no longer counts.
  if (row.deletedAt) throw replayConflict('DELETED', row.id)
  // Owner decision 2026-12-12 (SR-M-3): the same key with other data is refused, not replayed.
  if (!isSameSubmission(row, submitted)) throw replayConflict('INTENT_MISMATCH', row.id)
  return row
}
