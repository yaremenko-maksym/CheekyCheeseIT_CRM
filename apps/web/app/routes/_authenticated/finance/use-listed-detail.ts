import { useCallback, useEffect, useState } from 'react'

/**
 * The open detail by id, re-read from the current list on every render, so a
 * refetch after a row write reaches an open (non-modal) panel. When the row is
 * no longer listed, the detail closes; while the list is loading it waits.
 */
export function useListedDetail<T extends { id: string }>(
  rows: readonly T[],
  loading: boolean,
  /** Runs after a detail closed because its row left the list (focus repair). */
  onGone?: () => void,
  /** The detail an address asks for. */
  initialId: string | null = null,
) {
  const [id, setId] = useState(initialId)
  const [goneCount, setGoneCount] = useState(0)
  const row = id ? (rows.find((r) => r.id === id) ?? null) : null
  // Adjusting state while rendering (React docs), so a returning row never reopens it.
  if (id !== null && row === null && !loading) {
    setId(null)
    setGoneCount((n) => n + 1)
  }
  // Pass a stable `onGone` (module-level or memoized): it fires once per dismissal.
  useEffect(() => {
    if (goneCount > 0) onGone?.()
  }, [goneCount, onGone])
  // Stryker disable next-line ArrayDeclaration: any constant deps array keeps the callback stable, so no test can tell them apart
  const open = useCallback((next: { id: string } | null) => setId(next?.id ?? null), [])
  return [row, open, id] as const
}
