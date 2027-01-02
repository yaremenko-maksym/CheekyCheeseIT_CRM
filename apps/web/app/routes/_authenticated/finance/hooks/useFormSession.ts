import { useCallback, useEffect, useRef } from 'react'

/**
 * SOL-RB-M-1: one opening of a write form is one session. The form can be closed and opened for
 * another row (or the same one again) while its write runs; the late answer then refreshes the
 * lists but must not close, clear or mark the form on screen.
 *
 * `key` names what the form shows, null while it is closed (a form without a subject passes its
 * `open`); every change of it ends the session, and so does an unmount. `onEnd` drops what the ended session left (the mutation state).
 *
 * Returns `startWrite`: call it on submit and pass the result along with the write as its variables.
 * `isCurrent()` then tells a callback whether that session is still the one on screen.
 */
export function useFormSession(
  key: string | boolean | null | undefined,
  onEnd: () => void,
): () => () => boolean {
  const session = useRef(0)
  const onEndRef = useRef(onEnd)
  useEffect(() => {
    onEndRef.current = onEnd
  })
  useEffect(
    () => () => {
      // Stryker disable next-line AssignmentOperator: equivalent — sessions are only compared for equality, so counting down tells them apart as well
      session.current += 1
      onEndRef.current()
    },
    [key],
  )
  return useCallback(
    () => {
      const mine = session.current
      return () => session.current === mine
    },
    // Stryker disable next-line ArrayDeclaration: any constant deps array keeps the callback stable, so no test can tell them apart
    [],
  )
}
