import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useFormSession } from '../useFormSession'

it('the end of a session drops what the form holds now, not what it held when it opened', () => {
  const first = vi.fn()
  const now = vi.fn()
  const { rerender, unmount } = renderHook((onEnd: () => void) => useFormSession('tx-1', onEnd), {
    initialProps: first,
  })
  rerender(now)
  unmount()
  expect(now).toHaveBeenCalledTimes(1)
  expect(first).not.toHaveBeenCalled()
})
