import { Link } from '@tanstack/react-router'
import { Compass, Home } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import { STATE_ACTION_CLASS, StateBlock } from '@/components/state-block'
import { Button } from '@/components/ui/button'

/** The router's `defaultNotFoundComponent`: an unknown path, inside the shell or outside it. */
export function NotFound() {
  return (
    <StateBlock
      icon={Compass}
      eyebrow={<Trans>Помилка 404</Trans>}
      title={<Trans>Сторінку не знайдено</Trans>}
      text={<Trans>Можливо, посилання застаріло або сторінку перемістили.</Trans>}
      actions={
        <Button asChild className={STATE_ACTION_CLASS} data-testid="not-found-home-link">
          <Link to="/">
            <Home aria-hidden="true" />
            <Trans>На головну</Trans>
          </Link>
        </Button>
      }
    />
  )
}
