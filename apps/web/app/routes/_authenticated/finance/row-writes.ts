import { useEffect, useSyncExternalStore } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import { msg } from '@lingui/core/macro'
import {
  transactionManagerAttributionBodySchema,
  type TransactionDto,
  type TransactionManagerAttributionBody,
} from '@crm/shared'
import { getAxiosStatus, parseApiErrorEnvelope } from '@/lib/axios-utils'
import { i18n } from '@/lib/i18n'
import { holdPresses } from '@/lib/hold-presses'
import { ROW_WRITES_STORAGE_KEY, isPersistingStopped } from '@/lib/persister'
import { knownUserId } from '@/lib/session-check'
import { addRowFailure, forgetRowFailures, type RowAction } from './row-failures'

/**
 * §9.2 row writes, «Optimism: None»: the row keeps its status while a write runs and shows
 * «Зберігається»; a write whose outcome is unknown leaves a «Результат невідомий» marker on the
 * row until a refetch shows another state or the user taps «Зрозуміло». Keyed by row id with the
 * row's pre-write key (status + deleted flag), persisted so the marker survives a reload.
 */
export type RowWritePhase = 'pending' | 'unknown'
export interface RowWrite {
  phase: RowWritePhase
  prevKey: string
  /** When the marker was set: only list data fetched after it may end it (SOL3-M-3). */
  at: number
  /**
   * An edit of the row's values: no status tells whether it landed, so a changed status does not end
   * the marker and neither does the person. `edit-writes.ts` does, by comparing the values.
   */
  isEdit?: boolean
  /** Its values are still in this tab. After a reload nobody can compare them any more. */
  isHeld?: boolean
  /** Shared by every row of one write: «Зрозуміло» on one of them ends them all. Never on an edit. */
  writeId?: string
  /**
   * What a change of the manager sent. No status tells whether it landed: `useCheckRow` compares
   * these values with the journal of the row.
   */
  attribution?: TransactionManagerAttributionBody
}

/** The proxy gives up after 10 s to connect and 60 s to read; then a margin. */
export const SERVER_LIMIT_MS = 75_000

interface RowLike {
  id: string
  status: string
  deletedAt?: string | null | undefined
}

// Cleared with the query cache on logout, login-as, impersonation exit and a 401 (SEC-FIN2-L-1).
const STORAGE_KEY = ROW_WRITES_STORAGE_KEY
const GATEWAY_STATUSES = new Set([502, 504, 524])

/** Offline before sending: a definite failure, nothing left the browser (§9.3). */
export class OfflineWriteError extends Error {
  constructor() {
    super(i18n._(msg`Немає з’єднання. Нічого не змінено, дані у формі залишились.`))
    this.name = 'OfflineWriteError'
  }
}

/** The server did not say who is signed in, so nothing was sent under what may be another user. */
export class SessionUncheckedError extends Error {}

/** The row holds something else than this write was made for, or could not be read: nothing was sent. */
export class RowChangedError extends Error {
  constructor() {
    super(i18n._(msg`Нічого не змінено. Дані у формі залишились. Спробуйте ще раз.`))
  }
}

/** The write may or may not have landed; the dialog closes without a toast (§9.2). */
export class UnknownOutcomeError extends Error {
  constructor(readonly cause: unknown) {
    super('unknown write outcome')
    this.name = 'UnknownOutcomeError'
  }
}

/** The §9.2 hold reasons: the row's money action, and a second write on the same row. */
export const HELD_PENDING = msg`Зберігається`
export const HELD_UNKNOWN = msg`Недоступно: результат попередньої дії ще невідомий`

/** A second write on a row whose first write is pending or unknown: refused, nothing is sent. */
export class RowWriteHeldError extends Error {
  constructor(phase: RowWritePhase) {
    super(i18n._(phase === 'unknown' ? HELD_UNKNOWN : HELD_PENDING))
    this.name = 'RowWriteHeldError'
  }
}

export const isUnknownOutcome = (err: unknown): err is UnknownOutcomeError =>
  err instanceof UnknownOutcomeError

/**
 * Definite: a 4xx, a 5xx carrying the app envelope, offline before sending. Unknown: a timeout, a
 * gateway status (502 / 504 / 524), a 5xx without the envelope, no response after sending.
 */
export function classifyWriteError(err: unknown): 'definite' | 'unknown' {
  if (
    err instanceof OfflineWriteError ||
    err instanceof RowWriteHeldError ||
    err instanceof RowChangedError
  )
    return 'definite'
  const status = getAxiosStatus(err)
  if (status === undefined || GATEWAY_STATUSES.has(status)) return 'unknown'
  if (status >= 500) return parseApiErrorEnvelope(err) ? 'definite' : 'unknown'
  return 'definite'
}

/**
 * Every tracked row-write mutation sets this. TanStack's default `'online'` pauses a mutation while
 * offline before `mutationFn` runs and sends it on reconnect; §9.2 forbids that replay.
 */
export const ROW_WRITE_NETWORK_MODE = 'always' as const

export const rowWriteKey = (row: RowLike): string => `${row.status}|${row.deletedAt ? 'd' : ''}`

let writes = new Map<string, RowWrite>()
const listeners = new Set<() => void>()

function readStored(): Map<string, RowWrite> {
  const out = new Map<string, RowWrite>()
  const raw = localStorage.getItem(STORAGE_KEY)
  // Stryker disable next-line ArrayDeclaration: an entry that is not a pair is skipped below, so a filled default reads as empty too
  const parsed: unknown = raw ? JSON.parse(raw) : []
  if (!Array.isArray(parsed)) return out
  for (const entry of parsed) {
    if (!Array.isArray(entry)) continue
    const [id, w] = entry as [unknown, Partial<RowWrite> | null]
    if (typeof id === 'string' && w?.phase === 'unknown' && typeof w.prevKey === 'string') {
      const attribution = transactionManagerAttributionBodySchema.safeParse(w.attribution)
      out.set(id, {
        phase: 'unknown',
        prevKey: w.prevKey,
        // an entry without a time waits for a fetch made after this load
        at: typeof w.at === 'number' ? w.at : Date.now(),
        ...(w.isEdit === true && { isEdit: true }),
        ...(typeof w.writeId === 'string' && { writeId: w.writeId }),
        ...(attribution.success && { attribution: attribution.data }),
      })
    }
  }
  return out
}

/**
 * Read-modify-write of the changed ids only, so another tab's markers survive (SOL3-M-5), also a
 * newer one on the same row: a marker that ends here takes only its own write out of the store. Only
 * unknown markers persist; a pending write does not outlive its tab. A pending edit does, as an
 * unknown one: nothing else would tell of it after a reload.
 */
function persist(changed: Iterable<string>, before: ReadonlyMap<string, RowWrite>) {
  // A write that ends between the user-switch purge and the reload must not store its marker again.
  if (isPersistingStopped()) return
  try {
    const stored = readStored()
    for (const id of changed) {
      const w = writes.get(id)
      if (w?.phase === 'unknown' || w?.isEdit)
        stored.set(id, {
          phase: 'unknown',
          prevKey: w.prevKey,
          at: w.at,
          ...(w.isEdit && { isEdit: true }),
          ...(w.writeId && { writeId: w.writeId }),
          ...(w.attribution && { attribution: w.attribution }),
        })
      else if (stored.get(id)?.writeId === before.get(id)?.writeId) stored.delete(id)
    }
    if (stored.size) localStorage.setItem(STORAGE_KEY, JSON.stringify([...stored]))
    else localStorage.removeItem(STORAGE_KEY)
  } catch {
    // storage blocked or unreadable: the marker lives for this tab only
  }
}

function commit(next: Map<string, RowWrite>, changed: Iterable<string>) {
  const before = writes
  writes = next
  persist(changed, before)
  listeners.forEach((l) => l())
}

function end(ids: string[]) {
  const next = new Map(writes)
  for (const id of ids) next.delete(id)
  commit(next, ids)
  // What another tab has left on these rows since now holds them here too.
  loadRowWritesFromStorage(ids)
}

export function loadRowWritesFromStorage(only?: readonly string[]): void {
  try {
    const next = new Map(writes)
    for (const [id, w] of readStored())
      if (!next.has(id) && (!only || only.includes(id))) next.set(id, w)
    writes = next
    listeners.forEach((l) => l())
  } catch {
    // unreadable storage: start empty
  }
}

export const getRowWrite = (id: string): RowWrite | undefined => writes.get(id)

/** Test seam: forget every marker (memory and storage). */
export function resetRowWrites(): void {
  writes = new Map()
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // storage blocked
  }
  listeners.forEach((l) => l())
}

/** The form a write was sent from: once it is closed it cannot say that the write was refused. */
interface WriteForm {
  action: RowAction
  rows: readonly TransactionDto[]
  isCurrent: () => boolean
}

/**
 * Runs one row write under the §9.2 contract. Never retried; offline it never sends. A definite
 * failure rethrows the original error (the dialog keeps its values and shows the alert); an
 * unknown one rejects with `UnknownOutcomeError` and leaves the row marker. A definite failure that
 * comes after the form was closed is kept for the row and the pill (`row-failures`).
 */
export async function trackRowWrite<T>(
  target: RowLike | readonly RowLike[],
  run: () => Promise<T>,
  {
    isEdit = false,
    attribution,
    form,
  }: { isEdit?: boolean; attribution?: TransactionManagerAttributionBody; form?: WriteForm } = {},
): Promise<T> {
  // One write may cover several rows (a payout request over many incomes): they share its life.
  const rows: readonly RowLike[] = Array.isArray(target) ? target : [target as RowLike]
  if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new OfflineWriteError()
  // SOL3-H-2: one write per row; a second one would overwrite the first's marker.
  for (const row of rows) {
    const held = writes.get(row.id)
    if (held) throw new RowWriteHeldError(held.phase)
  }
  const writeId = crypto.randomUUID()
  const mark = (phase: RowWritePhase | undefined) => {
    const next = new Map(writes)
    const at = Date.now()
    for (const row of rows) {
      if (phase)
        next.set(row.id, {
          phase,
          prevKey: rowWriteKey(row),
          at,
          ...(isEdit ? { isEdit, isHeld: true } : { writeId }),
          ...(attribution && { attribution }),
        })
      else next.delete(row.id)
    }
    commit(
      next,
      rows.map((r) => r.id),
    )
  }
  forgetRowFailures(rows.map((r) => r.id))
  mark('pending')
  const sentAt = Date.now()
  const userId = knownUserId()
  try {
    const result = await run()
    mark(undefined)
    // The form closes now.
    if (form?.isCurrent()) holdPresses()
    return result
  } catch (err) {
    if (classifyWriteError(err) === 'unknown') {
      mark('unknown')
      if (form?.isCurrent()) holdPresses()
      throw new UnknownOutcomeError(err)
    }
    mark(undefined)
    if (form && rows.length && userId && !form.isCurrent())
      addRowFailure({ action: form.action, rows: form.rows, sentAt, userId, error: err })
    throw err
  }
}

/** No answer to a payment, a deletion or another action: it comes before the state of any edit. */
export const isUnknownAction = (write: RowWrite | undefined): boolean =>
  write?.phase === 'unknown' && !write.isEdit

/**
 * «Зрозуміло» (A-3). It ends the marker on every row of that write: the next one covers them all
 * again, and not each of them is on a page where its own could be ended. It does not end an edit:
 * the server may still carry it out.
 */
export function acknowledgeRowWrite(id: string): void {
  const write = writes.get(id)
  if (!write || write.isEdit) return
  const isSameWrite = (w: RowWrite) => !!w.writeId && w.writeId === write.writeId
  end([id, ...[...writes].filter(([, w]) => isSameWrite(w)).map(([other]) => other)])
}

/** An edit is settled by its values. */
export function endRowWrite(id: string): void {
  end([id])
}

/** The values of an edit are gone from this tab too: only time can end its marker now. */
export function loseRowWrite(id: string): void {
  const write = writes.get(id)
  // The marker of another action on the row stays what it is.
  if (write?.isEdit)
    commit(
      new Map(writes).set(id, {
        phase: 'unknown',
        prevKey: write.prevKey,
        at: write.at,
        isEdit: true,
      }),
      [id],
    )
}

/** Whether data read at `fetchedAt` is the last word on an edit whose values a reload has lost. */
const isLostEditOver = (w: RowWrite, fetchedAt: number): boolean =>
  !w.isHeld && fetchedAt >= w.at + SERVER_LIMIT_MS

/**
 * A response fetched after the marker was set (`fetchedAt` = the query's `dataUpdatedAt`) that
 * returns the row in another state than before the write ends its marker. Older data (a hydrated
 * cache, another filter's cache) never does (SOL3-M-3). The other rows of the write keep theirs: this
 * list may not hold them, or show them as they were, and another action may have moved this one.
 */
export function settleRowWrites(rows: readonly RowLike[], fetchedAt: number): void {
  const ended = endedWrites(rows, fetchedAt)
  if (ended.length) end(ended)
}

function endedWrites(rows: readonly RowLike[], fetchedAt: number): string[] {
  const ended: string[] = []
  for (const row of rows) {
    const w = writes.get(row.id)
    if (w?.phase !== 'unknown') continue
    const isOver = w.isEdit
      ? isLostEditOver(w, fetchedAt)
      : fetchedAt >= w.at && rowWriteKey(row) !== w.prevKey
    if (isOver) ended.push(row.id)
  }
  return ended
}

/**
 * The same for a row read on its own. The lists still show it as it was, and without the marker they
 * would offer its payment again: the marker ends only after they are read again. If they cannot be
 * read, it stays.
 */
export async function settleRowWriteWithLists(
  row: RowLike,
  fetchedAt: number,
  client: QueryClient,
): Promise<void> {
  if (!endedWrites([row], fetchedAt).length) return
  try {
    await client.invalidateQueries({ queryKey: ['transactions'] }, { throwOnError: true })
  } catch {
    return
  }
  if (isReadWaiting(client, 'transactions')) return
  settleRowWrites([row], fetchedAt)
}

/**
 * After a write that landed: every place that shows its row reads it again, the lists, the single
 * record of an open detail, a DROP's own page and the active transactions of the dashboard.
 */
export function refreshRows(client: QueryClient): void {
  for (const queryKey of [['transactions'], ['transaction'], ['drop'], ['admin', 'summary']])
    void client.invalidateQueries({ queryKey })
}

/**
 * After a write that did not land. Unknown: the form closes without a word, the row carries the
 * marker. Refused by the server: the row may hold another state than the one on screen, so it is read
 * again; the form stays as it is.
 */
export function afterFailedWrite(
  error: unknown,
  client: QueryClient,
  isCurrent: () => boolean,
  close: () => void,
): void {
  if (!isUnknownOutcome(error)) {
    if (getAxiosStatus(error) === undefined) return
    refreshRows(client)
    void client.invalidateQueries({ queryKey: ['pending-obligations'] })
  } else if (isCurrent()) close()
}

/** Without a connection a read only waits, and its promise is fulfilled all the same. */
const isReadWaiting = (client: QueryClient, root: string): boolean =>
  client.getQueryCache().findAll({ queryKey: [root], type: 'active', fetchStatus: 'paused' })
    .length > 0

/** «Оновити»: the lists and the open record. Tells whether they were read. */
export async function readRowAgain(client: QueryClient): Promise<boolean> {
  const roots = ['transactions', 'transaction']
  try {
    await Promise.all(
      roots.map((root) => client.invalidateQueries({ queryKey: [root] }, { throwOnError: true })),
    )
  } catch {
    return false
  }
  return !roots.some((root) => isReadWaiting(client, root))
}

/** A list that is not the finance page's own ends the markers of its rows too. */
export function useSettleRowWrites(rows: readonly RowLike[] | undefined, fetchedAt: number): void {
  useEffect(() => {
    if (rows) settleRowWrites(rows, fetchedAt)
  }, [rows, fetchedAt])
}

function subscribe(l: () => void) {
  listeners.add(l)
  // Stryker disable next-line ArrowFunction: a listener left after unmount only re-reads a snapshot nobody renders; React does nothing with it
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
