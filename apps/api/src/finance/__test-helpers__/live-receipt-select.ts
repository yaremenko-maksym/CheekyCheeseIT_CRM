/**
 * `select` of a write-transaction double that answers only the live-receipt lock
 * (`assertReceiptDocumentLive`): the document exists and is not deleted.
 */
export const liveReceiptSelect = () => ({
  from: () => ({ where: () => ({ for: async () => [{}] }) }),
})
