import type { ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import { BusyButton } from '@/components/ui/busy-button'
import { useOnline } from '@/hooks/use-online'
import { useFocusTitle } from './use-focus-title'

/** The last read failed: what is on the screen may be old, and stays there. */
export function StaleNotice({ onRetry }: { onRetry: () => void }) {
  const box = useFocusTitle()
  return (
    <div
      ref={box}
      role="alert"
      data-testid="stale-notice"
      className="flex items-start gap-2 rounded-lg border border-border bg-card px-3 py-2 text-[13px] leading-5"
    >
      <span className="flex-1">
        <Trans>Не вдалося оновити. Показано дані, завантажені раніше.</Trans>
      </span>
      <button
        type="button"
        onClick={onRetry}
        className="min-h-11 shrink-0 rounded-sm px-2 font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:pointer-fine:min-h-6"
      >
        <Trans>Повторити</Trans>
      </button>
    </div>
  )
}

/** It stays on the screen during another try, so that the button keeps the focus. */
export function LoadFailed({
  title,
  text,
  busy,
  onRetry,
}: {
  title: ReactNode
  text?: ReactNode
  busy: boolean
  onRetry: () => void
}) {
  const box = useFocusTitle()
  const online = useOnline()
  return (
    <div
      ref={box}
      role="alert"
      data-testid="load-failed"
      className="flex flex-col items-center gap-3 rounded-xl border border-border bg-card px-6 py-12 text-center"
    >
      <AlertTriangle aria-hidden className="h-8 w-8 text-destructive" />
      <p className="font-semibold">{title}</p>
      <p className="text-sm text-muted-foreground">
        {text ??
          (online ? (
            <Trans>Спробуйте ще раз трохи пізніше.</Trans>
          ) : (
            <Trans>Перевірте з’єднання і спробуйте ще раз.</Trans>
          ))}
      </p>
      <BusyButton variant="secondary" busy={busy} onClick={onRetry}>
        <Trans>Повторити</Trans>
      </BusyButton>
    </div>
  )
}
