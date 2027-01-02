import { Link } from '@tanstack/react-router'
import { CloudAlert, FolderX, RefreshCw, WifiOff } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import { Button } from '@/components/ui/button'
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
      titleAs="h1"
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
  titleAs,
  online,
  busy,
  onRetry,
}: {
  titleAs?: 'h1' | undefined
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
        titleAs={titleAs}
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
      titleAs={titleAs}
      text={<Trans>Спробуйте ще раз трохи пізніше.</Trans>}
    >
      <Button
        type="button"
        variant="secondary"
        className={STATE_BUTTON}
        aria-busy={busy || undefined}
        onClick={onRetry}
      >
        <RefreshCw aria-hidden className="mr-2 size-4" />
        <Trans>Повторити</Trans>
      </Button>
    </StateBlock>
  )
}
