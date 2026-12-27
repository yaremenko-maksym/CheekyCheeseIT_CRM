import { useMemo, useSyncExternalStore } from 'react'
import type { TransactionDto } from '@crm/shared'
import { useAuth } from '@/context/auth'

/** What a write on a row was for. An edit is not here, it keeps its own state (`edit-writes`). */
export type RowAction =
  | 'validate'
  | 'reject'
  | 'salary'
  | 'confirm'
  | 'settle'
  | 'payoutRequest'
  | 'attribution'
  | 'delete'
  | 'restore'

/** A write that was refused after its form was closed. The row and the pill say it. */
export interface RowFailure {
  action: RowAction
  /** Every row the write covers, one at least; the first one names it. */
  rows: readonly TransactionDto[]
  sentAt: number
  userId: string
  /** Why the server refused. */
  error: unknown
}

/** Newest first. Kept in memory only, each under the id of the person who sent it. */
let failures: readonly RowFailure[] = []
const listeners = new Set<() => void>()

function commit(next: readonly RowFailure[]): void {
  failures = next
  for (const listener of listeners) listener()
}

export const covers = (failure: RowFailure, id: string): boolean =>
  failure.rows.some((row) => row.id === id)

export function addRowFailure(failure: RowFailure): void {
  commit([failure, ...failures])
}

/** The row was opened or written again: the refusal is no longer news. */
export function forgetRowFailures(ids: readonly string[]): void {
  commit(failures.filter((failure) => !ids.some((id) => covers(failure, id))))
}

/** Test seam: forget everything. */
export const resetRowFailures = (): void => commit([])

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  // Stryker disable next-line ArrowFunction: a listener left after unmount only re-reads a snapshot nobody renders; React does nothing with it
  return () => listeners.delete(listener)
}

/** What the person signed in now has not looked at yet, the newest first. */
export function useRowFailures(): readonly RowFailure[] {
  const { user } = useAuth()
  const all = useSyncExternalStore(subscribe, () => failures)
  // Stryker disable next-line OptionalChaining: every consumer renders for a signed-in user only.
  const userId = user?.id
  return useMemo(() => all.filter((failure) => failure.userId === userId), [all, userId])
}

export const useRowFailure = (id: string): RowFailure | undefined =>
  useRowFailures().find((failure) => covers(failure, id))
