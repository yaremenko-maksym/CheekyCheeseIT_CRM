import { useEffect, useRef, useState } from 'react'

export const ROUTE_PENDING_DELAY = 180
export const ROUTE_PENDING_MINIMUM = 250

/**
 * Keep the page footprint during an initial data load. The placeholder only mounts for
 * slow loads and stays mounted briefly if the result arrives just after it appears.
 * Call with the primary query's initial loading state so background refreshes keep the page.
 */
export function useRoutePending(loading: boolean) {
  const [visible, setVisible] = useState(false)
  const shownAt = useRef(0)

  useEffect(() => {
    if (loading && !visible) {
      const timeout = window.setTimeout(() => {
        shownAt.current = performance.now()
        setVisible(true)
      }, ROUTE_PENDING_DELAY)
      return () => window.clearTimeout(timeout)
    }
    if (!loading && visible) {
      const remaining = Math.max(0, ROUTE_PENDING_MINIMUM - (performance.now() - shownAt.current))
      const timeout = window.setTimeout(() => setVisible(false), remaining)
      return () => window.clearTimeout(timeout)
    }
    return undefined
  }, [loading, visible])

  return { pending: loading || visible, showSkeleton: visible }
}
