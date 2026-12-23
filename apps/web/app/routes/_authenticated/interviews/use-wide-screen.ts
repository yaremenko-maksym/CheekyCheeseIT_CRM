import { useSyncExternalStore } from 'react'

// Spec: at 1440 px and up the interview detail is a non-modal panel beside the board.
const WIDE_QUERY = '(min-width: 90rem)'

function getWide(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(WIDE_QUERY).matches
    : false
}

function subscribe(onChange: () => void): () => void {
  if (typeof window.matchMedia !== 'function') return () => {}
  const mql = window.matchMedia(WIDE_QUERY)
  mql.addEventListener('change', onChange)
  return () => mql.removeEventListener('change', onChange)
}

/** true at 1440 px and up. */
export function useWideScreen(): boolean {
  return useSyncExternalStore(subscribe, getWide, getWide)
}
