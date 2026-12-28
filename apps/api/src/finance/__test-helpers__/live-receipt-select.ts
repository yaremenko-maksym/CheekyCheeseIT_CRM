/**
 * `select` of a write-transaction double that answers only the live-receipt lock
 * (`assertReceiptDocumentLive`): the document exists and is not deleted. The journal read
 * (`isEarlierReceipt`) finds nothing. The lock of an ADMIN_TRANSFER receiver
 * (`lockUserRowsFirst`) gets the same row: a live ADMIN.
 */
export const liveReceiptSelect = () => ({
  from: () => ({
    where: () => ({ for: async () => [{ role: 'ADMIN', archivedAt: null }] }),
    innerJoin: () => ({ where: () => ({ limit: async () => [] }) }),
  }),
})
