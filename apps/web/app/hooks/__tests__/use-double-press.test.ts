import { createEvent, fireEvent, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useDoublePress } from '../use-double-press'

vi.mock('@/lib/double-press', () => ({ DOUBLE_PRESS_MS: 500 }))
afterEach(() => vi.restoreAllMocks())

it('a press is too soon for half a second after the controls changed, also over a render', () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(10_000)
  const { result, rerender } = renderHook(() => useDoublePress())
  expect(result.current.tooSoon()).toBe(false)
  result.current.changed()
  rerender()
  expect(result.current.tooSoon()).toBe(true)
  now.mockReturnValue(10_499)
  expect(result.current.tooSoon()).toBe(true)
  now.mockReturnValue(10_500)
  expect(result.current.tooSoon()).toBe(false)
})

it('a press counts from the moment it was made, however late the page hears it', () => {
  let now = 10_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const { result } = renderHook(() => useDoublePress())
  const seen: boolean[] = []
  const button = document.createElement('button')
  button.addEventListener('click', (e) => {
    // happy-dom does not set `window.event`, which every browser has.
    vi.stubGlobal('event', e)
    seen.push(result.current.tooSoon())
    vi.unstubAllGlobals()
  })
  document.body.append(button)
  result.current.changed()
  now = 10_900
  for (const madeAt of [10_499, 10_500]) {
    const click = createEvent.click(button)
    Object.defineProperty(click, 'timeStamp', { value: madeAt })
    fireEvent(button, click)
  }
  button.remove()
  expect(seen).toEqual([true, false])
})
