import { useEffect, useEffectEvent, useLayoutEffect, useRef, type KeyboardEvent } from 'react'

/** The CSS half of the rule is `.quiet-start` in `globals.css`: keep the two times equal. */
export const QUIET_MS = 500

/** Enter and Space press a control; in a text they are typing. */
const isPressKey = ({ key, target }: { key: string; target: EventTarget | null }) =>
  key === 'Enter'
    ? !(target instanceof HTMLTextAreaElement)
    : key === ' ' && target instanceof HTMLButtonElement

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
      // A busy page shows the box later than it builds it; the styles count from that frame too.
      requestAnimationFrame(() => {
        openedAt.current = performance.now()
      })
      if (isQuiet) watchPresses()
    },
    // The press counts from its beginning: Radix reports a touch only when the finger is up.
    isTooEarly: (event) => isQuiet && isEarly(event.detail.originalEvent.timeStamp),
    className: isQuiet ? 'quiet-start' : undefined,
    onKeyDownCapture: isQuiet
      ? (event) => {
          if (!isPressKey(event) || !(event.repeat || isEarly(event.timeStamp))) return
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
  // Stryker disable next-line ArrayDeclaration: any constant list runs once
  useLayoutEffect(() => start(), [])
  return null
}

/** So far from its first one, px, a second press is still a press on the same place. */
const SAME_PLACE = 40

/** The dialog or the sheet a press is in; a popover or a menu, also one of a dialog, is neither. */
const boxOf = (target: EventTarget | null) =>
  target instanceof Element && !target.closest('[data-radix-popper-content-wrapper]')
    ? target.closest<HTMLElement>('[role=dialog], [role=alertdialog]')
    : null

/**
 * The other end of the same rule, for every dialog and sheet: the press that closed one is over with
 * it, so its second tap, or the key that is still held, must not press what stood behind. Counted
 * from the close, which may come later than the press; a press on another place counts at once.
 */
function watchClosedBoxes() {
  let last: { box: HTMLElement; key?: string; x: number; y: number } | undefined
  let closedAt: number | undefined
  let isSecond = false
  const observer = new MutationObserver(() => {
    if (last!.box.isConnected && last!.box.dataset['state'] !== 'closed') return
    observer.disconnect()
    closedAt = performance.now()
  })
  const remember = (box: HTMLElement | null, press: { key?: string; x: number; y: number }) => {
    observer.disconnect()
    closedAt = undefined
    last = box ? { ...press, box } : undefined
    if (last)
      observer.observe(document, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['data-state'],
      })
  }
  const isJustClosed = (at: number) => closedAt !== undefined && at - closedAt < QUIET_MS
  const stop = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
  }
  document.addEventListener(
    'pointerdown',
    (event) => {
      const { clientX: x, clientY: y } = event
      // A screen reader presses without a place: 0, 0.
      isSecond =
        (x !== 0 || y !== 0) &&
        last !== undefined &&
        last.key === undefined &&
        Math.hypot(x - last.x, y - last.y) <= SAME_PLACE &&
        isJustClosed(event.timeStamp)
      if (isSecond) stop(event)
      else remember(boxOf(event.target), { x, y })
    },
    true,
  )
  // All that the browser makes of one press; a key clicks with `detail` 0.
  for (const type of ['mousedown', 'pointerup', 'mouseup', 'click'] as const)
    document.addEventListener(type, (event) => isSecond && (type !== 'click' || event.detail !== 0) && stop(event), true)
  document.addEventListener(
    'keydown',
    (event) => {
      const isSame = last?.key === event.key && closedAt !== undefined && isPressKey(event)
      if (isSame && (event.repeat || isJustClosed(event.timeStamp))) stop(event)
      else if (!event.repeat)
        remember(isPressKey(event) ? boxOf(event.target) : null, { key: event.key, x: 0, y: 0 })
    },
    true,
  )
}
watchClosedBoxes()
