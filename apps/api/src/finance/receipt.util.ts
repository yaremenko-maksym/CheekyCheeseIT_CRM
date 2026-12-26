import { HttpStatus } from '@nestjs/common'
import { and, eq, isNull } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { apiError } from '../common/api-error'
import { uniqueViolationConstraint } from '../database/pg-errors'
import * as schema from '../database/schema'
import { documents, transactions } from '../database/schema'
import type { DrizzleTx } from '../database/types'

type Db = NodePgDatabase<typeof schema>

/**
 * task-receipts-backend. Shared receipt-document bind guard — the SINGLE
 * implementation used by TransactionsService (create/update flows + the generic
 * attach/replace endpoint) and PendingSettlementService (senior/drop IOU settle
 * with an ADMIN_PERSONAL file receipt). Extracted so the ownership + category
 * check never drifts between call-sites (DRY).
 *
 * Rules:
 *   - the document must exist (404 otherwise);
 *   - it must be a RECEIPT (400 otherwise — cannot bind an arbitrary document);
 *   - it must be owned by the expected owner:
 *       - `opts.expectedOwnerId` when provided (ADMIN binding a RECEIPT owned by
 *         the transaction receiver), else the caller themselves.
 */
export async function assertReceiptDocumentBindable(
  db: Db,
  docId: string,
  currentUser: { id: string },
  opts: { expectedOwnerId?: string } = {},
): Promise<void> {
  const doc = await db.query.documents.findFirst({ where: eq(documents.id, docId) })

  if (!doc) throw apiError('FINANCE_RECEIPT_DOCUMENT_NOT_FOUND', HttpStatus.NOT_FOUND)
  if (doc.category !== 'RECEIPT') {
    throw apiError('FINANCE_RECEIPT_DOCUMENT_WRONG_CATEGORY', HttpStatus.BAD_REQUEST)
  }

  const expectedOwner = opts.expectedOwnerId ?? currentUser.id
  if (doc.ownerId !== expectedOwner) {
    throw apiError('FINANCE_RECEIPT_DOCUMENT_NOT_OWNED', HttpStatus.FORBIDDEN)
  }
}

/**
 * A deleted document cannot be the receipt of a transaction (404, the write rolls back). Call it
 * inside the write transaction, right AFTER the write that sets the link: the foreign key has
 * locked the document row there already, so this lock adds no new lock order. `FOR SHARE` waits
 * for a delete that is still open and then sees its result; a delete that comes later waits for
 * this transaction and sees the link.
 */
export async function assertReceiptDocumentLive(
  dbtx: Pick<DrizzleTx, 'select'>,
  docId: string | null | undefined,
): Promise<void> {
  if (!docId) return
  const [doc] = await dbtx
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.id, docId), isNull(documents.deletedAt)))
    .for('share')
  if (!doc) throw apiError('FINANCE_RECEIPT_DOCUMENT_NOT_FOUND', HttpStatus.NOT_FOUND)
}

type ReceiptRef = { receiptDocumentId: string | null; receiptExternalUrl: string | null }

/**
 * The receipt on the row a pay is about to write. The lock (the one the write takes itself) makes
 * it the receipt the write finds, so one attached after the checks of the pay is seen too.
 */
export async function lockStoredReceipt(
  tx: Pick<DrizzleTx, 'select'>,
  transactionId: string,
): Promise<ReceiptRef | undefined> {
  const [row] = await tx
    .select({
      receiptDocumentId: transactions.receiptDocumentId,
      receiptExternalUrl: transactions.receiptExternalUrl,
    })
    .from(transactions)
    .where(eq(transactions.id, transactionId))
    .for('no key update')
  return row
}

/** The receipt a pay replaced, for its journal entry. `written` null: the pay kept the row's own. */
export function replacedReceipt(stored: ReceiptRef | undefined, written: ReceiptRef | null) {
  const replaced = (key: keyof ReceiptRef) =>
    written && stored?.[key] && stored[key] !== written[key] ? stored[key] : null
  return { oldDocId: replaced('receiptDocumentId'), oldExtUrl: replaced('receiptExternalUrl') }
}

/**
 * `uq_transactions_receipt_document_id` refused a create: the receipt file is bound to another
 * transaction (one file proves one transaction). The create paths throw this once a replay by
 * idempotency key has found nothing, so it never hides a retry of the same create.
 */
export function receiptAlreadyBound() {
  return apiError('FINANCE_RECEIPT_DOCUMENT_ALREADY_BOUND', HttpStatus.CONFLICT)
}

/** The write was refused by `uq_transactions_receipt_document_id`. */
export function isReceiptAlreadyBound(err: unknown): boolean {
  return uniqueViolationConstraint(err) === 'uq_transactions_receipt_document_id'
}

/** For a write with no idempotency key to replay: the receipt refusal becomes the 409. */
export function rethrowReceiptAlreadyBound(err: unknown): never {
  if (isReceiptAlreadyBound(err)) throw receiptAlreadyBound()
  throw err
}
