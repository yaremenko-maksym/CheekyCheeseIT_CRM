import { useLayoutEffect, useRef } from 'react'

/**
 * A notice that goes away hands the focus it had to another element, not to the page.
 * `find` is asked while the notice is still there.
 */
export function useFocusHeir(find: (box: HTMLElement) => HTMLElement | null | undefined) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = box.current!
    return () => {
      const focused = document.activeElement!
      // Its question is drawn outside of it.
      if (!node.contains(focused) && !focused.closest('[role=alertdialog]')) return
      const heir = find(node)
      // After the question has let the focus go; whoever has taken it by then keeps it.
      setTimeout(() => {
        if (!heir || document.activeElement !== document.body) return
        // A title takes no focus without it; a field keeps its place in the tab order.
        if (heir.tabIndex < 0) heir.tabIndex = -1
        heir.focus({ preventScroll: true })
      })
    }
  }, [find])
  return box
}
