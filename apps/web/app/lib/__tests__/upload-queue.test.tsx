import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isReloadHeld } from '@/lib/reload-guard'
import {
  UPLOAD_HOLD_CAP_MS,
  clearUploads,
  dismissFailedUploads,
  dismissUpload,
  enqueueUpload,
  subscribeUploads,
  useIsUploading,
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

  it('starts empty in a fresh module', async () => {
    vi.resetModules()
    const fresh = await import('@/lib/upload-queue')
    const { result } = renderHook(() => fresh.useUploads())
    expect(result.current).toEqual([])
  })

  it('a job finished while another runs stays listed as done until the batch ends', async () => {
    const first = deferred<void>()
    const second = deferred<void>()
    const a = enqueueUpload('a.jpg', () => first.promise)
    const b = enqueueUpload('b.jpg', () => second.promise)
    await act(async () => {
      first.resolve()
      await a.result
    })
    const { result: uploads } = renderHook(() => useUploads())
    expect(uploads.current.map((j) => [j.id, j.state, j.progress])).toEqual([
      [a.id, 'done', 100],
      [b.id, 'uploading', 0],
    ])
    await act(async () => {
      second.resolve()
      await b.result
    })
    expect(uploads.current).toEqual([])
  })

  it('a dismissed job that settles later notifies nobody and throws nothing', async () => {
    const ok = deferred<void>()
    const bad = deferred<void>()
    let report!: (pct: number) => void
    const a = enqueueUpload('a.jpg', (onProgress) => {
      report = onProgress
      return ok.promise
    })
    const b = enqueueUpload('b.jpg', () => bad.promise)
    dismissUpload(a.id)
    dismissUpload(b.id)
    const listener = vi.fn()
    const unsubscribe = subscribeUploads(listener)
    report(50)
    ok.resolve()
    bad.reject(new Error('late'))
    await a.result
    await expect(b.result).rejects.toThrow('late')
    unsubscribe()
    expect(listener).not.toHaveBeenCalled()
  })

  it('progress reported after a failure is ignored', async () => {
    let report!: (pct: number) => void
    const handle = enqueueUpload('p.jpg', (onProgress) => {
      report = onProgress
      return Promise.reject(new Error('dropped'))
    })
    await expect(handle.result).rejects.toThrow('dropped')
    report(70)
    const { result: uploads } = renderHook(() => useUploads())
    expect(uploads.current.find((j) => j.id === handle.id)).toMatchObject({
      state: 'error',
      progress: 0,
    })
  })

  it('retry restarts a failed job from 0 and does nothing for a running or removed one', async () => {
    let attempt = 0
    let report!: (pct: number) => void
    const second = deferred<void>()
    const handle = enqueueUpload('r.jpg', (onProgress) => {
      report = onProgress
      return ++attempt === 1 ? Promise.reject(new Error('dropped')) : second.promise
    })
    report(50)
    await expect(handle.result).rejects.toThrow('dropped')
    const { result: uploads } = renderHook(() => useUploads())
    act(() => uploads.current[0]?.retry())
    expect(uploads.current[0]).toMatchObject({ state: 'uploading', progress: 0 })
    act(() => uploads.current[0]?.retry())
    expect(attempt).toBe(2)
    const stale = uploads.current[0]
    dismissUpload(handle.id)
    expect(() => stale?.retry()).not.toThrow()
    expect(attempt).toBe(2)
    second.resolve()
  })

  it('an unsubscribed listener hears nothing more', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeUploads(listener)
    unsubscribe()
    const handle = enqueueUpload('u.jpg', () => new Promise(() => {}))
    expect(listener).not.toHaveBeenCalled()
    dismissUpload(handle.id)
  })
})

describe('upload-queue: a subject', () => {
  const fail = () => Promise.reject(new Error('net'))
  const never = () => new Promise<void>(() => {})
  const labels = () => renderHook(() => useUploads()).result.current.map((job) => job.label)
  /** One failed upload each of «avatar», «resume» and of nothing, and a running «avatar». */
  async function jobs() {
    const failed = [
      enqueueUpload('avatar.jpg', fail, 'avatar'),
      enqueueUpload('resume.pdf', fail, 'resume'),
      enqueueUpload('receipt.pdf', fail),
    ]
    enqueueUpload('avatar-running.jpg', never, 'avatar')
    await Promise.allSettled(failed.map((one) => one.result))
  }

  it('a new upload takes the place of a failed one of the same subject only', async () => {
    await jobs()
    enqueueUpload('avatar-new.jpg', never, 'avatar')
    expect(labels()).toEqual(['resume.pdf', 'receipt.pdf', 'avatar-running.jpg', 'avatar-new.jpg'])
  })

  it('an upload without a subject replaces nothing', async () => {
    await jobs()
    enqueueUpload('other.pdf', never)
    expect(labels()).toHaveLength(5)
  })

  it('a failed upload can be dropped by its subject; a running one stays', async () => {
    await jobs()
    dismissFailedUploads('avatar')
    expect(labels()).toEqual(['resume.pdf', 'receipt.pdf', 'avatar-running.jpg'])
  })

  it('says whether a subject is uploading', async () => {
    const d = deferred<void>()
    const { result: uploading } = renderHook(() => ({
      avatar: useIsUploading('avatar'),
      resume: useIsUploading('resume'),
    }))
    expect(uploading.current).toEqual({ avatar: false, resume: false })
    let job!: { result: Promise<void> }
    act(() => void (job = enqueueUpload('a.jpg', () => d.promise, 'avatar')))
    expect(uploading.current).toEqual({ avatar: true, resume: false })
    await act(async () => {
      d.reject(new Error('net'))
      await job.result.catch(() => {})
    })
    expect(uploading.current.avatar).toBe(false)
  })

  it('a changed account leaves no upload, no retry and no hold behind', async () => {
    const d = deferred<void>()
    const running = enqueueUpload('running.pdf', () => d.promise)
    const failed = enqueueUpload('failed.pdf', fail)
    await failed.result.catch(() => {})
    expect(isReloadHeld()).toBe(true)
    clearUploads()
    expect(labels()).toEqual([])
    expect(isReloadHeld()).toBe(false)
    d.resolve()
    await running.result
    expect(labels()).toEqual([])
  })
})
