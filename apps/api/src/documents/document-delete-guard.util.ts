import { HttpStatus } from '@nestjs/common'
import { and, eq, isNull, or } from 'drizzle-orm'

import { apiError } from '../common/api-error'
import { documents } from '../database/schema'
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

/**
 * Refuses a delete of the receipt or the invoice of a transaction. Call it after
 * `lockDocumentForDelete`, in the same database transaction. `live` ignores a deleted transaction.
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
    .where(
      and(
        or(eq(transactions.receiptDocumentId, docId), eq(transactions.invoiceDocumentId, docId)),
        scope === 'live' ? isNull(transactions.deletedAt) : undefined,
      ),
    )
    .limit(1)
  if (owner) throw apiError('DOCUMENT_OWNED_BY_TRANSACTION', HttpStatus.CONFLICT)
}
