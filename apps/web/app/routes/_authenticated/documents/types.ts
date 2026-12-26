import type { DocumentCategory, SessionUser } from '@crm/shared'

export type Role = SessionUser['role']
export type CategoryFilter = DocumentCategory | 'ALL'

/** The route's search params. */
export interface DocumentsSearch {
  /** Opens the preview of this document once the list has it. */
  openDocId?: string | undefined
  /** The category filter the page starts with. */
  category?: DocumentCategory | undefined
  /** Opens the invoice dialog of this transaction. */
  openTx?: string | undefined
}
