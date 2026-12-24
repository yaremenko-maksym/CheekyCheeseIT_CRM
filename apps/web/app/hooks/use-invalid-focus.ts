import { useEffect, useRef } from 'react'
import { focusFirstInvalid } from '@/lib/focus-first-invalid'

/** For the form's store: how many submits it has answered, 0 while it checks one. */
export const answeredSubmits = (state: { isSubmitting: boolean; submissionAttempts: number }) =>
  state.isSubmitting ? 0 : state.submissionAttempts

/** After a refused submit the focus goes to the first wrong field inside the box. */
export function useInvalidFocus<T extends HTMLElement>(answered: number) {
  const box = useRef<T>(null)
  useEffect(() => {
    if (answered > 0) focusFirstInvalid(box.current)
  }, [answered])
  return box
}
