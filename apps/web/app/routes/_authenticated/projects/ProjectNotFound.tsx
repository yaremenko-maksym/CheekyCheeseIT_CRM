import { Link } from '@tanstack/react-router'
import { CloudAlert, FolderX, RefreshCw, WifiOff } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { STATE_BUTTON, StateBlock } from './components/ProjectsState'

/**
 * No such project, or none for this viewer: the API does not tell the two apart. Every role that
 * reaches this page also reads `/projects`, so the way back is always there.
 */
export function ProjectNotFound() {
  return (
    <StateBlock
      icon={FolderX}
      testId="project-not-found"
      title={<Trans>Проєкт не знайдено</Trans>}
      text={<Trans>Можливо, у вас немає доступу до цього проєкту</Trans>}
    >
      <Button asChild variant="secondary" className={STATE_BUTTON}>
        <Link to="/projects">
          <Trans>Повернутися до списку</Trans>
        </Link>
      </Button>
    </StateBlock>
  )
}

/** Nothing to show and no answer: offline has its own words, a refusal and silence share one. */
export function ProjectLoadError({
  online,
  busy,
  onRetry,
}: {
  online: boolean
  busy: boolean
  onRetry: () => void
}) {
  if (!online) {
    return (
      <StateBlock
        icon={WifiOff}
        testId="project-offline-empty"
        title={<Trans>Немає з’єднання</Trans>}
        text={<Trans>Проєкт з’явиться, щойно з’єднання повернеться.</Trans>}
      />
    )
  }
  return (
    <StateBlock
      failed
      icon={CloudAlert}
      testId="project-load-error"
      title={<Trans>Не вдалося завантажити проєкт</Trans>}
      text={<Trans>Сервер не надіслав проєкт. Спробуйте ще раз.</Trans>}
    >
      <Button
        type="button"
        variant="secondary"
        className={STATE_BUTTON}
        aria-busy={busy || undefined}
        onClick={onRetry}
      >
        <RefreshCw
          aria-hidden
          // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator: motion only; `aria-busy` carries the state
          className={cn('mr-2 size-4 motion-reduce:animate-none', busy && 'animate-spin')}
        />
        <Trans>Повторити</Trans>
      </Button>
    </StateBlock>
  )
}
