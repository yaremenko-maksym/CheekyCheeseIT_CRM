import { useRef, type MouseEvent } from 'react'
import { pressStart } from '@/lib/press-start'

/** How long the buttons of a list take no press after the list moved. */
export const QUIET_MS = 500

/** How long a decided card keeps its place with the result: past any second press, and long enough to read. */
export const DECIDED_MS = 2000

/**
 * One guard for a list whose rows leave after an answer: the next row moves up to where the pressed
 * button stood, so the second press of a double one would answer it. Spread `guard` on the element
 * around the rows and call `hush` when something moved. A press that was seen to begin before the
 * move, or less than `QUIET_MS` after it, does nothing and moves no focus, however late it ends. A
 * click whose start nobody saw counts. The look of the buttons does not change.
 */
export function useQuietList() {
  const since = useRef(-Infinity)
  const refuses = (event: MouseEvent) => {
    // React sends the events of a form that a row opened through the list too; the form did not move.
    if (!event.currentTarget.contains(event.target as Node)) return false
    const start = pressStart(event)
    return start !== null && start.at - since.current < QUIET_MS
  }
  return {
    hush: () => {
      since.current = performance.now()
    },
    guard: {
      // The browser moves the focus here: a later Enter would press what it landed on.
      onMouseDownCapture: (event: MouseEvent) => {
        if (refuses(event)) event.preventDefault()
      },
      onClickCapture: (event: MouseEvent) => {
        if (!refuses(event)) return
        event.preventDefault()
        event.stopPropagation()
      },
    },
  }
}
