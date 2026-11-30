import { StrictMode } from 'react'
import { describe, expect, it } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useReloadGuard } from '../use-reload-guard'
import { isReloadHeld } from '@/lib/reload-guard'
import { subscribeReloadReleased } from '@/lib/sw-reload'

describe('useReloadGuard', () => {
  it('holds while active and releases when active turns false', () => {
    const { rerender, unmount } = renderHook(
      ({ active }: { active: boolean }) => useReloadGuard(active, 'dirty-form'),
      { initialProps: { active: false } },
    )
    expect(isReloadHeld()).toBe(false)
    rerender({ active: true })
    expect(isReloadHeld()).toBe(true)
    rerender({ active: true })
    expect(isReloadHeld()).toBe(true)
    rerender({ active: false })
    expect(isReloadHeld()).toBe(false)
    unmount()
  })

  it('releases on unmount', () => {
    const { unmount } = renderHook(() => useReloadGuard(true, 'upload'))
    expect(isReloadHeld()).toBe(true)
    unmount()
    expect(isReloadHeld()).toBe(false)
  })

  it('with active staying true across a reason change, re-holds before queued microtask runs without zero-hold check', async () => {
    let checkRanWithZeroHold = false
    const unsubscribe = subscribeReloadReleased(() => {
      if (!isReloadHeld()) {
        checkRanWithZeroHold = true
      }
    })

    const { rerender, unmount } = renderHook(
      ({ reason }: { reason: 'dirty-form' | 'upload' }) => useReloadGuard(true, reason),
      { initialProps: { reason: 'dirty-form' } },
    )
    expect(isReloadHeld()).toBe(true)

    rerender({ reason: 'upload' })

    await new Promise<void>((resolve) => queueMicrotask(resolve))

    expect(isReloadHeld()).toBe(true)
    expect(checkRanWithZeroHold).toBe(false)

    unmount()
    unsubscribe()
  })

  it('under StrictMode remount, re-holds before queued microtask runs without zero-hold check', async () => {
    let checkRanWithZeroHold = false
    const unsubscribe = subscribeReloadReleased(() => {
      if (!isReloadHeld()) {
        checkRanWithZeroHold = true
      }
    })

    const { unmount } = renderHook(() => useReloadGuard(true, 'upload'), {
      wrapper: StrictMode,
    })

    await new Promise<void>((resolve) => queueMicrotask(resolve))

    expect(isReloadHeld()).toBe(true)
    expect(checkRanWithZeroHold).toBe(false)

    unmount()
    unsubscribe()
  })
})
