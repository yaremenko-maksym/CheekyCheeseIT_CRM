import type { UseQueryResult } from '@tanstack/react-query'

/**
 * The last load failed and no later one has worked. Unlike `isError`, this stays true while a retry
 * with no earlier answer runs (react-query calls that query "pending"), so the alert with the retry
 * button stays on screen and keeps the focus.
 */
export function hasLoadFailed(
  query: Pick<UseQueryResult, 'isSuccess' | 'errorUpdateCount'>,
): boolean {
  return !query.isSuccess && query.errorUpdateCount > 0
}
