import type { ReactNode } from 'react'
import { Trans } from '@lingui/react/macro'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'

/**
 * A list that failed to load, with a retry button, so it never passes for an empty or complete one:
 * the `/finance/cash-parties` options under a party picker ("only me") and the transactions of a
 * profile.
 * Purely presentational: the caller owns the query and passes its `refetch`.
 */
export function CashPartiesLoadError({
  message,
  onRetry,
  testId,
}: {
  message: ReactNode
  onRetry: () => void
  testId: string
}) {
  return (
    <Alert variant="destructive" data-testid={testId}>
      <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
        {message}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="max-lg:min-h-11 pointer-coarse:h-11"
          onClick={onRetry}
        >
          <Trans>Повторити</Trans>
        </Button>
      </AlertDescription>
    </Alert>
  )
}
