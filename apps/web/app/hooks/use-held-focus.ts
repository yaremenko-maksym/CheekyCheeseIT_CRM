import { useLayoutEffect, useRef, type FocusEvent, type RefObject } from 'react'

/**
 * For a surface whose buttons and rows come and go with its data: when the focused one goes away,
 * the surface takes the focus, not the page body. The surface needs `tabIndex={-1}`, the returned
 * handlers, and to render with the data that takes the element away.
 */
export function useHeldFocus(surface: RefObject<HTMLElement | null>) {
  const held = useRef<Element | null>(null)
  // After every render: the element may have gone with any of them.
  useLayoutEffect(() => {
    if (!held.current || held.current.isConnected) return
    held.current = null
    surface.current?.focus({ preventScroll: true })
  })
  return {
    onFocus: (e: FocusEvent) => {
      // A menu of the surface is its child for React only, and gives the focus back by itself.
      if (surface.current?.contains(e.target)) held.current = e.target
    },
    onBlur: () => {
      held.current = null
    },
  }
}
