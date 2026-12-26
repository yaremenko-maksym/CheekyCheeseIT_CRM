import { useRef, type MouseEvent } from 'react'

/**
 * Handlers for a button that can appear under a finger and takes no press at first (`quiet-start` in
 * `globals.css`). The style looks only at the moment of the release: a finger that came down early and
 * is lifted later would press it. Such a finger never came down on the button itself, so its click is
 * dropped. A key or a screen reader sends a click without a pointer (`detail` 0), which counts.
 */
export function useOwnPress(run: (event: MouseEvent<HTMLButtonElement>) => void) {
  const cameDown = useRef(false)
  return {
    onPointerDown: () => {
      cameDown.current = true
    },
    onClick: (event: MouseEvent<HTMLButtonElement>) => {
      if (event.detail === 0 || cameDown.current) run(event)
    },
  }
}
