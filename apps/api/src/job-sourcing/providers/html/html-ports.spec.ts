import { afterEach, describe, expect, it, vi } from 'vitest'
import { hostGapMs, MIN_HOST_GAP_MS, realSleep } from './html-ports'

describe('hostGapMs', () => {
  it('is 3 s without a Crawl-delay, or when the delay is smaller', () => {
    expect(MIN_HOST_GAP_MS).toBe(3_000)
    expect(hostGapMs(null)).toBe(3_000)
    expect(hostGapMs(0)).toBe(3_000)
    expect(hostGapMs(2)).toBe(3_000)
    expect(hostGapMs(3)).toBe(3_000)
  })

  it('honours a Crawl-delay larger than 3 s', () => {
    expect(hostGapMs(10)).toBe(10_000)
    expect(hostGapMs(3.5)).toBe(3_500)
  })
})

describe('realSleep', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('rejects at once on an already-aborted signal, without a timer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const controller = new AbortController()
    controller.abort(new Error('gone'))
    await expect(realSleep(1_000, controller.signal)).rejects.toThrow('gone')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('removes its abort listener when the wait ends', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const controller = new AbortController()
    const add = vi.spyOn(controller.signal, 'addEventListener')
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    const slept = realSleep(10, controller.signal)
    await vi.advanceTimersByTimeAsync(10)
    await slept
    expect(add).toHaveBeenCalledTimes(1)
    expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0]?.[1])
  })

  it('resolves after the time without a signal, and is not rejected by a later abort', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const controller = new AbortController()
    let done = false
    const slept = realSleep(1_000, controller.signal).then(() => {
      done = true
    })
    await vi.advanceTimersByTimeAsync(999)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await slept
    expect(done).toBe(true)
    controller.abort()
    let unsignalled = false
    const plain = realSleep(5).then(() => {
      unsignalled = true
    })
    await vi.advanceTimersByTimeAsync(5)
    await plain
    expect(unsignalled).toBe(true)
  })
})
