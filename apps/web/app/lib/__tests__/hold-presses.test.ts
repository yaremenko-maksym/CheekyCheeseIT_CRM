import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { QUIET_MS } from '@/hooks/use-quiet-start'
import { holdPresses } from '../hold-presses'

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
