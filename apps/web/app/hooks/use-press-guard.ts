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

/** By the clock of the press itself: a busy page handles an early press late. */
const isEarly = (event: { timeStamp: number }, since: number) =>
  event.timeStamp - since < PRESS_GUARD.ms

/**
 * Handlers for the element around the buttons. A press that begins or ends within `PRESS_GUARD.ms`
 * after `since` does nothing and moves no focus, and neither does a key that is still held down from before. The look
 * of the buttons does not change. `since` is on the clock of `performance.now()`.
 */
export function usePressGuard(since: RefObject<number>) {
  const beganEarly = useRef(false)
  return {
    onPointerDownCapture: (event: PointerEvent) => {
      beganEarly.current = isEarly(event, since.current)
    },
    // The browser moves the focus for a press here: a later Enter would press what it landed on.
    onMouseDownCapture: (event: MouseEvent) => {
      if (beganEarly.current || isEarly(event, since.current)) event.preventDefault()
    },
    onKeyDownCapture: (event: KeyboardEvent) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      // A held Enter presses a button again and again.
      if (event.repeat && (event.target as Element).closest('button')) event.preventDefault()
      else beganEarly.current = isEarly(event, since.current)
    },
    onClickCapture: (event: MouseEvent) => {
      const early = beganEarly.current || isEarly(event, since.current)
      beganEarly.current = false
      if (!early) return
      event.preventDefault()
      event.stopPropagation()
    },
  }
}

/** When a decision last left its place, on any screen. */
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
      lastLeft.current = performance.now()
    },
    [present],
  )
  return usePressGuard(lastLeft)
}
