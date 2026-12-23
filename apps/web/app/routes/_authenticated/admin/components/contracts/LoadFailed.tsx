import { AlertTriangle } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import { Button } from '@/components/ui/button'

/** A new try of a page without data is a first load again, so this gives way to the loading state. */
export function LoadFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div
      role="alert"
      data-testid="templates-load-failed"
      className="flex flex-col items-center gap-3 rounded-xl border border-border bg-card px-6 py-12 text-center"
    >
      <AlertTriangle aria-hidden className="h-8 w-8 text-destructive" />
      <p className="font-semibold">
        <Trans>Не вдалося завантажити шаблони</Trans>
      </p>
      <p className="text-sm text-muted-foreground">
        <Trans>Перевірте з’єднання і спробуйте ще раз.</Trans>
      </p>
      <Button variant="secondary" className="h-11 lg:pointer-fine:h-9" onClick={onRetry}>
        <Trans>Спробувати ще</Trans>
      </Button>
    </div>
  )
}
