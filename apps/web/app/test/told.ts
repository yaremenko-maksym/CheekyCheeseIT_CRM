import { renderHook } from '@testing-library/react'
import { i18n } from '@/lib/i18n'
import { useVisibleFeedback } from '@/lib/undo-toast'

/** The success messages on screen now, as the person reads them; `clearSnackbars` empties them. */
export function toldNow(): string[] {
  const { result, unmount } = renderHook(() => useVisibleFeedback())
  const texts = result.current.map((entry) => i18n._(entry.message))
  unmount()
  return texts
}
