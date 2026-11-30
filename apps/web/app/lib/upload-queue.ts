import { useSyncExternalStore } from 'react'
import { holdReload } from './reload-hold'

/**
 * App-wide upload queue (primitives-v2 §5 «Uploads»). Jobs live in memory for the tab, outside
 * React, so an upload survives a route change and its global pill shows on any screen. While a job
 * runs it holds the deferred service-worker reload (`isReloadHeld`).
 */
export interface UploadJob {
  id: string
  label: string
  progress: number
  state: 'queued' | 'uploading' | 'done' | 'error'
  retry: () => void
}

type Run = (onProgress: (pct: number) => void) => Promise<unknown>

interface Entry {
  job: UploadJob
  run: Run
}

let entries: Entry[] = []
let snapshot: UploadJob[] = []
const listeners = new Set<() => void>()
let seq = 0
// The latest attempt per job; kept after the job leaves the list so a late `result` read still
// sees the retry, not the failed first attempt.
const attempts = new Map<string, Promise<unknown>>()

function commit(next: Entry[]): void {
  // A job finished while others still run stays in the batch, so the pill's count and percent
  // never jump backwards; once nothing runs the finished ones leave together.
  const running = next.some((e) => e.job.state === 'queued' || e.job.state === 'uploading')
  entries = running ? next : next.filter((e) => e.job.state !== 'done')
  snapshot = entries.map((e) => e.job)
  for (const l of listeners) l()
}

function patch(id: string, change: Partial<UploadJob>): void {
  commit(entries.map((e) => (e.job.id === id ? { ...e, job: { ...e.job, ...change } } : e)))
}

function current(id: string): Entry | undefined {
  return entries.find((e) => e.job.id === id)
}

function start(id: string, run: Run): Promise<unknown> {
  const release = holdReload()
  const onProgress = (pct: number) => {
    const whole = Math.min(100, Math.max(0, Math.floor(pct)))
    const job = current(id)?.job
    if (!job || job.state !== 'uploading' || job.progress === whole) return
    patch(id, { progress: whole })
  }
  // `run` starts synchronously; the executor also turns a synchronous throw into a rejection.
  const attempt = new Promise<unknown>((resolve) => resolve(run(onProgress))).then(
    (value) => {
      release()
      if (current(id)) patch(id, { state: 'done', progress: 100 })
      return value
    },
    (error: unknown) => {
      release()
      if (current(id)) patch(id, { state: 'error' })
      throw error
    },
  )
  // The caller owns the failure (`result` rejects); this only stops an unread attempt from
  // surfacing as an unhandled rejection after a retry replaced it.
  attempt.catch(() => {})
  attempts.set(id, attempt)
  return attempt
}

function retry(id: string): void {
  const entry = current(id)
  if (!entry || entry.job.state !== 'error') return
  start(id, entry.run)
  patch(id, { state: 'uploading', progress: 0 })
}

/**
 * Starts `run` now and tracks it. `result` resolves with run's value (for example the uploaded
 * document id), rejects on error, and after `retry()` reads the new attempt.
 */
export function enqueueUpload<T>(
  label: string,
  run: (onProgress: (pct: number) => void) => Promise<T>,
): { id: string; result: Promise<T> } {
  const id = `upload-${++seq}`
  const job: UploadJob = { id, label, progress: 0, state: 'uploading', retry: () => retry(id) }
  commit([...entries, { job, run }])
  start(id, run)
  return {
    id,
    get result() {
      return attempts.get(id) as Promise<T>
    },
  }
}

/** Removes a job from the queue (a failed row's ✕). A running job keeps running unseen. */
export function dismissUpload(id: string): void {
  if (current(id)) commit(entries.filter((e) => e.job.id !== id))
}

export function subscribeUploads(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useUploads(): UploadJob[] {
  return useSyncExternalStore(subscribeUploads, () => snapshot)
}
