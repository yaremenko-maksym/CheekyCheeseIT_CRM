import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isReloadHeld } from '@/lib/reload-guard'
import {
  UPLOAD_HOLD_CAP_MS,
  dismissUpload,
  enqueueUpload,
  subscribeUploads,
  useUploads,
} from '@/lib/upload-queue'

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

afterEach(() => {
  // A failed job stays until dismissed; clear leftovers so tests stay independent.
  const { result, unmount } = renderHook(() => useUploads())
  for (const job of result.current) dismissUpload(job.id)
  unmount()
})

describe('upload-queue', () => {
  it('upload holds reload while active', async () => {
    const d = deferred<string>()
    const { result } = enqueueUpload('a.jpg', () => d.promise)
    expect(isReloadHeld()).toBe(true)
    d.resolve('ok')
    await result
    expect(isReloadHeld()).toBe(false)
  })

  it('progress updates only on whole-percent change', async () => {
    const d = deferred<void>()
    let report!: (pct: number) => void
    const { result } = enqueueUpload('b.jpg', (onProgress) => {
      report = onProgress
      return d.promise
    })
    let updates = 0
    const unsubscribe = subscribeUploads(() => updates++)
    for (let i = 0; i < 10; i++) report(4.1 + i * 0.08)
    unsubscribe()
    expect(updates).toBe(1)
    d.resolve()
    await result
  })

  it('upload survives route change', async () => {
    const d = deferred<void>()
    const caller = renderHook(() => enqueueUpload('c.jpg', () => d.promise))
    const { id, result } = caller.result.current
    caller.unmount()
    const { result: uploads } = renderHook(() => useUploads())
    expect(uploads.current.map((j) => j.id)).toContain(id)
    await act(async () => {
      d.resolve()
      await result
    })
  })

  it('result resolves with the run value', async () => {
    const { result } = enqueueUpload('d.pdf', () => Promise.resolve({ id: 'doc-1' }))
    await expect(result).resolves.toEqual({ id: 'doc-1' })
  })

  it('result rejects on failure and resolves after retry', async () => {
    let attempt = 0
    const handle = enqueueUpload('e.jpg', () =>
      ++attempt === 1 ? Promise.reject(new Error('dropped')) : Promise.resolve({ id: 'doc-2' }),
    )
    await expect(handle.result).rejects.toThrow('dropped')
    const { result: uploads } = renderHook(() => useUploads())
    const job = uploads.current.find((j) => j.id === handle.id)
    expect(job?.state).toBe('error')
    expect(isReloadHeld()).toBe(false)
    act(() => job?.retry())
    expect(isReloadHeld()).toBe(true)
    await expect(handle.result).resolves.toEqual({ id: 'doc-2' })
    expect(isReloadHeld()).toBe(false)
  })

  it('dismissing a failed job removes it and leaves no hold', async () => {
    const handle = enqueueUpload('f.jpg', () => Promise.reject(new Error('rejected')))
    await expect(handle.result).rejects.toThrow('rejected')
    dismissUpload(handle.id)
    const { result: uploads } = renderHook(() => useUploads())
    expect(uploads.current.map((j) => j.id)).not.toContain(handle.id)
    expect(isReloadHeld()).toBe(false)
  })

  it('dismissing a running job releases its hold and keeps the other jobs', () => {
    const other = enqueueUpload('g2.jpg', () => new Promise(() => {}))
    const handle = enqueueUpload('g.jpg', () => new Promise(() => {}))
    dismissUpload(other.id)
    expect(isReloadHeld()).toBe(true)
    dismissUpload(handle.id)
    expect(isReloadHeld()).toBe(false)
    const { result: uploads } = renderHook(() => useUploads())
    expect(uploads.current).toEqual([])
  })

  it('a job dismissed while others run leaves them listed', () => {
    const keep = enqueueUpload('k.jpg', () => new Promise(() => {}))
    const drop = enqueueUpload('d.jpg', () => new Promise(() => {}))
    dismissUpload(drop.id)
    const { result: uploads } = renderHook(() => useUploads())
    expect(uploads.current.map((j) => j.id)).toEqual([keep.id])
  })

  it('a run that never settles releases its hold after the cap', () => {
    vi.useFakeTimers()
    try {
      enqueueUpload('h.jpg', () => new Promise(() => {}))
      expect(UPLOAD_HOLD_CAP_MS).toBe(600_000)
      vi.advanceTimersByTime(600_000 - 1)
      expect(isReloadHeld()).toBe(true)
      vi.advanceTimersByTime(1)
      expect(isReloadHeld()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})
