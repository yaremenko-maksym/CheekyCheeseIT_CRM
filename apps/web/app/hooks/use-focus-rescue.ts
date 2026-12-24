import { useEffect, useRef, type RefObject } from 'react'

/**
 * A control that unmounts on its own press («Показати всі», a retry that worked) drops the focus to
 * `body`, and the next Tab starts from the top of the document. The focus goes to `page` instead,
 * which needs `tabIndex={-1}`. Focus that the person moved meanwhile is theirs.
 */
export function useFocusRescue(page: RefObject<HTMLElement | null>): void {
  const last = useRef<Element | null>(null)

  useEffect(() => {
    // On the document: an early return of the screen may mount the page later than this hook.
    const note = (event: FocusEvent) => {
      const target = event.target as Element
      last.current = page.current?.contains(target) ? target : null
    }
    document.addEventListener('focusin', note)
    return () => document.removeEventListener('focusin', note)
  }, [page])

  // No event tells of the removal, so every commit of the screen looks.
  useEffect(() => {
    if (!last.current || last.current.isConnected) return
    last.current = null
    if (document.activeElement === document.body) page.current?.focus({ preventScroll: true })
  })
}
