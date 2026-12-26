import { useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { onlineManager, type FetchStatus } from '@tanstack/react-query'
import { BarChart3, CloudAlert, RotateCw, WifiOff, type LucideIcon } from 'lucide-react'
import { Trans } from '@lingui/react/macro'

import { SHELL_CONTENT_ID } from '@/components/shell/shell-ids'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { cn } from '@/lib/utils'

const subscribeOnline = (onChange: () => void) => onlineManager.subscribe(onChange)
const isOnline = () => onlineManager.isOnline()
export const useOnline = (): boolean => useSyncExternalStore(subscribeOnline, isOnline, isOnline)

/**
 * Nothing to show because the load failed, or never went out: without a connection TanStack parks it
 * as `paused`, neither loading nor an error. A retry without data goes back to `pending`, so the count
 * of errors tells it from a first load and the error stays in place during a retry.
 */
export function hasFailed(query: {
  data: unknown
  errorUpdateCount: number
  fetchStatus: FetchStatus
}): boolean {
  return query.data === undefined && (query.errorUpdateCount > 0 || query.fetchStatus === 'paused')
}

/** The focused control left the page: focus goes on from the content, not from the document top. */
export function keepFocusOnPage(): void {
  if (document.activeElement === document.body)
    document.getElementById(SHELL_CONTENT_ID)?.focus({ preventScroll: true })
}

/**
 * Busy keeps the label, the width and the focus: it only ignores the press. A retry that works takes
 * its own button away, so the focus it had goes to the page.
 */
export function RetryButton({
  onRetry,
  busy,
  testId,
  variant = 'secondary',
  className,
}: {
  onRetry: () => void
  busy: boolean
  testId: string
  variant?: 'secondary' | 'link'
  className?: string
}) {
  const ref = useRef<HTMLButtonElement>(null)
  useLayoutEffect(
    () => {
      const button = ref.current
      return () => {
        // The button is still in the document here: ask once it is gone.
        if (document.activeElement === button) queueMicrotask(keepFocusOnPage)
      }
    },
    // Stryker disable next-line ArrayDeclaration: a constant in the list never changes, so the effect still runs once.
    [],
  )
  return (
    <Button
      ref={ref}
      type="button"
      variant={variant}
      aria-disabled={busy || undefined}
      onClick={() => {
        if (!busy) onRetry()
      }}
      className={cn('h-11 aria-disabled:opacity-60 lg:pointer-fine:h-9', className)}
      data-testid={testId}
    >
      <RotateCw className="motion-safe:in-aria-disabled:animate-spin" aria-hidden="true" />
      <Trans>Повторити</Trans>
    </Button>
  )
}

/**
 * The figures on screen are from the last good load. One text line high (the button's 44 px reach over
 * the gaps around it), so it can stand in a reserved line and nothing moves.
 */
export function RefreshFailed({
  onRetry,
  busy,
  testId,
  missing,
}: {
  onRetry: () => void
  busy: boolean
  testId: string
  /** Some figures never loaded, so there is no last good load to speak of. */
  missing?: boolean
}) {
  return (
    <div
      role="status"
      data-testid={testId}
      className="flex h-[18px] items-center gap-1.5 text-[13px] whitespace-nowrap text-foreground"
    >
      {/* Below 360 px the heading beside it needs the room: the words alone say it. */}
      <CloudAlert
        className="size-4 shrink-0 text-amber-500 max-[359px]:hidden"
        aria-hidden="true"
      />
      {missing ? <Trans>Не завантажено</Trans> : <Trans>Не оновлено</Trans>}
      <RetryButton
        onRetry={onRetry}
        busy={busy}
        testId={`${testId}-retry`}
        variant="link"
        className="-my-4 px-2 text-[13px] max-[359px]:px-1"
      />
    </div>
  )
}

/** A block's standing note; a warning takes its place, over the same reserved lines. */
export function NoteLine({ children, warning }: { children: ReactNode; warning: ReactNode }) {
  return (
    <div className="grid *:col-start-1 *:row-start-1">
      <p className={cn('text-[13px] leading-[18px] text-muted-foreground', warning && 'invisible')}>
        {children}
      </p>
      {warning}
    </div>
  )
}

export function StateCard({
  icon: Icon,
  iconClass,
  title,
  text,
  centred = false,
  children,
}: {
  icon: LucideIcon
  iconClass: string
  title: ReactNode
  text: ReactNode
  /** Home centres its cards, `/stats` starts them at the left edge. */
  centred?: boolean
  children?: ReactNode
}) {
  return (
    <Card
      className={cn(
        // Stryker disable next-line StringLiteral: layout only, no test can tell these classes from none.
        'p-5',
        centred && 'text-center',
      )}
    >
      <div
        className={cn(
          // Stryker disable next-line StringLiteral: layout only, no test can tell these classes from none.
          'mb-3 flex size-12 items-center justify-center rounded-xl border border-border bg-muted',
          centred && 'mx-auto',
        )}
      >
        <Icon className={iconClass} aria-hidden="true" />
      </div>
      <h2 className="text-[17px] leading-6 font-semibold">{title}</h2>
      <p className="mt-1 text-[13px] leading-[18px] text-muted-foreground">{text}</p>
      <div className="mt-4 empty:hidden">{children}</div>
    </Card>
  )
}

/** Without a connection nothing was asked of the server: the notice above says it alone. */
export function StatsError({ onRetry, busy }: { onRetry: () => void; busy: boolean }) {
  if (!useOnline()) return null
  return (
    <div role="alert" data-testid="stats-error">
      <StateCard
        icon={CloudAlert}
        iconClass="size-5 text-red-400"
        title={<Trans>Не вдалося завантажити статистику</Trans>}
        text={<Trans>Спробуйте ще раз трохи пізніше.</Trans>}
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

export function OfflineNotice({
  loaded,
  testId = 'stats-offline',
}: {
  /** Some loaded data is on screen. */
  loaded: boolean
  testId?: string
}) {
  return (
    <div
      role="status"
      data-testid={testId}
      className="flex items-start gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-[13px] leading-5"
    >
      <WifiOff className="mt-0.5 size-4 shrink-0 text-amber-500" aria-hidden="true" />
      {loaded ? (
        <Trans>Немає з’єднання. Показано останні завантажені дані.</Trans>
      ) : (
        <Trans>Немає з’єднання. Дані ще не завантажено.</Trans>
      )}
    </div>
  )
}
