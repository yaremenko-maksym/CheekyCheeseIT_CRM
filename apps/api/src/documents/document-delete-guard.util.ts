import { HttpStatus } from '@nestjs/common'
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'

import { apiError } from '../common/api-error'
import { documents, transactionAuditLog } from '../database/schema'
// Raw table on purpose: a permanent delete must also see a deleted transaction, which can be restored.
// Only the existence of a link is read, no transaction data leaves this file.
// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import { transactions } from '../database/schema'
import type { DrizzleTx } from '../database/types'

/**
 * Locks the document row for a delete. A transaction that takes the document as its receipt or
 * invoice holds a foreign key lock on this row, so the check that follows cannot miss it.
 */
export async function lockDocumentForDelete(
  tx: DrizzleTx,
  docId: string,
): Promise<typeof documents.$inferSelect> {
  const [doc] = await tx.select().from(documents).where(eq(documents.id, docId)).for('update')
  if (!doc) throw apiError('DOCUMENT_NOT_FOUND', HttpStatus.NOT_FOUND)
  return doc
}

/** The two keys of a journal entry that name an earlier receipt, see `isEarlierReceipt`. */
const replaced = sql<string | null>`${transactionAuditLog.metadata}->>'oldDocId'`
const reopened = sql<string | null>`${transactionAuditLog.metadata}->'before'->>'receiptDocumentId'`

/** The transactions that hold one of `docIds` as their receipt or their invoice. */
function linksTo(docIds: string[], scope?: 'live') {
  return and(
    or(
      inArray(transactions.receiptDocumentId, docIds),
      inArray(transactions.invoiceDocumentId, docIds),
    ),
    scope === 'live' ? isNull(transactions.deletedAt) : undefined,
  )
}

/** The journal entries that name one of `docIds`, joined with their transaction. */
function journalNames(docIds: string[], scope?: 'live') {
  return and(
    or(inArray(replaced, docIds), inArray(reopened, docIds)),
    scope === 'live' ? isNull(transactions.deletedAt) : undefined,
  )
}

/**
 * Refuses a delete of the receipt or the invoice of a transaction, or of an earlier receipt of it.
 * Call it after `lockDocumentForDelete`, in the same database transaction. `live` ignores a deleted
 * transaction. The link is read before the journal: a write that takes the link away commits its
 * journal entry with it, so one of the two reads finds it.
 * The transaction row is read without a lock: voiding an invoice locks the transaction first and
 * the document second.
 */
export async function assertNotOwnedByTransaction(
  tx: DrizzleTx,
  docId: string,
  scope?: 'live',
): Promise<void> {
  const [owner] = await tx
    .select({ id: transactions.id })
    .from(transactions)
    .where(linksTo([docId], scope))
    .limit(1)
  if (owner || (await isEarlierReceipt(tx, docId, scope))) {
    throw apiError('DOCUMENT_OWNED_BY_TRANSACTION', HttpStatus.CONFLICT)
  }
}

/**
 * The journal names the document as a receipt that a transaction had before: the proof of a payment
 * that was reopened and settled again (`before`), or a receipt that was replaced (`oldDocId`).
 * `docId` is the stored id, the journal keeps it as text.
 */
export async function isEarlierReceipt(
  tx: Pick<DrizzleTx, 'select'>,
  docId: string,
  scope?: 'live',
): Promise<boolean> {
  const [entry] = await tx
    .select({ id: transactionAuditLog.id })
    .from(transactionAuditLog)
    .innerJoin(transactions, eq(transactions.id, transactionAuditLog.targetId))
    .where(journalNames([docId], scope))
    .limit(1)
  return entry !== undefined
}

/**
 * The documents of `docIds` that `assertNotOwnedByTransaction` would refuse to delete permanently, so
 * that a list does not offer that delete. Two reads whatever the length of the list, without a lock:
 * the links before the journal, for the same reason as there.
 */
export async function findHeldByTransaction(
  db: Pick<DrizzleTx, 'select'>,
  docIds: string[],
): Promise<Set<string | null>> {
  if (docIds.length === 0) return new Set()
  const links = await db
    .select({ receipt: transactions.receiptDocumentId, invoice: transactions.invoiceDocumentId })
    .from(transactions)
    .where(linksTo(docIds))
  const entries = await db
    .select({ replaced, reopened })
    .from(transactionAuditLog)
    .innerJoin(transactions, eq(transactions.id, transactionAuditLog.targetId))
    .where(journalNames(docIds))
  return new Set([
    ...links.flatMap((l) => [l.receipt, l.invoice]),
    ...entries.flatMap((e) => [e.replaced, e.reopened]),
  ])
}
