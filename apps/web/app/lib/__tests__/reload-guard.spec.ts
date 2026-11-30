import { describe, expect, it, vi } from 'vitest'
import { holdReload, isReloadHeld, onReloadReleased } from '@/lib/reload-guard'
import * as telemetry from '@/lib/telemetry/errors'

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

  it('with reportError undefined, a throwing first listener does not stop the second, and nothing escapes release()', () => {
    const reportSpy = vi.spyOn(telemetry, 'reportCaughtError')
    const original = (globalThis as unknown as { reportError?: unknown }).reportError
    // @ts-expect-error test Safari <15.4 where reportError is undefined
    delete globalThis.reportError
    const boom = new Error('subscriber boom')
    const bad = vi.fn(() => {
      throw boom
    })
    const good = vi.fn()

    const offBad = onReloadReleased(bad)
    const offGood = onReloadReleased(good)

    try {
      const release = holdReload('upload')
      expect(() => release()).not.toThrow()

      expect(bad).toHaveBeenCalledTimes(1)
      expect(good).toHaveBeenCalledTimes(1)
      expect(reportSpy).toHaveBeenCalledTimes(1)
      expect(reportSpy).toHaveBeenCalledWith(boom)
    } finally {
      offBad()
      offGood()
      reportSpy.mockRestore()
      if (original !== undefined) {
        ;(globalThis as unknown as { reportError: unknown }).reportError = original
      }
    }
  })

  it('a first subscriber throwing Object.create(null) -> the second still runs, and nothing escapes release()', () => {
    const reportSpy = vi.spyOn(telemetry, 'reportCaughtError')
    const bad = vi.fn(() => {
      throw Object.create(null)
    })
    const good = vi.fn()

    const offBad = onReloadReleased(bad)
    const offGood = onReloadReleased(good)

    try {
      const release = holdReload('upload')
      expect(() => release()).not.toThrow()

      expect(bad).toHaveBeenCalledTimes(1)
      expect(good).toHaveBeenCalledTimes(1)
      expect(reportSpy).toHaveBeenCalledTimes(1)
    } finally {
      offBad()
      offGood()
      reportSpy.mockRestore()
    }
  })

  it('a listener that unsubscribes and re-subscribes during dispatch is called once per drop', () => {
    let callCount = 0
    let unsubscribe: () => void = () => {}
    const listener = vi.fn(() => {
      callCount += 1
      if (callCount > 5) throw new Error('infinite loop detected')
      unsubscribe()
      unsubscribe = onReloadReleased(listener)
    })
    unsubscribe = onReloadReleased(listener)

    const release = holdReload('upload')
    release()

    expect(callCount).toBe(1)
    expect(listener).toHaveBeenCalledTimes(1)

    unsubscribe()
  })

  it('skips a listener that was unsubscribed during dispatch by an earlier listener', () => {
    let secondCalled = false
    let offSecond: () => void = () => {}
    const first = vi.fn(() => {
      offSecond()
    })
    const second = vi.fn(() => {
      secondCalled = true
    })
    const offFirst = onReloadReleased(first)
    offSecond = onReloadReleased(second)

    const release = holdReload('upload')
    release()

    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
    expect(secondCalled).toBe(false)

    offFirst()
  })

  it('an earlier listener removing and re-adding a later listener gives 0 calls for that drop', () => {
    let offSecond: () => void = () => {}
    const second = vi.fn()
    const first = vi.fn(() => {
      offSecond()
      offSecond = onReloadReleased(second)
    })
    const offFirst = onReloadReleased(first)
    offSecond = onReloadReleased(second)

    const release = holdReload('upload')
    release()

    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(0)

    offFirst()
    offSecond()
  })
})

