import type { MouseEvent } from 'react'
import { pressStart } from '@/lib/press-start'

/**
 * For a button that appears under a finger and takes no press at first (`quiet-start` in
 * `globals.css`). The style looks only at the moment of the release: a finger that came down in that
 * time and is lifted later would still press it. Such a press was seen to begin beside the button, so
 * its click does not count. A click whose start nobody saw does, as a screen reader may send it, and
 * so does a key (`detail` 0).
 */
export function isOwnPress(click: MouseEvent): boolean {
  const start = pressStart(click)
  return click.detail === 0 || start === null || click.currentTarget.contains(start.target as Node)
}
