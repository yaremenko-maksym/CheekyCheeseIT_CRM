import { useEffect, useRef, useState } from 'react'

/**
 * One decision at a time over several answers, held from the press to the render that shows what came
 * of it: a press before either render still meets the old buttons. Call `hold` with the request and
 * `release` when it is settled.
 */
export function useOneDecision() {
  const held = useRef(false)
  const [settled, setSettled] = useState<object>()
  useEffect(() => {
    held.current = false
  }, [settled])
  return {
    isHeld: () => held.current,
    hold: () => {
      held.current = true
    },
    // A new object each time: every answer is followed by a render.
    release: () => setSettled({}),
  }
}
