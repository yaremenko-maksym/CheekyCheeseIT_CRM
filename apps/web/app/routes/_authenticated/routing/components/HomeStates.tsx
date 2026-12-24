import type { ReactNode } from 'react'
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

/**
 * Not answered even once. A retry after a failure is `isLoading` too, but the error of that one block
 * stands meanwhile and the others stay.
 */
export const isFirstLoad = (
  query: { isLoading: boolean } & Parameters<typeof hasFailed>[0],
): boolean => query.isLoading && !hasFailed(query)

/** The scroll pane of Home; the notice about a lost connection stands above every block. */
export function HomePage({
  testId,
  loading,
  children,
}: {
  testId: string
  /** The first load: said to a screen reader, which cannot see the placeholders. */
  loading: boolean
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
        {!online && <OfflineNotice testId="home-offline" />}
        {children}
      </div>
    </div>
  )
}

/** The figures could not be loaded: one card in their place. */
export function HomeError({
  testId,
  onRetry,
  busy,
}: {
  testId: string
  onRetry: () => void
  busy: boolean
}) {
  return (
    <div role="alert" data-testid={testId}>
      <StateCard
        icon={CloudAlert}
        iconClass="size-5 text-red-400"
        title={<Trans>Не вдалося завантажити зведення</Trans>}
        text={<Trans>Помилка сервера або з’єднання. Нічого не змінено. Спробуйте ще раз.</Trans>}
      >
        <RetryButton onRetry={onRetry} busy={busy} testId={`${testId}-retry`} />
      </StateCard>
    </div>
  )
}

/** The figures stay; the refresh behind them failed. */
export { RefreshFailed as HomeStale }
