import { useLayoutEffect, useState, useSyncExternalStore, type RefObject } from 'react'

const COARSE_POINTER = '(pointer: coarse)'

function subscribeCoarse(onChange: () => void): () => void {
  const query = window.matchMedia(COARSE_POINTER)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}
const isCoarse = (): boolean => window.matchMedia(COARSE_POINTER).matches

/** True while the primary pointer is coarse (touch at any width); follows a change live. */
export function useCoarsePointer(): boolean {
  return useSyncExternalStore(subscribeCoarse, isCoarse)
}

/**
 * The element's own width in px, kept current by a `ResizeObserver`; `null` until it is laid out
 * (an element with no width yet, and every test environment without layout). Measured in a layout
 * effect, so the first paint already has it.
 */
export function useElementWidth(ref: RefObject<HTMLElement | null>): number | null {
  const [width, setWidth] = useState<number | null>(null)
  useLayoutEffect(
    () => {
      const el = ref.current
      if (!el) return
      const measure = () => setWidth(el.clientWidth || null)
      measure()
      const observer = new ResizeObserver(measure)
      observer.observe(el)
      return () => observer.disconnect()
    },
    // Stryker disable next-line ArrayDeclaration: a ref object keeps its identity, so the `[ref]` dependency never changes
    [ref],
  )
  return width
}
