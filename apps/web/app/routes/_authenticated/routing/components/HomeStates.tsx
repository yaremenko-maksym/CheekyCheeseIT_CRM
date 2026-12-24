import { useState, type ReactNode } from 'react'
import { CloudAlert } from 'lucide-react'
import { Trans } from '@lingui/react/macro'

import {
  hasFailed,
  OfflineNotice,
  RefreshFailed,
  RetryButton,
  StateCard,
  useOnline,
} from '@/routes/_authenticated/stats/components/StatsStates'

type LoadState = { isLoading: boolean } & Parameters<typeof hasFailed>[0]

/**
 * One of the queries has not answered even once. When every one has answered, failed or found no
 * connection the blocks are shown, and they stay: a skeleton in their place later, for example when
 * the connection is back, would take the form open in a block along. From then on a query without
 * data is an error of its own block.
 */
export function useFirstLoad(queries: readonly LoadState[]): boolean {
  const waiting = queries.some((query) => query.isLoading && !hasFailed(query))
  const [shown, setShown] = useState(false)
  if (!waiting && !shown) setShown(true)
  return waiting && !shown
}

/** The scroll pane of Home; the notice about a lost connection stands above every block. */
export function HomePage({
  testId,
  loading,
  loaded,
  children,
}: {
  testId: string
  /** The first load: said to a screen reader, which cannot see the placeholders. */
  loading: boolean
  /** Some loaded data is on screen. */
  loaded: boolean
  children: ReactNode
}) {
  const online = useOnline()
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4 min-[360px]:px-4 sm:px-5 lg:px-6">
      <div
        data-testid={testId}
        aria-busy={loading || undefined}
        className="mx-auto max-w-7xl space-y-5"
      >
        {/* The title in the bar of the shell is not a heading. */}
        <h1 className="sr-only">
          <Trans>Дашборд</Trans>
        </h1>
        {loading && (
          <p role="status" className="sr-only">
            <Trans>Завантаження дашборда</Trans>
          </p>
        )}
        {!online && <OfflineNotice testId="home-offline" loaded={loaded} />}
        {children}
      </div>
    </div>
  )
}

/**
 * The figures could not be loaded: one card in their place. Without a connection nothing was asked of
 * the server, and the notice of the page says it alone.
 */
export function HomeError({
  testId,
  onRetry,
  busy,
}: {
  testId: string
  onRetry: () => void
  busy: boolean
}) {
  if (!useOnline()) return null
  return (
    <div role="alert" data-testid={testId}>
      <StateCard
        icon={CloudAlert}
        iconClass="size-5 text-red-400"
        title={<Trans>Не вдалося завантажити зведення</Trans>}
        text={<Trans>Спробуйте ще раз трохи пізніше.</Trans>}
      >
        <RetryButton onRetry={onRetry} busy={busy} testId={`${testId}-retry`} />
      </StateCard>
    </div>
  )
}

/** The figures stay; the refresh behind them failed. */
export { hasFailed, RefreshFailed as HomeStale }
