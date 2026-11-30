import { Link } from '@tanstack/react-router'
import { ArrowLeft, FolderX } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import { Button } from '@/components/ui/button'
import { StateBlock } from '@/components/job-queue/JobQueueList'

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
 * SO3-M-1: the project query failed for a reason other than 403/404 (a 5xx, the network) and
 * nothing is cached. `message` is the already-localised text the axios interceptor put on the error.
 */
export function ProjectLoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <StateBlock
      testId="project-load-error"
      role="alert"
      title={message}
      body={<Trans>Спробуйте ще раз.</Trans>}
    >
      <Button variant="outline" size="sm" className="mt-2" onClick={onRetry}>
        <Trans>Спробувати ще раз</Trans>
      </Button>
    </StateBlock>
  )
}
