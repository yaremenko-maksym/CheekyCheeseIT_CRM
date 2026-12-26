import { useLayoutEffect, useState, type KeyboardEvent, type SyntheticEvent } from 'react'
import { DOUBLE_PRESS_MS } from '@/lib/double-press'

function startPresses() {
  let at = 0
  return {
    changed: () => {
      at = Date.now()
    },
    /** `late`: how long ago the press was made. */
    tooSoon: (late = 0) => Date.now() - late - at < DOUBLE_PRESS_MS,
  }
}

/** A busy page hears a press later than it was made. */
const lateness = (e: { timeStamp: number }) => Math.max(0, performance.now() - e.timeStamp)

function startButtons() {
  const { changed, tooSoon } = startPresses()
  // `window.event` is the press that is being handled; outside of one there is none.
  return { changed, tooSoon: () => tooSoon(window.event ? lateness(window.event) : 0) }
}

/**
 * For a button that comes under a pointer that has just pressed another one: `changed()` when the
 * controls change, `tooSoon()` before the new one acts.
 */
export function useDoublePress() {
  const [presses] = useState(startButtons)
  return presses
}

const RELEASES = ['pointerup', 'pointercancel', 'keyup'] as const
/** The click of a press comes right with its release. */
const CLICK_MS = 100

function startQuestion() {
  const shown = startPresses()
  /** Whether the press that is under way began too soon; `null`: nothing is pressed. */
  let early: boolean | null = null
  let releases = new AbortController()
  let over: ReturnType<typeof setTimeout> | undefined
  /** For the time of one click beside the sheet: it is too soon to close anything. */
  let refused = false
  const begin = (e: SyntheticEvent) => {
    clearTimeout(over)
    releases.abort()
    releases = new AbortController()
    early = shown.tooSoon(lateness(e))
    // Tab or a scroll ends without a click: a later click that comes alone is not a part of it.
    const release = () => {
      over = setTimeout(() => (early = null), CLICK_MS)
    }
    for (const type of RELEASES)
      document.addEventListener(type, release, { capture: true, signal: releases.signal })
  }
  const click = (e: SyntheticEvent, tooSoon: boolean) => {
    if (tooSoon) {
      e.preventDefault()
      e.stopPropagation()
    }
    early = null
  }
  const presses = {
    onPointerDownCapture: begin,
    // The browser moves the focus for a press that answers nothing, too. A field is no answer.
    onMouseDownCapture: (e: SyntheticEvent) => {
      if (early && !(e.target as Element).closest('input, textarea')) e.preventDefault()
    },
    onKeyDownCapture: (e: KeyboardEvent) => {
      // A held key goes on pressing the button that has the focus.
      if (e.repeat && /^(Enter| )$/.test(e.key) && (e.target as Element).closest('button'))
        e.preventDefault()
      else begin(e)
    },
    onClickCapture: (e: SyntheticEvent) => click(e, early ?? shown.tooSoon(lateness(e))),
  }
  return {
    shown: shown.changed,
    /**
     * For what moves under a finger instead of appearing: `shown()` when it moves. Nobody has asked
     * anything, so a click whose start was not seen, as a screen reader makes it, counts at once.
     */
    moving: { ...presses, onClickCapture: (e: SyntheticEvent) => click(e, early ?? false) },
    /** For an element around a `BottomSheet`, whose backdrop is in the reach of the presses too. */
    sheet: {
      ...presses,
      onClickCapture: (e: SyntheticEvent) => {
        // The sheet listens for a press beside it on the pressed element, once. A click that does
        // not get there leaves the listener for the next one, which would close the sheet. So a
        // refused click goes as far as the element, and no handler of the page hears it.
        const tooSoon = early ?? shown.tooSoon(lateness(e))
        early = null
        if (!(e.target as Element).closest('[role=dialog], [role=alertdialog]')) refused = tooSoon
        else if (tooSoon) {
          e.preventDefault()
          e.target.addEventListener('click', (click) => click.stopPropagation(), { once: true })
        }
      },
      onClick: () => {
        refused = false
      },
    },
    /** Whether the click that asks to close the sheet is the rest of the press that opened it. */
    refused: () => refused,
    guard: {
      ...presses,
      // Radix reports a touch when the finger is up: the press itself is `originalEvent`.
      onInteractOutside: (e: CustomEvent<{ originalEvent: Event }>) => {
        if (shown.tooSoon(lateness(e.detail.originalEvent))) e.preventDefault()
      },
    },
  }
}

/** `guard` goes on the content of a Radix dialog; `sheet` and `refused` are for a `BottomSheet`. */
export function useQuestion(open: boolean) {
  const [question] = useState(startQuestion)
  useLayoutEffect(() => {
    if (open) question.shown()
  }, [open, question])
  return question
}

/**
 * For the content of a question: a press that begins or ends within half a second after the question
 * appeared answers nothing, and neither does a held key. It may be the rest of the press that asked.
 */
export function useQuestionGuard(open: boolean) {
  return useQuestion(open).guard
}
