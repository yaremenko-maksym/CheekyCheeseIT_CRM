import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'

/** A second tap comes within it; a decision about words just shown takes longer. */
export const LATE_PRESS_MS = 500

/**
 * The buttons of a question can appear right under the finger that asked it, so the second tap of a
 * double tap would answer it. A press that begins or ends within `LATE_PRESS_MS` of the opening does
 * nothing, and neither does a key held down since before it. Spread the result on the question.
 */
export function useLatePress(open: boolean) {
  const [ready, setReady] = useState(false)
  const beganEarly = useRef(false)

  useEffect(() => {
    if (!open) return
    const timer = setTimeout(() => setReady(true), LATE_PRESS_MS)
    return () => {
      clearTimeout(timer)
      setReady(false)
    }
  }, [open])

  const begin = () => {
    beganEarly.current = !ready
  }
  return {
    /** For tests: from here on a press counts. */
    'data-ready': ready || undefined,
    onPointerDownCapture: begin,
    // An early press takes no focus either: it stays on the way back.
    onMouseDownCapture: (event: MouseEvent) => {
      if (!ready) event.preventDefault()
    },
    onKeyDownCapture: (event: KeyboardEvent) => {
      if (!event.repeat) begin()
      else if (event.key === 'Enter' || event.key === ' ') event.preventDefault()
    },
    onClickCapture: (event: MouseEvent) => {
      const early = beganEarly.current || !ready
      // A screen reader presses without a pointer or a key: only the time counts for it.
      beganEarly.current = false
      if (!early) return
      event.preventDefault()
      event.stopPropagation()
    },
  }
}
