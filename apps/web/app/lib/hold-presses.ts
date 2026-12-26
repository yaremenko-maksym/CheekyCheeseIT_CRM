import { QUIET_MS } from '@/hooks/use-quiet-start'

let timer: ReturnType<typeof setTimeout> | undefined

/**
 * The second press of a double press must not land on the page where the first one has just opened or
 * closed a window: for the quiet time the page takes none (CSS, `data-presses-held`). An open window
 * and the messages keep taking theirs.
 */
export function holdPresses(): void {
  clearTimeout(timer)
  document.documentElement.dataset['pressesHeld'] = ''
  timer = setTimeout(() => delete document.documentElement.dataset['pressesHeld'], QUIET_MS)
}
