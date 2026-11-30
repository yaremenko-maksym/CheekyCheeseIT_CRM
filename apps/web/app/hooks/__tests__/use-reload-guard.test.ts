import { describe, expect, it } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useReloadGuard } from '../use-reload-guard'
import { isReloadHeld } from '@/lib/reload-guard'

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
})
