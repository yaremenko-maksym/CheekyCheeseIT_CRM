import { useEffect, useState } from 'react'

/** A second tap comes within it; a decision about words just shown takes longer. */
export const LATE_PRESS_MS = 500

/** The click of a press comes right after its release, on a touch screen a little later. */
export const CLICK_AFTER_RELEASE_MS = 100

/**
 * The buttons of a question can appear right under the finger that asked it, so the second tap of a
 * double tap would answer it. A press that begins or ends within `LATE_PRESS_MS` of the opening does
 * nothing and takes no focus, beside the question too, and neither does a key held down since before
 * it. The time is the one of the event: a busy page may hear of an early press only later.
 * Spread the result on the question.
 */
export function useLatePress(open: boolean) {
  const [ready, setReady] = useState(false)

  useEffect(() => {
    if (!open) return
    const openedAt = performance.now()
    const isEarly = (event: Event) => event.timeStamp - openedAt < LATE_PRESS_MS
    /** The press on its way began early. */
    let beganEarly = false
    let over: ReturnType<typeof setTimeout> | undefined
    const begin = (event: Event) => {
      clearTimeout(over)
      beganEarly = isEarly(event)
    }
    // A press can end without a click, let go beside the button: it must not take a later one with it.
    const release = () => {
      over = setTimeout(() => {
        beganEarly = false
      }, CLICK_AFTER_RELEASE_MS)
    }
    const listeners = new AbortController()
    const on = <K extends keyof DocumentEventMap>(
      type: K,
      listener: (event: DocumentEventMap[K]) => void,
    ) => document.addEventListener(type, listener, { capture: true, signal: listeners.signal })

    on('pointerdown', begin)
    on('mousedown', (event) => {
      if (beganEarly || isEarly(event)) event.preventDefault()
    })
    on('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      // A held Enter still writes line after line in a field of the question.
      if (!event.repeat) begin(event)
      else if ((event.target as Element).closest('button, a')) event.preventDefault()
    })
    on('pointerup', release)
    on('pointercancel', release)
    on('keyup', release)
    on('click', (event) => {
      // A screen reader presses without a pointer or a key: only the time counts for it.
      if (!beganEarly && !isEarly(event)) return
      beganEarly = false
      event.preventDefault()
      event.stopPropagation()
    })

    const timer = setTimeout(() => setReady(true), LATE_PRESS_MS)
    return () => {
      listeners.abort()
      clearTimeout(timer)
      setReady(false)
    }
  }, [open])

  /** For tests: from here on a press counts. */
  return { 'data-ready': ready || undefined }
}
