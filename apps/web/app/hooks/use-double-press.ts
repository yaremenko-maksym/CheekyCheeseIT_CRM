import { useLayoutEffect, useState, type KeyboardEvent, type SyntheticEvent } from 'react'
import { DOUBLE_PRESS_MS } from '@/lib/double-press'

function startPresses() {
  let at = 0
  return {
    changed: () => {
      at = Date.now()
    },
    tooSoon: () => Date.now() - at < DOUBLE_PRESS_MS,
  }
}

/**
 * For a button that comes under a pointer that has just pressed another one: `changed()` when the
 * controls change, `tooSoon()` before the new one acts.
 */
export function useDoublePress() {
  const [presses] = useState(startPresses)
  return presses
}

function startQuestion() {
  const shown = startPresses()
  /** Whether the press that is under way began too soon; `null`: nothing is pressed. */
  let early: boolean | null = null
  const begin = () => {
    early = shown.tooSoon()
  }
  return {
    shown: shown.changed,
    guard: {
      onPointerDownCapture: begin,
      onKeyDownCapture: (e: KeyboardEvent) => {
        // A held key goes on pressing the button that has the focus.
        if (e.repeat && /^(Enter| )$/.test(e.key) && (e.target as Element).closest('button'))
          e.preventDefault()
        else begin()
      },
      onClickCapture: (e: SyntheticEvent) => {
        if (early ?? shown.tooSoon()) {
          e.preventDefault()
          e.stopPropagation()
        }
        early = null
      },
      onInteractOutside: (e: Event) => {
        if (shown.tooSoon()) e.preventDefault()
      },
    },
  }
}

/**
 * For the content of a question: a press that begins or ends within half a second after the question
 * appeared answers nothing, and neither does a held key. It may be the rest of the press that asked.
 */
export function useQuestionGuard(open: boolean) {
  const [question] = useState(startQuestion)
  useLayoutEffect(() => {
    if (open) question.shown()
  }, [open, question])
  return question.guard
}
