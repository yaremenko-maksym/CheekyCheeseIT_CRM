import { useState } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'

/**
 * Why the list of an open dialog did not load; `null` when there is nothing to report. The error
 * stays through a retry, where react-query drops its own, so the alert keeps its text and its button
 * keeps the focus. It goes away with a load that works, or when the dialog closes: a failure left in
 * the cache by an earlier opening is not shown while this one loads.
 *
 * `enabled` is the `enabled` of the query. A dialog that unmounts on close needs none.
 */
export function useLoadError(
  query: Pick<UseQueryResult, 'isSuccess' | 'isFetching' | 'error'>,
  enabled = true,
): Error | null {
  const [lastError, setLastError] = useState<Error | null>(null)
  // While the query runs its error, if any, is the one before this load.
  const error =
    !enabled || query.isSuccess ? null : (!query.isFetching && query.error) || lastError
  if (error !== lastError) setLastError(error)
  return error
}
