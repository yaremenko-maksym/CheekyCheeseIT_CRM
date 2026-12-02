import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { MAX_STALL_REPORTS, useMainThreadStall } from './use-main-thread-stall'
import { isTelemetryEnabled } from './config'
import { trackMainThreadStall } from './events'
import { HEARTBEAT_INTERVAL_MS } from './main-thread-stall'

vi.mock('./config', () => ({ isTelemetryEnabled: vi.fn(() => true) }))
vi.mock('./events', () => ({ trackMainThreadStall: vi.fn() }))

let clock = 0
let visibility: DocumentVisibilityState = 'visible'

/** One heartbeat that arrives `elapsedMs` after the previous one (a late timer = a blocked thread). */
function beat(elapsedMs: number): void {
  clock += elapsedMs
  vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS)
}

beforeEach(() => {
  clock = 0
  visibility = 'visible'
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.mocked(trackMainThreadStall).mockClear()
  vi.mocked(isTelemetryEnabled).mockReturnValue(true)
})

describe('useMainThreadStall', () => {
  it('fires main_thread_stall with the gap when a heartbeat is >= 1000 ms late', () => {
    renderHook(() => useMainThreadStall())
    beat(250)
    beat(1200)
    expect(trackMainThreadStall).toHaveBeenCalledTimes(1)
    expect(trackMainThreadStall).toHaveBeenCalledWith(1200)
  })

  it('does not fire below the threshold', () => {
    renderHook(() => useMainThreadStall())
    beat(250)
    beat(999)
    beat(250)
    expect(trackMainThreadStall).not.toHaveBeenCalled()
  })

  it('does not count time spent hidden as a stall', () => {
    renderHook(() => useMainThreadStall())
    beat(250)
    visibility = 'hidden'
    beat(250)
    clock += 30_000 // tab in background / frozen (under MAX_STALL_MS, so only the reset keeps it quiet)
    visibility = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    beat(250)
    beat(250)
    expect(trackMainThreadStall).not.toHaveBeenCalled()
  })

  it('does not count a bfcache restore (pageshow) as a stall', () => {
    renderHook(() => useMainThreadStall())
    beat(250)
    clock += 30_000
    window.dispatchEvent(new Event('pageshow'))
    beat(250)
    expect(trackMainThreadStall).not.toHaveBeenCalled()
  })

  it.each(['freeze', 'resume'])('resets the baseline on a Page Lifecycle %s event', (type) => {
    renderHook(() => useMainThreadStall())
    beat(250)
    clock += 5_000 // frozen by the browser, timers did not run
    document.dispatchEvent(new Event(type))
    beat(250)
    beat(250)
    expect(trackMainThreadStall).not.toHaveBeenCalled()
  })

  it('removes the freeze / resume listeners on unmount', () => {
    const remove = vi.spyOn(document, 'removeEventListener')
    const removeWindow = vi.spyOn(window, 'removeEventListener')
    const { unmount } = renderHook(() => useMainThreadStall())
    unmount()
    const types = remove.mock.calls.map(([type]) => type)
    expect(types).toEqual(expect.arrayContaining(['visibilitychange', 'freeze', 'resume']))
    const windowTypes = removeWindow.mock.calls.map(([type]) => type)
    expect(windowTypes).toContain('pageshow')
  })

  it('does not report a gap above 60 s while visible (sleep / debugger pause)', () => {
    renderHook(() => useMainThreadStall())
    beat(250)
    beat(60_001)
    beat(250)
    expect(trackMainThreadStall).not.toHaveBeenCalled()
  })

  it(`stops reporting after ${MAX_STALL_REPORTS} stalls`, () => {
    renderHook(() => useMainThreadStall())
    beat(250)
    for (let i = 0; i < MAX_STALL_REPORTS + 5; i += 1) beat(1_500)
    expect(trackMainThreadStall).toHaveBeenCalledTimes(MAX_STALL_REPORTS)
  })

  it('still stops after the cap when the tracker throws', () => {
    vi.mocked(trackMainThreadStall).mockImplementation(() => {
      throw new Error('tracker down')
    })
    renderHook(() => useMainThreadStall())
    beat(250)
    for (let i = 0; i < MAX_STALL_REPORTS + 5; i += 1) beat(1_500)
    expect(trackMainThreadStall).toHaveBeenCalledTimes(MAX_STALL_REPORTS)
    vi.mocked(trackMainThreadStall).mockReset()
  })

  it('does nothing when telemetry is disabled', () => {
    vi.mocked(isTelemetryEnabled).mockReturnValue(false)
    renderHook(() => useMainThreadStall())
    beat(250)
    beat(5_000)
    expect(trackMainThreadStall).not.toHaveBeenCalled()
  })

  it('stops the heartbeat on unmount', () => {
    const { unmount } = renderHook(() => useMainThreadStall())
    beat(250)
    unmount()
    beat(5_000)
    expect(trackMainThreadStall).not.toHaveBeenCalled()
  })
})
