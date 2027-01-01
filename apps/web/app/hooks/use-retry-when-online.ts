import { useEffect, useState } from 'react'

/** Grows each time the network comes back after a failure. As a dependency it runs the load again. */
export function useRetryWhenOnline(failed: boolean): number {
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!failed) return
    const retry = () => setAttempt((n) => n + 1)
    window.addEventListener('online', retry)
    return () => window.removeEventListener('online', retry)
  }, [failed])
  return attempt
}
