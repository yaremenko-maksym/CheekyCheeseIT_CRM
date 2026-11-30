import { renderHook } from '@testing-library/react'
import { msg } from '@lingui/core/macro'
import { describe, expect, it, vi } from 'vitest'

describe('undo-toast store', () => {
  it('starts with nothing visible in a fresh module', async () => {
    vi.resetModules()
    const fresh = await import('@/lib/undo-toast')
    const { result } = renderHook(() => fresh.useVisibleFeedback())
    expect(result.current).toEqual([])
  })

  it('an unsubscribed listener hears nothing more', async () => {
    const store = await import('@/lib/undo-toast')
    const listener = vi.fn()
    const unsubscribe = store.subscribeFeedback(listener)
    unsubscribe()
    store.snackbar({ message: msg`Збережено` })
    expect(listener).not.toHaveBeenCalled()
    store.clearSnackbars()
  })
})
