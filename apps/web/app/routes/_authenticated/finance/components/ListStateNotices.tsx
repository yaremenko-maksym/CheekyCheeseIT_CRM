import { useSyncExternalStore, type ComponentProps, type ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { CircleAlert, CloudAlert, WifiOff, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'

function subscribeOnline(l: () => void) {
  window.addEventListener('online', l)
  window.addEventListener('offline', l)
  return () => {
    window.removeEventListener('online', l)
    window.removeEventListener('offline', l)
  }
}

/** The browser's connection flag; reads stay on TanStack Query's own `refetchOnReconnect`. */
export function useOnline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  )
}

/** §8 `{time}`: «14:32» today, «16.11, 14:32» otherwise; the stamp is `dataUpdatedAt`. */
export function dataStamp(at: number, locale: string, now = Date.now()): string {
  const d = new Date(at)
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(d)
  if (d.toDateString() === new Date(now).toDateString()) return time
  const mark = locale === 'en' ? '/' : '.'
  const day = `${String(d.getDate()).padStart(2, '0')}${mark}${String(d.getMonth() + 1).padStart(2, '0')}`
  return `${day}, ${time}`
}

const NOTICE =
  // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
  'mb-2 flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2 text-sm'

/**
 * §9.3 with cached rows: offline shows the stamped offline notice (actions stay enabled, a write
 * ends in the definite offline alert); otherwise a failed refetch shows «Не вдалося оновити…».
 */
export function StaleDataNotice({
  offline,
  failed,
  updatedAt,
  onRetry,
  now,
}: {
  offline: boolean
  failed: boolean
  updatedAt: number
  onRetry: () => void
  /** Test seam for the stamp's «today». */
  now?: number
}) {
  const { t } = useLingui()
  const locale = useLocale()
  if (!offline && !failed) return null
  const stamp = dataStamp(updatedAt, locale, now)
  if (offline)
    return (
      // §7 Live regions: the offline notice is a status (the refetch failure stays an alert).
      <div role="status" data-testid="finance-offline-notice" className={NOTICE}>
        <span className="flex items-start gap-2">
          <WifiOff aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          {t`Немає з’єднання. Показано дані станом на ${stamp}; збереження не пройде, введене залишиться у формі.`}
        </span>
      </div>
    )
  return (
    <div role="alert" data-testid="finance-refetch-failed" className={NOTICE}>
      <span>{t`Не вдалося оновити. Показано дані станом на ${stamp}.`}</span>
      <Button variant="outline" className="h-11 shrink-0" onClick={onRetry}>
        {t`Повторити`}
      </Button>
    </div>
  )
}

/** The rates did not load: the rows are whole, only their dollar amounts are missing (`partial-*`). */
export function RatesNotice({ onRetry }: { onRetry: () => void }) {
  const { t } = useLingui()
  return (
    <div role="status" data-testid="finance-rates-unavailable" className={NOTICE}>
      <span className="flex items-start gap-2">
        <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-400" />
        {t`Курс недоступний. Суми показано у валюті транзакції.`}
      </span>
      <Button variant="outline" className="h-11 shrink-0" onClick={onRetry}>
        {t`Повторити`}
      </Button>
    </div>
  )
}

/** The address asks for a transaction this person cannot open; the list stands under the notice. */
export function MissingDetailNotice({ onDismiss }: { onDismiss: () => void }) {
  const { t } = useLingui()
  return (
    <div className="shrink-0 px-4 pt-4 sm:px-6">
      <div role="alert" data-testid="finance-detail-missing" className={NOTICE}>
        <span className="flex items-start gap-2">
          <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-400" />
          {t`Не вдалося відкрити транзакцію. Перевірте посилання або знайдіть її у списку.`}
        </span>
        <Button variant="outline" className="h-11 shrink-0" onClick={onDismiss}>
          {t`Зрозуміло`}
        </Button>
      </div>
    </div>
  )
}

/** A list with no rows to show: the icon stands beside the text, right under the toolbar. */
export function ListState({
  icon: Icon,
  iconClassName,
  title,
  hint,
  action,
  ...props
}: Omit<ComponentProps<'div'>, 'title' | 'className'> & {
  icon: LucideIcon
  iconClassName?: string
  title: string
  hint?: string
  action?: ReactNode
}) {
  return (
    <div {...props} className="flex items-start gap-3 px-4 py-3">
      <Icon
        aria-hidden="true"
        // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
        className={cn('mt-0.5 size-5 shrink-0 text-muted-foreground', iconClassName)}
      />
      <div className="flex min-w-0 flex-col items-start gap-2">
        <p className="text-base font-medium">{title}</p>
        {hint ? <p className="text-sm text-muted-foreground">{hint}</p> : null}
        {action}
      </div>
    </div>
  )
}

/**
 * §9.3 cold offline: first load offline with nothing cached. Its own state, not the error; the
 * list reloads by itself on reconnect (`refetchOnReconnect`).
 */
export function ColdOfflineState({ onRetry }: { onRetry: () => void }) {
  const { t } = useLingui()
  return (
    <ListState
      role="status"
      data-testid="finance-offline-cold"
      icon={WifiOff}
      title={t`Немає з’єднання`}
      hint={t`Транзакції ще не завантажено. Список з’явиться, щойно з’єднання повернеться.`}
      action={
        <Button className="mt-2 h-11" onClick={onRetry}>
          {t`Повторити`}
        </Button>
      }
    />
  )
}

/** §9.3 without data: the full error block (`error-*`). It names no cause: a read can fail in many ways. */
export function LoadErrorState({ title, onRetry }: { title?: string; onRetry: () => void }) {
  const { t } = useLingui()
  return (
    <ListState
      role="alert"
      icon={CloudAlert}
      iconClassName="text-destructive"
      title={title ?? t`Не вдалося завантажити транзакції`}
      hint={t`Спробуйте ще раз трохи пізніше.`}
      action={
        <Button className="mt-2 h-11" onClick={onRetry}>
          {t`Повторити`}
        </Button>
      }
    />
  )
}

/**
 * A read in every state it can have, so a failed one is never shown as empty: nothing cached and
 * offline, loading, failed, and the rows with a notice when they are old.
 */
export function ReadState({
  loading,
  error,
  updatedAt = 0,
  onRetry,
  errorTitle,
  skeleton,
  isOfflineTold = false,
  children,
}: {
  loading: boolean
  error: boolean
  /** `dataUpdatedAt` of the query; 0 = nothing cached. */
  updatedAt?: number | undefined
  onRetry: () => void
  errorTitle: string
  skeleton: ReactNode
  /** Another list of the page says that there is no connection. */
  isOfflineTold?: boolean
  children: ReactNode
}) {
  const online = useOnline()
  if (!online && !updatedAt) return <ColdOfflineState onRetry={onRetry} />
  if (loading) return skeleton
  if (error && !updatedAt) return <LoadErrorState title={errorTitle} onRetry={onRetry} />
  return (
    <>
      {(online || !isOfflineTold) && (
        <StaleDataNotice offline={!online} failed={error} updatedAt={updatedAt} onRetry={onRetry} />
      )}
      {children}
    </>
  )
}
