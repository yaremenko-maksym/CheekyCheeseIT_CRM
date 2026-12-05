import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRoutePending } from './use-route-pending'

describe('route pending feedback', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }))
  afterEach(() => vi.useRealTimers())

  it('skips the skeleton when the query resolves before the delay', () => {
    const { result, rerender } = renderHook(useRoutePending, { initialProps: true })
    expect(result.current).toEqual({ pending: true, showSkeleton: false })
    act(() => vi.advanceTimersByTime(100))
    rerender(false)
    act(() => vi.advanceTimersByTime(500))
    expect(result.current).toEqual({ pending: false, showSkeleton: false })
  })

  it('keeps an already visible skeleton for the minimum time', () => {
    const { result, rerender } = renderHook(useRoutePending, { initialProps: true })
    act(() => vi.advanceTimersByTime(180))
    expect(result.current).toEqual({ pending: true, showSkeleton: true })
    act(() => vi.advanceTimersByTime(50))
    rerender(false)
    act(() => vi.advanceTimersByTime(199))
    expect(result.current).toEqual({ pending: true, showSkeleton: true })
    act(() => vi.advanceTimersByTime(1))
    expect(result.current).toEqual({ pending: false, showSkeleton: false })
  })
  it('keeps the skeleton for as long as the query is still loading', () => {
    const { result } = renderHook(useRoutePending, { initialProps: true })
    act(() => vi.advanceTimersByTime(180))
    act(() => vi.advanceTimersByTime(2000))
    expect(result.current).toEqual({ pending: true, showSkeleton: true })
  })

  it('a load that restarts during the minimum time keeps the skeleton up', () => {
    const { result, rerender } = renderHook(useRoutePending, { initialProps: true })
    act(() => vi.advanceTimersByTime(180))
    rerender(false)
    act(() => vi.advanceTimersByTime(100))
    rerender(true)
    act(() => vi.advanceTimersByTime(200))
    expect(result.current).toEqual({ pending: true, showSkeleton: true })
  })
})
