import {
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from 'react'
import { useIsPresent } from 'motion/react'
import { PRESS_GUARD } from '@/lib/press-guard'
// The other end of the rule, for the whole app: the second tap of a press that closed a dialog.
import './use-quiet-start'

/** By the clock of the press itself: a busy page handles an early press late. */
const isEarly = (event: { timeStamp: number }, since: number) =>
  event.timeStamp - since < PRESS_GUARD.ms

/**
 * Handlers for the element around the buttons. A press that begins or ends within `PRESS_GUARD.ms`
 * after `since` does nothing and moves no focus, and neither does a key that is still held down from
 * before. A click that no press was seen to start counts at once: a screen reader sends one like that.
 * The look of the buttons does not change. `since` is on the clock of `performance.now()`.
 */
export function usePressGuard(since: RefObject<number>) {
  /** The start of the press that is under way: by a finger, a mouse or a key. */
  const start = useRef<{ isEarly: boolean }>(undefined)
  return {
    onPointerDownCapture: (event: PointerEvent) => {
      start.current = { isEarly: isEarly(event, since.current) }
    },
    // The browser moves the focus for a press here: a later Enter would press what it landed on.
    onMouseDownCapture: (event: MouseEvent) => {
      if (start.current?.isEarly || isEarly(event, since.current)) event.preventDefault()
    },
    onKeyDownCapture: (event: KeyboardEvent) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      // A held Enter presses a button again and again.
      if (event.repeat && (event.target as Element).closest('button')) event.preventDefault()
      else start.current = { isEarly: isEarly(event, since.current) }
    },
    onClickCapture: (event: MouseEvent) => {
      const press = start.current
      start.current = undefined
      if (!press || !(press.isEarly || isEarly(event, since.current))) return
      event.preventDefault()
      event.stopPropagation()
    },
  }
}

/**
 * Notes now as the time of a change on the screen, and again once the frame that shows it is drawn: a
 * busy page draws late, and nobody can read what is not there yet. Returns what stops the second note.
 */
export function noteChange(at: RefObject<number>): () => void {
  const note = () => {
    at.current = performance.now()
  }
  note()
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(note)
  })
  return () => cancelAnimationFrame(frame)
}

/**
 * The guard of buttons that move or change places under a finger: they take no press for a moment
 * after `state` changes. `fromStart` holds them as they come to the screen too.
 */
export function useChangeGuard(state: string | boolean, fromStart = false) {
  const changedAt = useRef(-Infinity)
  const shown = useRef(fromStart ? undefined : state)
  useLayoutEffect(() => {
    if (shown.current === state) return
    shown.current = state
    return noteChange(changedAt)
  }, [state])
  return usePressGuard(changedAt)
}

/** When a decision last left its place, on any screen. */
// Stryker disable next-line ObjectLiteral: no time at all guards nothing either, like one long ago
const lastLeft = { current: -Infinity }

/**
 * The guard of the answers to a decision. When one leaves the screen the next moves up to where it
 * stood, so for a moment no answer takes a press: only a row that has been read there is answered.
 */
export function useDecisionGuard() {
  // An animated row goes twice: when it begins to fade, and when it has given up its height.
  const present = useIsPresent()
  useLayoutEffect(
    () => () => {
      noteChange(lastLeft)
    },
    [present],
  )
  return usePressGuard(lastLeft)
}
