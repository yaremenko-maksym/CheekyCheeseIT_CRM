import { useLayoutEffect, type RefObject } from 'react'

/**
 * The answered buttons leave the page with the focus on them: it goes to the first of `targets` (ids,
 * separated by spaces) that is still there, not to the top of the document.
 */
export function useFocusOnLeave(place: RefObject<HTMLElement | null>, targets: string): void {
  useLayoutEffect(() => {
    const element = place.current!
    return () => {
      if (!element.contains(document.activeElement)) return
      // A target may leave in the same render: look once the page has settled.
      queueMicrotask(() => {
        for (const id of targets.split(' ')) {
          const target = document.getElementById(id)
          if (target) return target.focus()
        }
      })
    }
  }, [place, targets])
}
