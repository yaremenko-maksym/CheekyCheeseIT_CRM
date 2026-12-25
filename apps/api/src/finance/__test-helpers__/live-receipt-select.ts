/**
 * `select` of a write-transaction double that answers only the live-receipt lock
 * (`assertReceiptDocumentLive`): the document exists and is not deleted. The journal read
 * (`isEarlierReceipt`) finds nothing. Awaited directly (what became of a row the UPDATE did not
 * match): the row is gone.
 */
export const liveReceiptSelect = () => ({
  from: () => ({
    where: () => Object.assign(Promise.resolve([]), { for: async () => [{}] }),
    innerJoin: () => ({ where: () => ({ limit: async () => [] }) }),
  }),
})
