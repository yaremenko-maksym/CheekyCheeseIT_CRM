import { useLayoutEffect, useRef } from 'react'

const titleNear = (node: HTMLElement): HTMLElement | null => {
  for (let at = node.parentElement; at; at = at.parentElement) {
    const title = at.querySelector('h2')
    if (title) return title
  }
  return null
}

/** A notice that goes away hands the focus it had to the title of its section, not to the page. */
export function useFocusTitle() {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = box.current!
    return () => {
      const focused = document.activeElement
      // Its question is drawn outside of it.
      if (!node.contains(focused) && !focused?.closest('[role=alertdialog]')) return
      const title = titleNear(node)
      // After the question has let the focus go; whoever has taken it by then keeps it.
      setTimeout(() => {
        if (!title || document.activeElement !== document.body) return
        title.tabIndex = -1
        title.focus({ preventScroll: true })
      })
    }
  }, [])
  return box
}
