import { useFocusHeir } from '@/hooks/use-focus-heir'

function titleNear(node: HTMLElement): HTMLElement | null {
  for (let at = node.parentElement; at; at = at.parentElement) {
    const title = at.querySelector('h2')
    if (title) return title
  }
  return null
}

/** The focus of a notice that goes away moves to the title of its section. */
export const useFocusTitle = () => useFocusHeir(titleNear)
