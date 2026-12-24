import { useCallback, useRef } from 'react'
import { DOUBLE_PRESS_MS } from '@/lib/double-press'

/**
 * For a button that comes under a pointer that has just pressed another one: `changed()` when the
 * controls change, `tooSoon()` before the new one acts.
 */
export function useDoublePress() {
  const at = useRef(0)
  const changed = useCallback(() => {
    at.current = Date.now()
  }, [])
  const tooSoon = useCallback(() => Date.now() - at.current < DOUBLE_PRESS_MS, [])
  return { changed, tooSoon }
}
