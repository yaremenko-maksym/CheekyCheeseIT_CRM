/**
 * Runs a route push / back inside a View Transition (primitives-v2 §7: 280 ms slide + fade) when
 * the browser has one and the user has not asked for reduced motion; otherwise navigates at once.
 */
export function navigateWithTransition(go: () => void): void {
  // `typeof` guard: the DOM lib types the method as always present; older Safari / Firefox lack it.
  const supported = typeof document.startViewTransition === 'function'
  if (!supported || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    go()
    return
  }
  document.startViewTransition(go)
}
