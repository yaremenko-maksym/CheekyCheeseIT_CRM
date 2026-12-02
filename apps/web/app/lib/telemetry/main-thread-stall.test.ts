import { describe, expect, it } from 'vitest'
import { createStallDetector, MAX_STALL_MS, STALL_THRESHOLD_MS } from './main-thread-stall'

describe('createStallDetector', () => {
  it('reports nothing on the first tick (no baseline yet)', () => {
    expect(createStallDetector().tick(5_000)).toBeNull()
  })

  it('reports nothing for a gap just below the threshold', () => {
    const d = createStallDetector()
    d.tick(0)
    expect(d.tick(STALL_THRESHOLD_MS - 1)).toBeNull()
  })

  it('reports the gap when it reaches the threshold exactly', () => {
    const d = createStallDetector()
    d.tick(0)
    expect(d.tick(STALL_THRESHOLD_MS)).toBe(1000)
  })

  it('compares the raw gap with the threshold, not the rounded one', () => {
    const below = createStallDetector()
    below.tick(0)
    expect(below.tick(999.6)).toBeNull()
    const at = createStallDetector()
    at.tick(0)
    expect(at.tick(1000)).toBe(1000)
  })

  it('rounds the gap to an integer (the API schema is int-only)', () => {
    const d = createStallDetector()
    d.tick(10.2)
    expect(d.tick(1510.6)).toBe(1500)
  })

  it('measures each gap from the previous tick, not from the first', () => {
    const d = createStallDetector()
    d.tick(0)
    d.tick(250)
    expect(d.tick(500)).toBeNull()
    expect(d.tick(2_000)).toBe(1500)
  })

  it('reset() drops the baseline so the next tick never reports', () => {
    const d = createStallDetector()
    d.tick(0)
    d.reset()
    expect(d.tick(60_000)).toBeNull()
    expect(d.tick(61_000)).toBe(1000)
  })

  it('still reports a gap of exactly MAX_STALL_MS', () => {
    const d = createStallDetector()
    d.tick(0)
    expect(d.tick(MAX_STALL_MS)).toBe(60_000)
  })

  it('drops a gap above MAX_STALL_MS (sleep / debugger / suspend) and moves the baseline on', () => {
    const d = createStallDetector()
    d.tick(0)
    expect(d.tick(MAX_STALL_MS + 1)).toBeNull()
    expect(d.tick(MAX_STALL_MS + 251)).toBeNull()
    expect(d.tick(MAX_STALL_MS + 1_501)).toBe(1250)
  })
})
