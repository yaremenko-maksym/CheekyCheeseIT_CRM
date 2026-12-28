import { useState } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'

/**
 * Why the list of an open dialog did not load; `null` when there is nothing to report. The error
 * stays through a retry, where react-query drops its own, so the alert keeps its text and its button
 * keeps the focus. It goes away with a load that works, and with the next opening: a failure left in
 * the cache by an earlier one is not shown while this one loads.
 *
 * `enabled` is the `enabled` of the query. While it is `false` the answer stands still, so a closing
 * dialog fades out as it was. The hook cannot know another reason for `false` (a role, a type): the
 * caller hides the alert then. A dialog that unmounts on close needs no `enabled`.
 */
export function useLoadError(
  query: Pick<UseQueryResult, 'isSuccess' | 'isFetching' | 'error'>,
  enabled = true,
): Error | null {
  const [last, setLast] = useState<{ error: Error | null; enabled: boolean }>({
    error: null,
    enabled,
  })
  let error = last.error
  if (enabled) {
    if (query.isSuccess || !last.enabled) error = null
    // While the query runs its error, if any, is the one before this load.
    if (!query.isFetching && query.error) error = query.error
  }
  if (error !== last.error || enabled !== last.enabled) setLast({ error, enabled })
  return error
}
