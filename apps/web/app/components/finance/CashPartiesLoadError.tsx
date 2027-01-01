import type { ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { RetryButton } from '@/components/RetryButton'

/**
 * A list that failed to load: what a finance dialog needs (people to pay or to be paid, projects,
 * managers, missed salaries) and the transactions of a profile. A destructive alert with a retry
 * button, so a failed list never passes for a short or an empty one. The caller owns the query: it
 * shows the alert while `useLoadError` returns an error, so the button stays, with the focus, through
 * a retry that fails again. `RetryButton` moves the focus when the alert goes away.
 */
export function CashPartiesLoadError({
  message,
  onRetry,
  retrying,
  testId,
}: {
  message: ReactNode
  onRetry: () => void
  /** The query is loading again. The button shows it and is not disabled: that would drop the focus. */
  retrying: boolean | undefined
  testId: string
}) {
  return (
    <Alert variant="destructive" data-testid={testId}>
      <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
        {message}
        <RetryButton
          size="sm"
          className="px-5 max-lg:min-h-11 pointer-coarse:h-11"
          aria-busy={retrying}
          onClick={onRetry}
        >
          {/* As in `WriteButton`: the spinner stands beside the label, so the label never moves. */}
          <span className="relative">
            {retrying && (
              <Loader2
                className="absolute top-1/2 -left-4 -mt-1.5 size-3! animate-spin"
                aria-hidden
              />
            )}
            <Trans>Повторити</Trans>
          </span>
        </RetryButton>
        <span aria-live="polite" className="sr-only">
          {retrying && <Trans>Завантаження</Trans>}
        </span>
      </AlertDescription>
    </Alert>
  )
}
