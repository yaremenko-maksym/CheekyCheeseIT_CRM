import { useEffect, useEffectEvent, useLayoutEffect, useRef, type KeyboardEvent } from 'react'

/** The CSS half of the rule is `.quiet-start` in `globals.css`: keep the two times equal. */
export const QUIET_MS = 500

type OutsideEvent = CustomEvent<{ originalEvent: Event }>

/**
 * A question opens under the hand that asked for it: the second press of a double press, or a held
 * Enter, must neither answer nor close it. For its first moments no press inside counts (CSS: the
 * controls are not hit), nor one outside, nor Enter and Space; a held key never does.
 */
export function useQuietStart(isQuiet: boolean): {
  open: () => void
  isTooEarly: (event: OutsideEvent) => boolean
  className: string | undefined
  onKeyDownCapture: ((event: KeyboardEvent) => void) | undefined
} {
  const openedAt = useRef(-Infinity)
  const watch = useRef<AbortController>(undefined)
  // Stryker disable next-line ArrayDeclaration: equivalent, a list with one constant never changes either
  useEffect(() => () => watch.current?.abort(), [])
  const isEarly = (at: number) => at - openedAt.current < QUIET_MS
  /**
   * An early press hits no control, but the browser still moves the focus for it, and a finger that
   * stays down until the controls are back, or a press that a busy page hears only then, would press
   * one. Over with the first later press, or when the box is closed.
   */
  const watchPresses = () => {
    watch.current?.abort()
    const over = new AbortController()
    watch.current = over
    const options = { capture: true, signal: over.signal }
    let beganEarly = false
    // It has just been put into the page, after every other one.
    const box = [...document.querySelectorAll<HTMLElement>('.quiet-start')].at(-1)
    document.addEventListener(
      'pointerdown',
      (event) => {
        const isClosed = !box?.isConnected || box.dataset['state'] === 'closed'
        beganEarly = !isClosed && isEarly(event.timeStamp)
        if (!beganEarly) over.abort()
      },
      options,
    )
    document.addEventListener(
      'mousedown',
      (event) => {
        if (!beganEarly && !isEarly(event.timeStamp)) return
        event.preventDefault()
        // Some fields take the focus themselves on this event.
        event.stopPropagation()
      },
      options,
    )
    document.addEventListener(
      'click',
      (event) => {
        // A key clicks with `detail` 0.
        if (!beganEarly || event.detail === 0) return
        event.preventDefault()
        event.stopPropagation()
      },
      options,
    )
  }
  return {
    open: () => {
      openedAt.current = performance.now()
      // A busy page shows the box later than it builds it. The styles count from the time of that
      // frame, so this does too: a later one would drop a press on a control that is back already.
      requestAnimationFrame((frame) => {
        openedAt.current = frame
      })
      if (isQuiet) watchPresses()
    },
    // The press counts from its beginning: Radix reports a touch only when the finger is up.
    isTooEarly: (event) => isQuiet && isEarly(event.detail.originalEvent.timeStamp),
    className: isQuiet ? 'quiet-start' : undefined,
    onKeyDownCapture: isQuiet
      ? (event) => {
          const isPress =
            event.key === 'Enter'
              ? !(event.target instanceof HTMLTextAreaElement)
              : event.key === ' ' && event.target instanceof HTMLButtonElement
          if (!isPress || !(event.repeat || isEarly(event.timeStamp))) return
          event.preventDefault()
          event.stopPropagation()
        }
      : undefined,
  }
}

/**
 * Stands inside the box and starts the quiet time when the box appears. Radix's `onOpenAutoFocus`
 * cannot: it is not called when a field of the box takes the focus itself.
 */
export function QuietStart({ onAppear }: { onAppear: () => void }) {
  const start = useEffectEvent(onAppear)
  useLayoutEffect(() => start(), [])
  return null
}
