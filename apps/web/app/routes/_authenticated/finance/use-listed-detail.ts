import { useCallback, useEffect, useState } from 'react'

/**
 * The open detail by id, re-read from the current list on every render, so a
 * refetch after a row write reaches an open (non-modal) panel. When the row is
 * no longer listed, the detail closes; while the list is loading it waits. A row an address asks for
 * and the list never had is `isMissing`: the page says so.
 */
export function useListedDetail<T extends { id: string }>(
  rows: readonly T[],
  loading: boolean,
  /** Runs after a detail closed because its row left the list (focus repair). */
  onGone?: () => void,
  /** The detail an address asks for. */
  initialId: string | null = null,
  /** The list is being read again: it may still bring a row it does not have yet. */
  isFetching = false,
) {
  const [id, setId] = useState(initialId)
  const [wasListed, setWasListed] = useState(false)
  const [isMissing, setMissing] = useState(false)
  const [goneCount, setGoneCount] = useState(0)
  const row = id ? (rows.find((r) => r.id === id) ?? null) : null
  // Adjusting state while rendering (React docs), so a returning row never reopens it.
  if (row !== null && !wasListed) setWasListed(true)
  if (id !== null && row === null && !loading && (wasListed || !isFetching)) {
    setId(null)
    if (wasListed) setGoneCount((n) => n + 1)
    else setMissing(true)
  }
  // Pass a stable `onGone` (module-level or memoized): it fires once per dismissal.
  useEffect(() => {
    if (goneCount > 0) onGone?.()
  }, [goneCount, onGone])
  const open = useCallback(
    (next: { id: string } | null) => {
      setId(next?.id ?? null)
      setWasListed(false)
      setMissing(false)
    },
    // Stryker disable next-line ArrayDeclaration: any constant deps array keeps the callback stable, so no test can tell them apart
    [],
  )
  // Stryker disable next-line ArrayDeclaration: any constant deps array keeps the callback stable, so no test can tell them apart
  const forgetMissing = useCallback(() => setMissing(false), [])
  return [row, open, id, { isMissing, forgetMissing }] as const
}
