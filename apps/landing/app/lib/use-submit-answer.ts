import { useEffect, useRef, useState, type RefObject } from 'react'

export interface SubmitAnswer {
  /** Attach to the error banner and to the success card (only one is rendered at a time). */
  answerRef: RefObject<HTMLDivElement>
  /** Call in the same update that renders the answer. */
  showAnswer: () => void
}

/**
 * Brings the answer to a submit to the visitor: on a phone the banner and the
 * success card are above the screen when the submit button is pressed. Focus
 * makes a screen reader say the answer.
 *
 * A counter, not the message, starts the effect: the same error twice in a row
 * must be shown twice.
 */
export function useSubmitAnswer(): SubmitAnswer {
  const answerRef = useRef<HTMLDivElement>(null)
  const [answers, setAnswers] = useState(0)

  useEffect(() => {
    const answer = answerRef.current
    if (answers === 0 || !answer) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    answer.focus({ preventScroll: true })
    answer.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' })
  }, [answers])

  return { answerRef, showAnswer: () => setAnswers((n) => n + 1) }
}
