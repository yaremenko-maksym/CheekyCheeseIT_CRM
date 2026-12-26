import { useContext, type MouseEvent } from 'react'
import { Link, useRouter, type ErrorComponentProps } from '@tanstack/react-router'
import { I18nProvider } from '@lingui/react'
import { Trans } from '@lingui/react/macro'
import { CloudAlert, RotateCw } from 'lucide-react'
import { STATE_ACTION_CLASS, StateBlock, StateFrameContext } from '@/components/state-block'
import { Button } from '@/components/ui/button'
import { i18n } from '@/lib/i18n'
import { isChunkLoadFailure } from '@/lib/preload-error'
import { queryClient } from '@/lib/query-client'

/**
 * The router's `defaultErrorComponent`: a page that failed to load or to render. It never shows
 * anything of the error. The report goes out from the router's `defaultOnCatch`, not from here.
 */
export function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter()
  // The wizard sends every other address back to itself, so there the way home leads nowhere.
  const hasHome = useContext(StateFrameContext) !== 'card'

  const retry = (event: MouseEvent<HTMLButtonElement>) => {
    if (isChunkLoadFailure(error)) {
      // The browser keeps a failed module for the life of the page: only a new load asks again.
      window.location.reload()
      return
    }
    // The answer that broke the page is still cached, and the page would break on it again. Queries
    // of the shell have observers and stay; the failed page's have none.
    queryClient.removeQueries({ type: 'inactive' })
    // The button goes away with this state, and the focus would fall to the body. Every frame of
    // `StateBlock` has a `main`: the shell, the onboarding card, the public column.
    event.currentTarget.closest('main')!.focus()
    reset()
    void router.invalidate()
  }

  return (
    // An error of the root route is shown above the app's own provider.
    <I18nProvider i18n={i18n}>
      <StateBlock
        icon={CloudAlert}
        isError
        title={<Trans>Не вдалося відкрити сторінку</Trans>}
        text={<Trans>Сталася непередбачена помилка. Спробуйте ще раз трохи пізніше.</Trans>}
        actions={
          <>
            <Button onClick={retry} className={STATE_ACTION_CLASS}>
              <RotateCw aria-hidden="true" />
              <Trans>Повторити</Trans>
            </Button>
            {hasHome && (
              <Button asChild variant="secondary" className={STATE_ACTION_CLASS}>
                <Link to="/">
                  <Trans>На головну</Trans>
                </Link>
              </Button>
            )}
          </>
        }
      />
    </I18nProvider>
  )
}
