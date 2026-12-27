import { QUIET_MS } from '@/hooks/use-quiet-start'

/** The page hears the key before what has the focus does. */
const CAPTURE = true
let timer: ReturnType<typeof setTimeout> | undefined
let heldAt = -Infinity

/** Whether a press that began at this moment (`event.timeStamp`) is too early to close a window. */
export const isPressHeld = (at: number): boolean => at - heldAt < QUIET_MS

/** The key that pressed the last button and is still down must not press what gets the focus next. */
function dropHeldKey(event: KeyboardEvent): void {
  if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault()
    event.stopPropagation()
  } else document.removeEventListener('keydown', dropHeldKey, CAPTURE)
}

/**
 * The second press of a double press must not land on the page where the first one has just opened or
 * closed a window, nor on a message that stands there already, such as the «Скасувати» of an older
 * save: for the quiet time they take none (CSS, `data-presses-held`). An open window keeps taking its
 * own. A key that is held presses nothing until it is let go.
 */
export function holdPresses(): void {
  heldAt = performance.now()
  document.addEventListener('keydown', dropHeldKey, CAPTURE)
  clearTimeout(timer)
  document.documentElement.toggleAttribute('data-presses-held', true)
  timer = setTimeout(() => delete document.documentElement.dataset['pressesHeld'], QUIET_MS)
}
