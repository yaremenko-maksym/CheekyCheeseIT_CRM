import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Trans } from '@lingui/react/macro'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'

/**
 * The failed load of a list a finance dialog needs: people to pay or to be paid, projects, managers,
 * missed salaries. A destructive alert with a retry button, so a failed list never passes for a
 * short or an empty one. The caller owns the query: it shows the alert while `useLoadError` returns
 * an error, so the button stays, with the focus, through a retry that fails again. When the alert
 * goes away with the focus on its button, the focus moves to the first control of the field the
 * alert stood in, or of the dialog when that field has none.
 */
export function CashPartiesLoadError({
  message,
  onRetry,
  retrying,
  testId,
}: {
  message: ReactNode
  onRetry: () => void
  /** The query is loading again. The button says so and is not disabled: that would drop the focus. */
  retrying: boolean | undefined
  testId: string
}) {
  const buttonRef = useRef<HTMLButtonElement>(null)

  useLayoutEffect(
    () => {
      const button = buttonRef.current!
      return () => {
        if (document.activeElement !== button) return
        const homes = [
          button.closest('[role="alert"]')!.parentElement!,
          button.closest('[role="dialog"]'),
        ]
        // After this commit: only then is a select that waited for the list enabled.
        queueMicrotask(() => {
          homes
            .filter((home) => home?.isConnected)
            .map((home) => home!.querySelector<HTMLElement>('button:not(:disabled)'))
            .find((control) => control !== null)
            ?.focus()
        })
      }
    },
    // Stryker disable next-line ArrayDeclaration: any constant dependency list runs the cleanup on unmount only
    [],
  )

  return (
    <Alert variant="destructive" data-testid={testId}>
      <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
        {message}
        <Button
          ref={buttonRef}
          type="button"
          variant="outline"
          size="sm"
          className="min-h-11 lg:min-h-8"
          onClick={onRetry}
        >
          {retrying ? (
            <Trans context="loading data">Завантаження…</Trans>
          ) : (
            <Trans>Спробувати ще раз</Trans>
          )}
        </Button>
      </AlertDescription>
    </Alert>
  )
}
