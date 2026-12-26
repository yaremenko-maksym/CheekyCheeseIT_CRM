import { Link } from '@tanstack/react-router'
import { CircleAlert, UsersRound, WifiOff } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import { Notice, RetryButton } from '@/components/user-profile/ProfileStates'
import { Button } from '@/components/ui/button'
import { useTeamFrame } from '../../use-team-frame'

/** Not found or no access: the two are not told apart. */
export function TeamNotFound({ userRole }: { userRole: string | undefined }) {
  const heading = useTeamFrame() === 'page' ? 'h1' : 'h2'
  return (
    <Notice
      heading={heading}
      testId="team-not-found"
      icon={UsersRound}
      title={<Trans>Команду не знайдено</Trans>}
      action={
        // A DROP has no list to go back to.
        userRole === 'DROP' ? null : (
          <Button asChild variant="secondary" className="h-11 px-5">
            <Link to="/team" search>
              <Trans>До списку команд</Trans>
            </Link>
          </Button>
        )
      }
    >
      <Trans>Можливо, її архівували або у вас немає доступу.</Trans>
    </Notice>
  )
}

/** The team did not come: that is not the same as there being none. */
export function TeamLoadFailed({
  online,
  retrying,
  onRetry,
}: {
  online: boolean
  retrying: boolean
  onRetry: () => void
}) {
  const heading = useTeamFrame() === 'page' ? 'h1' : 'h2'
  return (
    <div role="alert">
      <Notice
        heading={heading}
        testId="team-load-failed"
        icon={online ? CircleAlert : WifiOff}
        // Stryker disable next-line StringLiteral: colour only; happy-dom computes no styles
        tone={online ? 'text-destructive' : 'text-amber-300'}
        title={
          online ? <Trans>Не вдалося завантажити команду</Trans> : <Trans>Немає з’єднання</Trans>
        }
        action={<RetryButton retrying={retrying} onRetry={onRetry} />}
      >
        {online ? (
          <Trans>Спробуйте ще раз трохи пізніше.</Trans>
        ) : (
          <Trans>Перевірте з’єднання і спробуйте ще раз.</Trans>
        )}
      </Notice>
    </div>
  )
}
