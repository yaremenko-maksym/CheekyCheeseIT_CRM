import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useMediaQuery } from '../use-media-query'

afterEach(() => vi.unstubAllGlobals())

it('follows the window, and lets go of it at the end', () => {
  let matches = false
  const listeners = new Set<() => void>()
  vi.stubGlobal('matchMedia', (asked: string) => ({
    get matches() {
      return asked === '(min-width: 768px)' && matches
    },
    addEventListener: (type: string, fn: () => void) => type === 'change' && listeners.add(fn),
    removeEventListener: (type: string, fn: () => void) =>
      type === 'change' && listeners.delete(fn),
  }))
  const { result, unmount } = renderHook(() => useMediaQuery('(min-width: 768px)'))
  expect(result.current).toBe(false)
  matches = true
  act(() => listeners.forEach((tell) => tell()))
  expect(result.current).toBe(true)
  unmount()
  expect(listeners.size).toBe(0)
})
