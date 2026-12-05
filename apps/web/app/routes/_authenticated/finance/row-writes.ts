import { useSyncExternalStore } from 'react'
import { msg } from '@lingui/core/macro'
import { getAxiosStatus, parseApiErrorEnvelope } from '@/lib/axios-utils'
import { i18n } from '@/lib/i18n'

/**
 * §9.2 row writes, «Optimism: None»: the row keeps its status while a write runs and shows
 * «Зберігається…»; a write whose outcome is unknown leaves a «Результат невідомий» marker on the
 * row until a refetch shows another state or the user taps «Зрозуміло». Keyed by row id with the
 * row's pre-write key (status + deleted flag), persisted so the marker survives a reload.
 */
export type RowWritePhase = 'pending' | 'unknown'
export interface RowWrite {
  phase: RowWritePhase
  prevKey: string
}

interface RowLike {
  id: string
  status: string
  deletedAt?: string | null | undefined
}

const STORAGE_KEY = 'crm.finance.row-writes.v1'
const GATEWAY_STATUSES = new Set([502, 504, 524])

/** Offline before sending: a definite failure, nothing left the browser (§9.3). */
export class OfflineWriteError extends Error {
  constructor() {
    super(i18n._(msg`Немає з’єднання. Нічого не змінено, дані у формі залишились.`))
    this.name = 'OfflineWriteError'
  }
}

/** The write may or may not have landed; the dialog closes without a toast (§9.2). */
export class UnknownOutcomeError extends Error {
  constructor(readonly cause: unknown) {
    super('unknown write outcome')
    this.name = 'UnknownOutcomeError'
  }
}

export const isUnknownOutcome = (err: unknown): err is UnknownOutcomeError =>
  err instanceof UnknownOutcomeError

/**
 * Definite: a 4xx, a 5xx carrying the app envelope, offline before sending. Unknown: a timeout, a
 * gateway status (502 / 504 / 524), a 5xx without the envelope, no response after sending.
 */
export function classifyWriteError(err: unknown): 'definite' | 'unknown' {
  if (err instanceof OfflineWriteError) return 'definite'
  const status = getAxiosStatus(err)
  if (status === undefined || GATEWAY_STATUSES.has(status)) return 'unknown'
  if (status >= 500) return parseApiErrorEnvelope(err) ? 'definite' : 'unknown'
  return 'definite'
}

export const rowWriteKey = (row: RowLike): string => `${row.status}|${row.deletedAt ? 'd' : ''}`

let writes = new Map<string, RowWrite>()
const listeners = new Set<() => void>()

function persist() {
  try {
    const unknown = [...writes].filter(([, w]) => w.phase === 'unknown')
    if (unknown.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(unknown))
    else localStorage.removeItem(STORAGE_KEY)
  } catch {
    // storage blocked: the marker lives for this tab only
  }
}

function commit(next: Map<string, RowWrite>) {
  writes = next
  persist()
  listeners.forEach((l) => l())
}

function set(id: string, w: RowWrite | undefined) {
  const next = new Map(writes)
  if (w) next.set(id, w)
  else next.delete(id)
  commit(next)
}

export function loadRowWritesFromStorage(): void {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    if (!Array.isArray(parsed)) return
    const next = new Map(writes)
    for (const entry of parsed) {
      if (!Array.isArray(entry)) continue
      const [id, w] = entry as [unknown, Partial<RowWrite> | null]
      if (typeof id === 'string' && w?.phase === 'unknown' && typeof w.prevKey === 'string')
        next.set(id, { phase: 'unknown', prevKey: w.prevKey })
    }
    writes = next
    listeners.forEach((l) => l())
  } catch {
    // unreadable storage: start empty
  }
}

export const getRowWrite = (id: string): RowWrite | undefined => writes.get(id)

/** Test seam: forget every marker (memory and storage). */
export function resetRowWrites(): void {
  commit(new Map())
}

/**
 * Runs one row write under the §9.2 contract. Never retried; offline it never sends. A definite
 * failure rethrows the original error (the dialog keeps its values and shows the alert); an
 * unknown one rejects with `UnknownOutcomeError` and leaves the row marker.
 */
export async function trackRowWrite<T>(row: RowLike, run: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new OfflineWriteError()
  const prevKey = rowWriteKey(row)
  set(row.id, { phase: 'pending', prevKey })
  try {
    const result = await run()
    set(row.id, undefined)
    return result
  } catch (err) {
    if (classifyWriteError(err) === 'unknown') {
      set(row.id, { phase: 'unknown', prevKey })
      throw new UnknownOutcomeError(err)
    }
    set(row.id, undefined)
    throw err
  }
}

/** «Зрозуміло» (A-3). */
export function acknowledgeRowWrite(id: string): void {
  if (writes.has(id)) set(id, undefined)
}

/** A refetch that returns a row in another state than before the write ends its marker. */
export function settleRowWrites(rows: readonly RowLike[]): void {
  let next: Map<string, RowWrite> | null = null
  for (const row of rows) {
    const w = writes.get(row.id)
    if (w?.phase === 'unknown' && rowWriteKey(row) !== w.prevKey) {
      next ??= new Map(writes)
      next.delete(row.id)
    }
  }
  if (next) commit(next)
}

function subscribe(l: () => void) {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** The row's write state, re-rendering on change. */
export function useRowWrite(id: string): RowWrite | undefined {
  return useSyncExternalStore(subscribe, () => writes.get(id))
}

/** Re-renders a consumer whenever any row's write state changes (action builders read `getRowWrite`). */
export function useRowWritesSnapshot(): ReadonlyMap<string, RowWrite> {
  return useSyncExternalStore(subscribe, () => writes)
}

loadRowWritesFromStorage()
