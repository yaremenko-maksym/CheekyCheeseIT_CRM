import { useSyncExternalStore } from 'react'

/** Shell v2 §3: from 900 px a tablet shows list + detail side by side. */
export const PANE_QUERY = '(min-width: 900px)'

/** Key hints, 36 px rows and Enter-to-submit belong to a mouse or trackpad, not to a width. */
// Stryker disable next-line StringLiteral: tests replace `useMediaQuery`; happy-dom has no pointer to ask about.
export const FINE_POINTER_QUERY = '(pointer: fine)'

/** One media query as a live boolean (`false` without a window). */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mql = window.matchMedia(query)
      mql.addEventListener('change', onChange)
      return () => mql.removeEventListener('change', onChange)
    },
    () => window.matchMedia(query).matches,
    () => false,
  )
}
