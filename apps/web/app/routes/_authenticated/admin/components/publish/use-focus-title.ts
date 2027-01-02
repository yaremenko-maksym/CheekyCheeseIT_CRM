import { useFocusHeir } from '@/hooks/use-focus-heir'

/** None when the title goes away together with the page: the admin frame draws some of them. */
const titleNear = (node: HTMLElement) => node.closest(':has(h2)')?.querySelector('h2')

/** The focus of a notice that goes away moves to the title of its section. */
export const useFocusTitle = () => useFocusHeir(titleNear)
