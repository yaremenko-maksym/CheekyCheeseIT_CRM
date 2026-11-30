import { describe, expect, it, vi } from 'vitest'
import { holdReload, isReloadHeld, onReloadReleased } from '@/lib/reload-guard'

describe('reload-guard', () => {
  it('release is idempotent', () => {
    const other = holdReload('dirty-form')
    const r = holdReload('upload')
    r()
    r()
    expect(isReloadHeld()).toBe(true)
    other()
    expect(isReloadHeld()).toBe(false)
  })

  it('onReloadReleased fires once when the last hold drops', () => {
    const cb = vi.fn()
    const unsubscribe = onReloadReleased(cb)
    const a = holdReload('upload')
    const b = holdReload('mutation')
    a()
    expect(cb).not.toHaveBeenCalled()
    b()
    expect(cb).toHaveBeenCalledTimes(1)
    // A repeated release of an already-dropped hold is not a new "last drop".
    b()
    a()
    expect(cb).toHaveBeenCalledTimes(1)

    unsubscribe()
    holdReload('dirty-form')()
    expect(cb).toHaveBeenCalledTimes(1)
  })

  it('notifies every subscriber, and a released subscriber is not called', () => {
    const first = vi.fn()
    const second = vi.fn()
    const offFirst = onReloadReleased(first)
    const offSecond = onReloadReleased(second)
    offFirst()
    holdReload('upload')()
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
    offSecond()
  })
})
