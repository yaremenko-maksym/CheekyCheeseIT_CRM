import type { ReactNode } from 'react'
import { Trans } from '@lingui/react/macro'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'

/**
 * Manager finance parity (MQA-2): the failed `/finance/cash-parties` load under a party picker —
 * a destructive alert with a retry button, so a failed list never passes for "only me".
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
          className="min-h-11 lg:min-h-8"
          onClick={onRetry}
        >
          <Trans>Спробувати ще раз</Trans>
        </Button>
      </AlertDescription>
    </Alert>
  )
}
