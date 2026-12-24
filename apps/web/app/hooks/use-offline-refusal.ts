import { useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'

/**
 * Asked before a write: offline it says that nothing was sent and answers `true`. The write itself
 * needs `networkMode: 'always'`, or the library parks it and sends it by itself after the reconnect.
 */
export function useOfflineRefusal(): () => boolean {
  const { t } = useLingui()
  return () => {
    if (navigator.onLine) return false
    toast.error(t`Немає з’єднання, тож нічого не надіслано. Спробуйте ще раз, коли воно з’явиться`)
    return true
  }
}
