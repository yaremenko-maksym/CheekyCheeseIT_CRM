import { act, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach } from 'vitest'

/**
 * For a file that renders the real `<Toaster />`: call it once at the top level.
 *
 * Sonner removes a closed toast with a 200 ms `setTimeout` that it does not clear on unmount. After
 * the last test of a file that timer fires without `window`, and Vitest reports "window is not
 * defined" with every test green. So each test closes its toasts and waits until they are gone. This
 * hook runs before the Testing Library cleanup, because hooks run in reverse order of registration.
 */
export function clearToastsAfterEach(): void {
  afterEach(async () => {
    act(() => void toast.dismiss())
    await waitFor(() => {
      if (document.querySelector('[data-sonner-toast]')) throw new Error('a toast is still open')
    })
  })
}
