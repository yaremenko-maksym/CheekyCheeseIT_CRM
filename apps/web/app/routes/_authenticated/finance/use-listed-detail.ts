import { useCallback, useState } from 'react'

/**
 * The open detail by id, re-read from the current list on every render, so a
 * refetch after a row write reaches an open (non-modal) panel. When the row is
 * no longer listed, the detail closes; while the list is loading it waits.
 */
export function useListedDetail<T extends { id: string }>(rows: readonly T[], loading: boolean) {
  const [id, setId] = useState<string | null>(null)
  const row = id ? (rows.find((r) => r.id === id) ?? null) : null
  // Adjusting state while rendering (React docs), so a returning row never reopens it.
  if (id !== null && row === null && !loading) setId(null)
  const open = useCallback((next: T | null) => setId(next?.id ?? null), [])
  return [row, open] as const
}
