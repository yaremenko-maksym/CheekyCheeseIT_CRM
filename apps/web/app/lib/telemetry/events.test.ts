import { beforeEach, describe, expect, it, vi } from 'vitest'
import { trackMainThreadStall } from './events'
import { isTelemetryEnabled } from './config'
import { enqueueEvent } from './state'

vi.mock('./config', () => ({ isTelemetryEnabled: vi.fn(() => true) }))
vi.mock('./state', () => ({ enqueueEvent: vi.fn() }))

beforeEach(() => {
  vi.mocked(enqueueEvent).mockClear()
  vi.mocked(isTelemetryEnabled).mockReturnValue(true)
})

describe('trackMainThreadStall', () => {
  it('enqueues a main_thread_stall event carrying the gap as durationMs', () => {
    trackMainThreadStall(1234)
    expect(enqueueEvent).toHaveBeenCalledTimes(1)
    expect(enqueueEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'main_thread_stall', durationMs: 1234 }),
    )
  })

  it('enqueues nothing when telemetry is disabled', () => {
    vi.mocked(isTelemetryEnabled).mockReturnValue(false)
    trackMainThreadStall(1234)
    expect(enqueueEvent).not.toHaveBeenCalled()
  })
})
