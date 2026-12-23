import { useSyncExternalStore, type ReactNode } from 'react'
import { onlineManager } from '@tanstack/react-query'
import { BarChart3, CloudAlert, RotateCw, WifiOff, type LucideIcon } from 'lucide-react'
import { Trans } from '@lingui/react/macro'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'

const subscribeOnline = (onChange: () => void) => onlineManager.subscribe(onChange)
const isOnline = () => onlineManager.isOnline()
export const useOnline = (): boolean => useSyncExternalStore(subscribeOnline, isOnline, isOnline)

/**
 * Nothing to show because the load failed. TanStack puts a retry without data back to `pending`,
 * so the count of errors tells it from a first load and the error stays in place during a retry.
 */
export function hasFailed(query: { data: unknown; errorUpdateCount: number }): boolean {
  return query.data === undefined && query.errorUpdateCount > 0
}

/** Busy keeps the label, the width and the focus: it only ignores the press. */
export function RetryButton({
  onRetry,
  busy,
  testId,
}: {
  onRetry: () => void
  busy: boolean
  testId: string
}) {
  return (
    <Button
      type="button"
      variant="secondary"
      aria-disabled={busy || undefined}
      onClick={() => {
        if (!busy) onRetry()
      }}
      className="h-11 aria-disabled:opacity-60 lg:pointer-fine:h-9"
      data-testid={testId}
    >
      <RotateCw className="motion-safe:in-aria-disabled:animate-spin" aria-hidden="true" />
      <Trans>Повторити</Trans>
    </Button>
  )
}

function StateCard({
  icon: Icon,
  iconClass,
  title,
  text,
  children,
}: {
  icon: LucideIcon
  iconClass: string
  title: ReactNode
  text: ReactNode
  children?: ReactNode
}) {
  return (
    <Card className="p-5">
      <div className="mb-3 flex size-12 items-center justify-center rounded-xl border border-border bg-muted">
        <Icon className={iconClass} aria-hidden="true" />
      </div>
      <h2 className="text-[17px] leading-6 font-semibold">{title}</h2>
      <p className="mt-1 text-[13px] leading-[18px] text-muted-foreground">{text}</p>
      <div className="mt-4 empty:hidden">{children}</div>
    </Card>
  )
}

export function StatsError({ onRetry, busy }: { onRetry: () => void; busy: boolean }) {
  return (
    <div role="alert" data-testid="stats-error">
      <StateCard
        icon={CloudAlert}
        iconClass="size-5 text-red-400"
        title={<Trans>Не вдалося завантажити статистику</Trans>}
        text={<Trans>Сервер не відповів. Нічого не змінено. Спробуйте ще раз.</Trans>}
      >
        <RetryButton onRetry={onRetry} busy={busy} testId="stats-retry" />
      </StateCard>
    </div>
  )
}

/** Stands in the chart's place while there is no month to draw. */
export function StatsEmpty() {
  return (
    <div data-testid="stats-empty">
      <StateCard
        icon={BarChart3}
        iconClass="size-5 text-muted-foreground"
        title={<Trans>Ще немає даних</Trans>}
        text={<Trans>Графік і підсумки з’являться після першого оплаченого доходу.</Trans>}
      />
    </div>
  )
}

export function OfflineNotice() {
  return (
    <div
      role="status"
      data-testid="stats-offline"
      className="flex items-start gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-[13px] leading-5"
    >
      <WifiOff className="mt-0.5 size-4 shrink-0 text-amber-500" aria-hidden="true" />
      <Trans>Немає з’єднання. Показано останні завантажені дані.</Trans>
    </div>
  )
}
