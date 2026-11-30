import { act, renderHook } from '@testing-library/react'
import { msg } from '@lingui/core/macro'
import { describe, expect, it, vi } from 'vitest'
import { reportClientError } from '@/lib/telemetry/errors'

vi.mock('@/lib/telemetry/errors', () => ({
  reportClientError: vi.fn(),
  sanitizeErrorForReport: vi.fn((err: unknown) => ({
    message: err instanceof Error ? err.message : String(err),
    stack: err instanceof Error ? err.stack : undefined,
  })),
}))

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

  it('with globalThis.reportError undefined, a rejected undo() without onError does not throw and reaches the telemetry funnel', async () => {
    vi.clearAllMocks()
    const original = (globalThis as unknown as { reportError?: unknown }).reportError
    // @ts-expect-error test Safari <15.4 where reportError is undefined
    delete globalThis.reportError
    try {
      const store = await import('@/lib/undo-toast')
      const { result } = renderHook(() => store.useVisibleFeedback())
      const error = new Error('network down')
      act(() => {
        store.undoToast({
          message: msg`Архівовано: Тест`,
          undo: () => Promise.reject(error),
        })
      })
      const undoItem = result.current.find((item) => item.kind === 'undo')
      expect(undoItem).toBeDefined()
      expect(undoItem?.action).toBeDefined()

      // Running the action should not throw ReferenceError even with reportError absent
      await expect(
        (async () => {
          undoItem?.action?.run()
          await new Promise<void>((resolve) => setTimeout(resolve, 10))
        })(),
      ).resolves.not.toThrow()

      expect(reportClientError).toHaveBeenCalledWith('network down', { stack: error.stack })
      act(() => {
        store.clearSnackbars()
      })
    } finally {
      if (original !== undefined) {
        ;(globalThis as unknown as { reportError: unknown }).reportError = original
      }
    }
  })
})


