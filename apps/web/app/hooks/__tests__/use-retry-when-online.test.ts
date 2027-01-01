import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useRetryWhenOnline } from '../use-retry-when-online'

const online = () => act(() => void window.dispatchEvent(new Event('online')))

it('counts each return of the network after a failure, and none without one', () => {
  const { result, rerender } = renderHook(({ failed }) => useRetryWhenOnline(failed), {
    initialProps: { failed: false },
  })
  online()
  expect(result.current).toBe(0)
  rerender({ failed: true })
  online()
  expect(result.current).toBe(1)
  online()
  expect(result.current).toBe(2)
  rerender({ failed: false })
  online()
  expect(result.current).toBe(2)
})
