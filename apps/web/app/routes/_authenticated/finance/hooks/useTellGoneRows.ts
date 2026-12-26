import { useEffect, useEffectEvent, useRef } from 'react'
import type { TransactionDto } from '@crm/shared'
import { useRowWritesSnapshot, type RowWrite } from '../row-writes'
import { useTellWritten } from './useTellWritten'

/**
 * A list of open work only: a payment whose answer was lost may leave it with its marker. The page
 * says so once, or the row would be gone without a word.
 */
export function useTellGoneRows(rows: readonly TransactionDto[] | undefined): void {
  const writes = useRowWritesSnapshot()
  const tell = useTellWritten()
  /** The rows of this list with a write that is not settled, as last seen. */
  const watched = useRef(new Map<string, TransactionDto>())
  const look = useEffectEvent(
    (listed: readonly TransactionDto[], now: ReadonlyMap<string, RowWrite>) => {
      for (const row of listed) if (now.has(row.id)) watched.current.set(row.id, row)
      for (const [id, row] of watched.current) {
        const phase = now.get(id)?.phase
        if (phase === 'pending' || (phase && listed.some((other) => other.id === id))) continue
        watched.current.delete(id)
        if (phase) tell('gone', row)
      }
    },
  )
  useEffect(() => {
    if (rows) look(rows, writes)
  }, [rows, writes])
}
