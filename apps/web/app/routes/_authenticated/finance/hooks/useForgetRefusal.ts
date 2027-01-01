import { useEffect, useRef } from 'react'

/**
 * A refusal may be about the day that was sent, so its reason goes with that day, whoever changes it:
 * the person, or the form that moves it to the earliest day allowed. A refusal that comes after the
 * change stays.
 */
export function useForgetRefusal(
  day: string,
  { isError, reset }: { isError: boolean; reset: () => void },
) {
  const last = useRef(day)
  useEffect(() => {
    if (last.current === day) return
    last.current = day
    if (isError) reset()
  }, [day, isError, reset])
}
