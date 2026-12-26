import { createEvent, fireEvent } from '@testing-library/react'

/**
 * A press of a finger as the browser stamps it, `ms` on the clock of `performance.now()`. Says
 * whether the default action of its click still runs.
 */
export function pressAt(target: Element, ms: number): boolean {
  let runs = true
  for (const type of ['pointerDown', 'click'] as const) {
    const event = createEvent[type](target)
    Object.defineProperty(event, 'timeStamp', { value: ms })
    runs = fireEvent(target, event)
  }
  return runs
}
