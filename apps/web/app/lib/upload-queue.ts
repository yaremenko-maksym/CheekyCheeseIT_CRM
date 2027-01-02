import { useSyncExternalStore } from 'react'
import { holdReload } from './reload-guard'

/**
 * App-wide upload queue (primitives-v2 §5 «Uploads»). Jobs live in memory for the tab, outside
 * React, so an upload survives a route change and its global pill shows on any screen. While a job
 * runs it holds the deferred service-worker reload (`isReloadHeld`).
 */
export interface UploadJob {
  id: string
  label: string
  progress: number
  state: 'uploading' | 'done' | 'error'
  /** What the file is for, where a newer upload replaces an older one (one person's resume). */
  subject?: string | undefined
  retry: () => void
}

type Run = (onProgress: (pct: number) => void) => Promise<unknown>

/**
 * A `run` that never settles must not block the service-worker update forever: its hold drops
 * after this cap (the job itself stays on screen until it settles or is dismissed).
 */
export const UPLOAD_HOLD_CAP_MS = 10 * 60 * 1000

/** Per job, mutated by each attempt: the latest attempt (what `result` reads) and its hold release. */
interface Attempt {
  promise: Promise<unknown>
  release: () => void
}

interface Entry {
  job: UploadJob
  run: Run
  attempt: Attempt
}

let entries: Entry[] = []
let snapshot: UploadJob[] = []
const listeners = new Set<() => void>()
let seq = 0

function commit(next: Entry[]): void {
  // A job finished while others still run stays in the batch, so the pill's count and percent
  // never jump backwards; once nothing runs the finished ones leave together.
  const running = next.some((e) => e.job.state === 'uploading')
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

function start(id: string, run: Run, attempt: Attempt): void {
  // Stryker disable next-line StringLiteral: equivalent, the reason only labels the hold for a debugger; `isReloadHeld()` reads the count.
  const releaseHold = holdReload('upload')
  const cap = setTimeout(releaseHold, UPLOAD_HOLD_CAP_MS)
  const release = () => {
    clearTimeout(cap)
    releaseHold()
  }
  const onProgress = (pct: number) => {
    const whole = Math.min(100, Math.max(0, Math.floor(pct)))
    const job = current(id)?.job
    if (!job || job.state !== 'uploading' || job.progress === whole) return
    patch(id, { progress: whole })
  }
  // `run` starts synchronously; the executor also turns a synchronous throw into a rejection.
  const promise = new Promise<unknown>((resolve) => resolve(run(onProgress))).then(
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
  promise.catch(() => {})
  attempt.promise = promise
  attempt.release = release
}

function retry(id: string): void {
  const entry = current(id)
  if (!entry || entry.job.state !== 'error') return
  patch(id, { state: 'uploading', progress: 0 })
  start(id, entry.run, entry.attempt)
}

/** A failed upload of this subject is spent: something newer took its place. */
export function dismissFailedUploads(subject: string): void {
  commit(entries.filter(({ job }) => job.subject !== subject || job.state !== 'error'))
}

/**
 * Starts `run` now and tracks it. `result` resolves with run's value (for example the uploaded
 * document id), rejects on error, and after `retry()` reads the new attempt.
 * With a `subject`, a failed upload of the same subject leaves the list: its retry would put an
 * older file over this one.
 */
export function enqueueUpload<T>(
  label: string,
  run: (onProgress: (pct: number) => void) => Promise<T>,
  subject?: string,
): { id: string; result: Promise<T> } {
  // Stryker disable next-line UpdateOperator: ids only need to be unique; counting down is as unique as counting up.
  const id = `upload-${++seq}`
  const job: UploadJob = {
    id,
    label,
    progress: 0,
    state: 'uploading',
    subject,
    retry: () => retry(id),
  }
  // The handle reads the job's own attempt record, so `result` follows a retry and is collected
  // with the handle once the job leaves the list (no module-level registry to clear).
  // Filled by `start` below, synchronously, before anything can read it.
  const attempt = {} as Attempt
  if (subject) dismissFailedUploads(subject)
  commit([...entries, { job, run, attempt }])
  start(id, run, attempt)
  return {
    id,
    get result() {
      return attempt.promise as Promise<T>
    },
  }
}

/**
 * Removes a job from the queue (a failed row's ✕). A running job keeps running unseen, but its
 * reload hold is released: nothing on screen tells the user it is still going.
 */
export function dismissUpload(id: string): void {
  const entry = current(id)
  if (!entry) return
  entry.attempt.release()
  commit(entries.filter((e) => e !== entry))
}

/**
 * The session changed: its jobs leave with it. A failed one holds a file, an owner and a category
 * of the previous account, so a retry must not send them as the next one (a job that is no longer
 * listed refuses it).
 */
export function dropUploads(): void {
  for (const { attempt } of entries) attempt.release()
  commit([])
}

export function subscribeUploads(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useUploads(): UploadJob[] {
  return useSyncExternalStore(subscribeUploads, () => snapshot)
}

/** An upload of this subject is running, whichever screen started it. */
export function useIsUploading(subject: string): boolean {
  return useUploads().some((job) => job.subject === subject && job.state === 'uploading')
}
