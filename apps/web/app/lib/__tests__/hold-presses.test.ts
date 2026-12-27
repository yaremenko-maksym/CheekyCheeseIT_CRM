import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { QUIET_MS } from '@/hooks/use-quiet-start'
import { holdPresses, isPressHeld } from '../hold-presses'

const isHeld = () => document.documentElement.hasAttribute('data-presses-held')
beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

it('the page takes no press for the quiet time, and not a moment longer', () => {
  holdPresses()
  vi.advanceTimersByTime(QUIET_MS - 1)
  expect(isHeld()).toBe(true)
  vi.advanceTimersByTime(1)
  expect(isHeld()).toBe(false)
})

it('a second hold counts from its own start', () => {
  holdPresses()
  vi.advanceTimersByTime(QUIET_MS - 100)
  holdPresses()
  vi.advanceTimersByTime(QUIET_MS - 1)
  expect(isHeld()).toBe(true)
  vi.advanceTimersByTime(1)
  expect(isHeld()).toBe(false)
})

it('a press is early when it began in the quiet time', () => {
  holdPresses()
  const now = performance.now()
  expect(isPressHeld(now + QUIET_MS - 1)).toBe(true)
  expect(isPressHeld(now + QUIET_MS)).toBe(false)
})

it.each(['Enter', ' '])('a held key (%j) presses nothing until it is let go', (key) => {
  const button = document.body.appendChild(document.createElement('button'))
  const heard = vi.fn()
  button.addEventListener('keydown', heard)
  /** Whether the browser may still press the button with it. */
  const down = (repeat: boolean, pressed = key) =>
    button.dispatchEvent(
      new KeyboardEvent('keydown', { key: pressed, repeat, bubbles: true, cancelable: true }),
    )
  holdPresses()
  // Longer than the quiet time: the hand is still on the key.
  for (let i = 0; i < 3; i++) {
    expect(down(true)).toBe(false)
    vi.advanceTimersByTime(QUIET_MS)
  }
  expect(heard).not.toHaveBeenCalled()
  // Pressed anew, it works again, held or not.
  expect(down(false)).toBe(true)
  expect(down(true)).toBe(true)
  expect(heard).toHaveBeenCalledTimes(2)

  // The page itself no longer waits for a key: nothing of the hold is left on it.
  expect(document.documentElement).not.toHaveAttribute('data-presses-held')

  // Another key that repeats is no press.
  holdPresses()
  expect(down(true, 'ArrowDown')).toBe(true)
  button.remove()
})
