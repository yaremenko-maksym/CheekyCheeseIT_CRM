import { useQueryClient } from '@tanstack/react-query'
import { msg } from '@lingui/core/macro'
import type { TransactionDto } from '@crm/shared'
import { i18n } from '@/lib/i18n'
import { knownUserId } from '@/lib/session-check'
import { financeApi } from '../api'
import { addRowFailure } from '../row-failures'
import { SERVER_LIMIT_MS, endRowWrite, getRowWrite, readRowAgain } from '../row-writes'
import { useTellWritten } from './useTellWritten'

/** The manager and the percent a row has are not those a change sent. */
class OtherAttributionError extends Error {
  constructor() {
    super(i18n._(msg`Менеджер і відсоток у транзакції не такі, як ви надіслали.`))
  }
}

interface Attribution {
  managerId?: unknown
  managerSharePercent?: unknown
}

/**
 * «Оновити» of a row whose write has no known result: reads the row again; `false`: it could not be
 * read. A change of the manager is settled here, because no row has the manager: the newest entry of
 * the journal that names one is compared with what was sent.
 */
export function useCheckRow(tx: TransactionDto | null): () => Promise<boolean> {
  const client = useQueryClient()
  const tellWritten = useTellWritten()
  return async () => {
    const write = tx ? getRowWrite(tx.id) : undefined
    const readAt = Date.now()
    if (!(await readRowAgain(client))) return false
    // Stryker disable next-line OptionalChaining: the button stands only on a row with a marker.
    const sent = write?.attribution
    if (!tx || !sent) return true
    let journal
    try {
      journal = await financeApi.getAuditLog(tx.id)
    } catch {
      return false
    }
    // The person let the row go meanwhile, or its new state ended the marker.
    // Stryker disable next-line BooleanLiteral: the notice left with its marker, nobody reads the answer.
    if (getRowWrite(tx.id) !== write) return true
    const entry = journal.find(({ metadata }) => metadata['managerShare'])
    const stored = (entry?.metadata['managerShare'] as { after?: Attribution } | undefined)?.after
    if (
      stored?.managerId === sent.managerId &&
      stored.managerSharePercent === sent.managerSharePercent
    ) {
      endRowWrite(tx.id)
      tellWritten('managerChanged', tx)
      void client.invalidateQueries({ queryKey: ['finance-summary'] })
      // Stryker disable next-line BooleanLiteral: the notice left with its marker, nobody reads the answer.
      return true
    }
    // The server may still be at it. And a row that never had a manager has no entry: whether
    // «Без менеджера» was written, nothing tells.
    const isOver = readAt >= write.at + SERVER_LIMIT_MS
    const userId = knownUserId()
    if (isOver && userId && (stored || sent.managerId)) {
      endRowWrite(tx.id)
      addRowFailure({
        action: 'attribution',
        rows: [tx],
        sentAt: write.at,
        userId,
        error: new OtherAttributionError(),
      })
    }
    return true
  }
}
