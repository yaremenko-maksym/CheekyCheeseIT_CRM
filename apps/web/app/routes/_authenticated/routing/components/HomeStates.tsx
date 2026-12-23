import type { ReactNode } from 'react'
import { CloudAlert } from 'lucide-react'
import { Trans } from '@lingui/react/macro'

import {
  OfflineNotice,
  RefreshFailed,
  RetryButton,
  StateCard,
  useOnline,
} from '@/routes/_authenticated/stats/components/StatsStates'

/** The scroll pane of Home; the notice about a lost connection stands above every block. */
export function HomePage({ testId, children }: { testId: string; children: ReactNode }) {
  const online = useOnline()
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4 min-[360px]:px-4 sm:px-5 lg:px-6">
      <div data-testid={testId} className="mx-auto max-w-7xl space-y-5">
        {!online && <OfflineNotice testId="home-offline" />}
        {children}
      </div>
    </div>
  )
}

/** Nothing could be loaded: one card in place of the blocks. */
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
        text={<Trans>Сервер не відповів. Нічого не змінено. Спробуйте ще раз.</Trans>}
      >
        <RetryButton onRetry={onRetry} busy={busy} testId={`${testId}-retry`} />
      </StateCard>
    </div>
  )
}

/** The figures stay; the refresh behind them failed. */
export { RefreshFailed as HomeStale }
