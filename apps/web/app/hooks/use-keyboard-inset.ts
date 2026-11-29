import { useSyncExternalStore } from 'react'

/**
 * Px of the layout viewport's bottom edge that the on-screen keyboard covers: `innerHeight` minus
 * the visual viewport's bottom (`offsetTop + height`). A bar offset by it sits directly on the
 * keyboard, also while iOS pans the page (`offsetTop` > 0). 0 on desktop and without the API.
 */
function getKeyboardInset(): number {
  const vv = typeof window === 'undefined' ? undefined : window.visualViewport
  if (!vv) return 0
  return Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop))
}

function subscribe(onChange: () => void): () => void {
  const vv = window.visualViewport
  if (!vv) return () => {}
  vv.addEventListener('resize', onChange)
  vv.addEventListener('scroll', onChange)
  return () => {
    vv.removeEventListener('resize', onChange)
    vv.removeEventListener('scroll', onChange)
  }
}

export function useKeyboardInset(): number {
  return useSyncExternalStore(subscribe, getKeyboardInset, () => 0)
}
