import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useOnline } from '../use-online'

afterEach(() => vi.restoreAllMocks())

it('follows the browser and lets go of it on unmount', () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  const { result, unmount } = renderHook(() => useOnline())
  expect(result.current).toBe(true)
  online.mockReturnValue(false)
  act(() => void window.dispatchEvent(new Event('offline')))
  expect(result.current).toBe(false)
  online.mockReturnValue(true)
  act(() => void window.dispatchEvent(new Event('online')))
  expect(result.current).toBe(true)

  const removed = vi.spyOn(window, 'removeEventListener')
  unmount()
  expect(removed.mock.calls.map(([type]) => type).sort()).toEqual(['offline', 'online'])
})
