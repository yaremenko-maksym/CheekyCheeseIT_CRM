import { getApiErrorMessage } from '@/lib/axios-utils'
import { isUnknownOutcome } from '../row-writes'

/**
 * §9.2 definite failure: an inline `role="alert"` above the dialog primary; the dialog keeps its
 * values. An unknown outcome never shows here (the dialog closes and the row carries the marker).
 */
export function RowWriteAlert({
  error,
  fallback,
  testId,
}: {
  error: unknown
  /** Shown when the server sent no readable reason. */
  fallback?: string
  testId?: string
}) {
  if (!error || isUnknownOutcome(error)) return null
  return (
    <p role="alert" data-testid={testId} className="text-sm text-destructive">
      {getApiErrorMessage(error, fallback)}
    </p>
  )
}
