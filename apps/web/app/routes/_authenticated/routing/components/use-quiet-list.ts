import { useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react'

/** How long the buttons of a list take no press after the list moved. */
export const QUIET_MS = 500

/** How long a decided card keeps its place with the result: past any second press, and long enough to read. */
export const DECIDED_MS = 2000

/**
 * One guard for a list whose rows leave after an answer: the next row moves up to where the pressed
 * button stood, so the second press of a double one would answer it. Spread `guard` on the element
 * around the rows and call `hush` when something moved. A press that begins or ends too early does
 * nothing and moves no focus; the look of the buttons does not change.
 */
export function useQuietList() {
  const since = useRef(-Infinity)
  const beganEarly = useRef(false)
  // By the clock of the press itself: a busy page handles an early press late.
  const isEarly = (event: { timeStamp: number }) => event.timeStamp - since.current < QUIET_MS
  return {
    hush: () => {
      since.current = performance.now()
    },
    guard: {
      onPointerDownCapture: (event: PointerEvent) => {
        beganEarly.current = isEarly(event)
      },
      // The browser moves the focus here: a later Enter would press what it landed on.
      onMouseDownCapture: (event: MouseEvent) => {
        if (beganEarly.current || isEarly(event)) event.preventDefault()
      },
      onKeyDownCapture: (event: KeyboardEvent) => {
        beganEarly.current = isEarly(event)
      },
      onClickCapture: (event: MouseEvent) => {
        const early = beganEarly.current || isEarly(event)
        beganEarly.current = false
        if (!early) return
        event.preventDefault()
        event.stopPropagation()
      },
    },
  }
}
