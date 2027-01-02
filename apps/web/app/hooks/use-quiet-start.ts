import { useEffect, useEffectEvent, useLayoutEffect, useRef, type KeyboardEvent } from 'react'

/** The CSS half of the rule is `.quiet-start` in `globals.css`: keep the two times equal. */
export const QUIET_MS = 500

/** Enter and Space press a control; in a text they are typing. */
const isPressKey = ({ key, target }: { key: string; target: EventTarget | null }) =>
  key === 'Enter'
    ? !(target instanceof HTMLTextAreaElement)
    : key === ' ' && target instanceof HTMLButtonElement

/** The box that was put into the page after every other one. */
const lastQuietBox = () => [...document.querySelectorAll<HTMLElement>('.quiet-start')].at(-1)

type OutsideEvent = CustomEvent<{ originalEvent: Event }>

/**
 * A question opens under the hand that asked for it: the second press of a double press, or a held
 * Enter, must neither answer nor close it. For its first moments no press inside counts (CSS: the
 * controls are not hit), nor one outside, nor Enter and Space; a held key never does. A panel beside
 * its page (`isBeside`) leaves the presses outside it alone.
 */
export function useQuietStart(
  isQuiet: boolean,
  isBeside = false,
): {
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
    const options = { capture: true, signal: over.signal } as const
    const early = markPresses(options)
    const box = lastQuietBox()
    // Stryker disable next-line OptionalChaining: equivalent, a panel beside its page starts from inside its own box, so there is one
    const isOurs = (event: Event) => !isBeside || !!box?.contains(event.target as Node)
    document.addEventListener(
      'pointerdown',
      (event) => {
        const isClosed = !box?.isConnected || box.dataset['state'] === 'closed'
        if (isClosed || !isEarly(event.timeStamp)) over.abort()
        early.start(isOurs(event))
      },
      options,
    )
    document.addEventListener(
      'mousedown',
      (event) => {
        if (!early.has(event) && !(isEarly(event.timeStamp) && isOurs(event))) return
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
        if (event.detail === 0 || !early.has(event)) return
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
          if (!isPressKey(event) || !(event.repeat || isEarly(event.timeStamp))) return
          event.preventDefault()
          event.stopPropagation()
        }
      : undefined,
  }
}

/** Starts the quiet time now, and again when the box is opened on its way out: it never left the page. */
function watchBox(start: () => void) {
  start()
  const box = lastQuietBox()
  if (!box) return
  const observer = new MutationObserver(() => box.dataset['state'] === 'open' && start())
  observer.observe(box, { attributeFilter: ['data-state'] })
  return () => observer.disconnect()
}

/**
 * Stands inside the box and starts the quiet time when the box appears. Radix's `onOpenAutoFocus`
 * cannot: it is not called when a field of the box takes the focus itself.
 */
export function QuietStart({ onAppear }: { onAppear: () => void }) {
  const start = useEffectEvent(onAppear)
  // Stryker disable next-line ArrayDeclaration: any constant list runs once
  useLayoutEffect(() => watchBox(() => start()), [])
  return null
}

/** The click of a press comes with its release; one later than this, ms, belongs to no seen press. */
const RELEASE_MS = 100

/**
 * The mark of a press that was seen to start, for the events that end it. A screen reader may send a
 * click without a start: nobody has marked it, and the mark of an earlier press is over by then.
 */
function markPresses(options: { capture: true; signal?: AbortSignal }) {
  let isMarked = false
  let releasedAt: number | undefined
  document.addEventListener('pointerup', (event) => (releasedAt = event.timeStamp), options)
  document.addEventListener('pointercancel', () => (isMarked = false), options)
  return {
    start: (isRefused: boolean) => {
      isMarked = isRefused
      releasedAt = undefined
    },
    has: (event: Event) =>
      isMarked && (releasedAt === undefined || event.timeStamp - releasedAt < RELEASE_MS),
  }
}

/** The time of a close that has not come. */
const NOT_CLOSED = -Infinity

/** So far from its first one, px, a second press is still a press on the same place. */
const SAME_PLACE = 40

const BOXES = '[role=dialog], [role=alertdialog]'
const POPPER = '[data-radix-popper-content-wrapper]'

/** The dialog, the sheet or the menu a press is in; a popover, also one of a dialog, is none. */
const boxOf = (target: EventTarget | null) => {
  if (!(target instanceof Element)) return null
  const isPopover = target.closest(POPPER)
  return target.closest<HTMLElement>(isPopover ? '[role=menu]' : BOXES)
}

/**
 * The open box a press beside it may close: the top one. A box beside a page that stays in use closes
 * by no press on that page, so a press in the page itself (`#root`) is none, nor one in a popover.
 */
const boxBeside = (target: EventTarget | null) =>
  target instanceof Element && !target.closest(`#root, ${POPPER}`)
    ? [...document.querySelectorAll<HTMLElement>(BOXES)]
        .filter((box) => box.dataset['state'] !== 'closed' && !box.closest(POPPER))
        .at(-1)
    : undefined

/**
 * A message with a button starts quiet by the styles alone, so an early press falls through its
 * button to the message; a finger lifted later would still press the button.
 */
const isOnQuietMessage = (target: EventTarget | null) =>
  target instanceof Element &&
  [
    ...(target.closest('[data-feedback], [data-sonner-toast]')?.querySelectorAll('button, a') ??
      []),
  ].some((button) => getComputedStyle(button).pointerEvents === 'none')

/**
 * The other end of the same rule, for every dialog, sheet and menu: the press that closed one is over with
 * it, so its second tap, or the key that is still held, must not press what stood behind. Counted
 * from the close, which may come later than the press; a press on another place counts at once. A
 * finger that came down on a box and goes up after its close presses nothing at all.
 */
function watchClosedBoxes() {
  let last: { box: HTMLElement; key?: string; x: number; y: number } | undefined
  let closedAt = NOT_CLOSED
  const refused = markPresses({ capture: true })
  const seen = markPresses({ capture: true })
  /** The box of this very press has closed before its end. */
  const isLate = (event: Event) => closedAt !== NOT_CLOSED && seen.has(event)
  const observer = new MutationObserver(() => {
    if (last!.box.isConnected && last!.box.dataset['state'] !== 'closed') return
    observer.disconnect()
    closedAt = performance.now()
  })
  const remember = (box: HTMLElement | null, press: { key?: string; x: number; y: number }) => {
    observer.disconnect()
    closedAt = NOT_CLOSED
    last = box ? { ...press, box } : undefined
    if (last)
      observer.observe(document, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['data-state'],
      })
  }
  const isJustClosed = (at: number) => at - closedAt < QUIET_MS
  const stop = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
  }
  document.addEventListener(
    'pointerdown',
    (event) => {
      const { clientX: x, clientY: y } = event
      // A screen reader presses without a place: 0, 0.
      const isSecond =
        (x !== 0 || y !== 0) &&
        last !== undefined &&
        last.key === undefined &&
        Math.hypot(x - last.x, y - last.y) <= SAME_PLACE &&
        isJustClosed(event.timeStamp)
      const isRefused = isSecond || isOnQuietMessage(event.target)
      refused.start(isRefused)
      if (isRefused) return stop(event)
      seen.start(true)
      remember(boxOf(event.target) ?? boxBeside(event.target) ?? null, { x, y })
    },
    true,
  )
  // All that the browser makes of one press; a key clicks with `detail` 0.
  for (const type of ['mousedown', 'pointerup', 'mouseup', 'click'] as const)
    document.addEventListener(
      type,
      (event) => {
        if (type === 'click' && event.detail === 0) return
        // What drags a sheet has to hear its finger go up, also when the sheet is closed by then.
        if (refused.has(event) || (type !== 'pointerup' && isLate(event))) stop(event)
      },
      true,
    )
  document.addEventListener(
    'keydown',
    (event) => {
      const isSame = last?.key === event.key && closedAt !== NOT_CLOSED && isPressKey(event)
      if (isSame && (event.repeat || isJustClosed(event.timeStamp))) stop(event)
      else if (!event.repeat)
        remember(isPressKey(event) ? boxOf(event.target) : null, { key: event.key, x: 0, y: 0 })
    },
    true,
  )
}
watchClosedBoxes()
