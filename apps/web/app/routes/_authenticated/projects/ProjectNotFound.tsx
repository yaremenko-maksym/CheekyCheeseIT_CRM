import { Link } from '@tanstack/react-router'
import { ArrowLeft, CircleAlert, FolderX, RotateCw } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import { Button } from '@/components/ui/button'

/**
 * Not-found / no-access state for the project detail page (QA-LOW-2), the same layout as the team
 * page's `TeamNotFound`. Every role that reaches this page also reads `/projects`, so the back link
 * is always shown.
 */
export function ProjectNotFound() {
  return (
    <div
      className="flex flex-col items-center justify-center py-24 text-center"
      data-testid="project-not-found"
    >
      <FolderX className="h-10 w-10 text-muted-foreground/30" />
      <p className="mt-4 text-sm font-medium">
        <Trans>Проєкт не знайдено</Trans>
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        <Trans>Можливо, у вас немає доступу до цього проєкту</Trans>
      </p>
      <Button asChild variant="outline" size="sm" className="mt-4">
        <Link to="/projects">
          <ArrowLeft className="h-4 w-4 mr-1.5" />
          <Trans>Повернутися до списку</Trans>
        </Link>
      </Button>
    </div>
  )
}

/**
 * SO3-M-1: the project query failed for a reason other than 403/404/400 (a 5xx, the network) and
 * nothing is cached. `message` is the already-localised text the axios interceptor put on the error.
 * Laid out like `ProjectNotFound` (QA-LOW-4). SO4-L-1: while a retry is in flight the query stays in
 * `error`, so `isRetrying` disables the button and spins its icon instead of leaving it looking dead.
 */
export function ProjectLoadError({
  message,
  onRetry,
  isRetrying,
}: {
  message: string
  onRetry: () => void
  isRetrying: boolean
}) {
  return (
    <div
      className="flex flex-col items-center justify-center py-24 text-center"
      data-testid="project-load-error"
      role="alert"
    >
      <CircleAlert className="h-10 w-10 text-muted-foreground/30" />
      <p className="mt-4 text-sm font-medium">
        <Trans>Не вдалося завантажити проєкт</Trans>
      </p>
      <p className="mt-1 text-xs text-muted-foreground">{message}</p>
      <Button
        variant="outline"
        size="sm"
        className="mt-4"
        onClick={onRetry}
        disabled={isRetrying}
        aria-busy={isRetrying}
      >
        <RotateCw className={`h-4 w-4 mr-1.5${isRetrying ? ' animate-spin' : ''}`} />
        <Trans>Спробувати ще раз</Trans>
      </Button>
    </div>
  )
}
