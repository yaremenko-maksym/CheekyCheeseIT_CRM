import type { ReactNode } from 'react'
import { Trans } from '@lingui/react/macro'
import type { UseQueryResult } from '@tanstack/react-query'
import { BlockFailure } from '@/components/projects/BlockFailure'

/**
 * The content of one block of the page. A block that got no answer says so and asks again by itself;
 * it never looks like an empty one, and an old answer stays under a warning.
 */
export function Loaded<T>({
  query,
  testId,
  failure,
  skeleton,
  children,
}: {
  query: Pick<
    UseQueryResult<T>,
    'data' | 'isError' | 'isFetching' | 'isPaused' | 'errorUpdateCount'
  > & { refetch: () => Promise<unknown> }
  testId: string
  /** What did not load: the line is also read out alone, away from the heading of its card. */
  failure: ReactNode
  /** Bars in the size of the real content. */
  skeleton: ReactNode
  children: (data: T) => ReactNode
}) {
  const retry = { busy: query.isFetching, onRetry: () => void query.refetch() }
  if (query.data === undefined) {
    // Another try after a failure keeps the failure on the screen, with its button busy.
    if (query.errorUpdateCount === 0 && !query.isPaused) return skeleton
    return (
      <BlockFailure testId={`${testId}-error`} {...retry}>
        {failure}
      </BlockFailure>
    )
  }
  return (
    <>
      {query.isError ? (
        <BlockFailure testId={`${testId}-stale`} {...retry}>
          <Trans>Не вдалося оновити. Показано завантажене раніше.</Trans>
        </BlockFailure>
      ) : null}
      {children(query.data)}
    </>
  )
}
