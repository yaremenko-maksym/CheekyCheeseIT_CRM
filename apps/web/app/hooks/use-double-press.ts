import { useState } from 'react'
import { DOUBLE_PRESS_MS } from '@/lib/double-press'

function startPresses() {
  let at = 0
  return {
    changed: () => {
      at = Date.now()
    },
    tooSoon: () => Date.now() - at < DOUBLE_PRESS_MS,
  }
}

/**
 * For a button that comes under a pointer that has just pressed another one: `changed()` when the
 * controls change, `tooSoon()` before the new one acts.
 */
export function useDoublePress() {
  const [presses] = useState(startPresses)
  return presses
}
