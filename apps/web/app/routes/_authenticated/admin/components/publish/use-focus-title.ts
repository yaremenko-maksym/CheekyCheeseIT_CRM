import { useFocusHeir } from '@/hooks/use-focus-heir'

const titleNear = (node: HTMLElement) => node.closest(':has(h2)')!.querySelector('h2')!

/** The focus of a notice that goes away moves to the title of its section. */
export const useFocusTitle = () => useFocusHeir(titleNear)
