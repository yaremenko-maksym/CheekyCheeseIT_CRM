import { useEffect, type RefObject } from 'react'

/**
 * Moves a side sheet's first focus from its close button to `targetRef`. Radix focuses the first
 * tabbable element, the ✕, and ResponsiveSheet has no prop for another one. Render it inside the
 * sheet, so it runs again when a breakpoint swaps the presentation. It waits a frame: Radix must
 * focus first, or it does not record where the focus returns on close.
 */
export function SheetInitialFocus({
  targetRef,
}: {
  targetRef: RefObject<HTMLElement | null>
}): null {
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (document.activeElement?.matches('[data-testid="dialog-close"]')) {
        targetRef.current?.focus()
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [targetRef])
  return null
}
