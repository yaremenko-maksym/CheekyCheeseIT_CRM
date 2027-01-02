import { Trans } from '@lingui/react/macro'
import { useOnline } from '@/hooks/use-online'

/** The second line of a failed read. Only offline does the page know why; a 500 is no connection matter. */
export function RetryAdvice() {
  return useOnline() ? (
    <Trans>Спробуйте ще раз трохи пізніше.</Trans>
  ) : (
    <Trans>Перевірте з’єднання і спробуйте ще раз.</Trans>
  )
}
