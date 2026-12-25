import { renderHook } from '@testing-library/react'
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
