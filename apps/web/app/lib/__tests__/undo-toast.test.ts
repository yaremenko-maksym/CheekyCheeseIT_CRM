import { renderHook } from '@testing-library/react'
import { msg } from '@lingui/core/macro'
import { describe, expect, it, vi } from 'vitest'

describe('undo-toast store', () => {
  it('pins the owner-approved durations: 4 s, 6 s with an action, 6 s undo window', async () => {
    const { FEEDBACK_TIMING } = await import('@/lib/undo-toast')
    expect(FEEDBACK_TIMING).toEqual({
      snackbarMs: 4000,
      snackbarWithActionMs: 6000,
      undoWindowMs: 6000,
    })
  })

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
