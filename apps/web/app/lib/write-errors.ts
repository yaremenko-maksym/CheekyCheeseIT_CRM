import { i18n } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { isAxiosError } from 'axios'
import { getApiErrorMessage, getAxiosStatus } from '@/lib/axios-utils'

/** Offline when the button was pressed: nothing left the browser. */
export class OfflineWriteError extends Error {}

/**
 * For a mutation with `networkMode: 'always'`. TanStack's default pauses a write made offline and
 * sends it by itself on reconnect, when the person may no longer mean it.
 */
export function assertOnline(): void {
  if (!navigator.onLine) throw new OfflineWriteError()
}

/** What became of a failed write: not sent, unknown, or refused with the reason of the server. */
export function writeErrorMessage(error: unknown, refused: string): string {
  if (error instanceof OfflineWriteError) {
    return i18n._(msg`Немає з’єднання. Нічого не надіслано.`)
  }
  const unanswered =
    (isAxiosError(error) && error.response === undefined) || (getAxiosStatus(error) ?? 0) >= 500
  if (unanswered) {
    return i18n._(
      msg`Сервер не підтвердив запис. Перевірте, чи він зберігся, перш ніж надсилати ще раз.`,
    )
  }
  return getApiErrorMessage(error, refused)
}
