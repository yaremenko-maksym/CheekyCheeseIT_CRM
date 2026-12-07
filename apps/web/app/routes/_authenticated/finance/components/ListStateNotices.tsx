import { useSyncExternalStore } from 'react'
import { useLingui } from '@lingui/react/macro'
import { WifiOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useLocale } from '@/lib/i18n'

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
  const day = `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`
  return `${day}, ${time}`
}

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
  const box =
    // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
    'mb-2 flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2 text-sm'
  if (offline)
    return (
      // §7 Live regions: the offline notice is a status (the refetch failure stays an alert).
      <div role="status" data-testid="finance-offline-notice" className={box}>
        <span className="flex items-start gap-2">
          <WifiOff aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          {t`Немає з’єднання. Показано дані станом на ${stamp}; збереження не пройде, введене залишиться у формі.`}
        </span>
      </div>
    )
  return (
    <div role="alert" data-testid="finance-refetch-failed" className={box}>
      <span>{t`Не вдалося оновити. Показано дані станом на ${stamp}.`}</span>
      <Button variant="outline" className="h-11 shrink-0" onClick={onRetry}>
        {t`Повторити`}
      </Button>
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
    <div
      role="status"
      data-testid="finance-offline-cold"
      className="flex flex-col items-start gap-2 px-4 py-6"
    >
      <p className="flex items-center gap-2 text-base font-medium">
        <WifiOff aria-hidden="true" className="size-4 text-muted-foreground" />
        {t`Немає з’єднання`}
      </p>
      <p className="text-sm text-muted-foreground">
        {t`Транзакції ще не завантажено. Список з’явиться, щойно з’єднання повернеться.`}
      </p>
      <Button className="mt-2 h-11" onClick={onRetry}>
        {t`Спробувати ще`}
      </Button>
    </div>
  )
}

/** §9.3 without data: the full error block (`error-*`). */
export function LoadErrorState({ onRetry }: { onRetry: () => void }) {
  const { t } = useLingui()
  return (
    <div role="alert" className="flex flex-col items-start gap-2 px-4 py-6">
      <p className="text-base font-medium">{t`Не вдалося завантажити транзакції`}</p>
      <p className="text-sm text-muted-foreground">
        {t`Сервер не відповів. Нічого не змінено. Спробуйте ще раз.`}
      </p>
      <Button className="mt-2 h-11" onClick={onRetry}>
        {t`Спробувати ще`}
      </Button>
    </div>
  )
}
