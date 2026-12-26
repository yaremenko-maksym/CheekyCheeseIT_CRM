import { QUIET_MS } from '@/hooks/use-quiet-start'

let timer: ReturnType<typeof setTimeout> | undefined

/**
 * The second press of a double press must not land on the page where the first one has just opened or
 * closed a window, nor on a message that stands there already, such as the «Скасувати» of an older
 * save: for the quiet time they take none (CSS, `data-presses-held`). An open window keeps taking its
 * own.
 */
export function holdPresses(): void {
  clearTimeout(timer)
  document.documentElement.dataset['pressesHeld'] = ''
  timer = setTimeout(() => delete document.documentElement.dataset['pressesHeld'], QUIET_MS)
}
