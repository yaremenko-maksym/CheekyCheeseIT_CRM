import type { Document, SessionUser } from '@crm/shared'

export interface DocumentRowActions {
  download: boolean
  remove: boolean
  restore: boolean
  hardDelete: boolean
}

/**
 * What the viewer may do with a document; the row menu and the preview read the same answer.
 * Receipts and invoices leave only with their transaction. A contract made by the system
 * (`employee_contract`) is not a stored document, so delete, restore and permanent delete would always answer 404.
 */
export function getDocumentRowActions(
  doc: Document,
  viewer: Pick<SessionUser, 'id' | 'role'>,
): DocumentRowActions {
  const isAdmin = viewer.role === 'ADMIN'
  const deleted = doc.deletedAt !== null
  const stored = doc.source !== 'employee_contract'
  const deletable =
    stored &&
    doc.category !== 'RECEIPT' &&
    doc.category !== 'INVOICE' &&
    (isAdmin || doc.ownerId === viewer.id)
  return {
    download: !deleted,
    remove: !deleted && deletable,
    restore: deleted && isAdmin && stored,
    // The API refuses the permanent delete of a document that a transaction still holds.
    hardDelete: deleted && isAdmin && stored && !doc.heldByTransaction,
  }
}
