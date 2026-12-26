import { useSyncExternalStore } from 'react'
import { hasNoAnswer } from '@/lib/axios-utils'

/**
 * The writes that are not over: on their way, or left without an answer. One object takes one write
 * at a time, so a second press sends nothing, and an unanswered write blocks the next one until a
 * check settles it. The block belongs to the viewer and the object, not to a dialog: closing a form
 * or leaving the page does not lift it.
 *
 * shortcut: lives as long as the page; keep it in sessionStorage if a reload must not lift the block.
 */
export interface ObjectWrite {
  key: string
  state: 'pending' | 'unknown' | 'checking'
  sentAt: number
  /** What the notice of an unanswered write calls the object. */
  label: string
  /** Asks the server whether it already carries this write; rejects without an answer. */
  landed: () => Promise<boolean>
}

export type WriteResult<T> =
  | { kind: 'saved'; data: T }
  /** The server answered no: nothing was written. */
  | { kind: 'refused'; error: unknown }
  /** No answer, or a server that failed after it may have written. */
  | { kind: 'unknown' }
  /** No connection when the button was pressed: nothing was sent, and nothing will be. */
  | { kind: 'offline' }
  /** Another write of this object is not over: nothing was sent. */
  | { kind: 'blocked' }

export type CheckResult = 'saved' | 'unchanged' | 'running' | 'failed'

/** The proxy gives up after 10 s to connect and 60 s to read; then a margin. */
export const SERVER_LIMIT_MS = 75_000

let writes: readonly ObjectWrite[] = []
const listeners = new Set<() => void>()

function put(key: string, write: ObjectWrite | null): void {
  const others = writes.filter((one) => one.key !== key)
  writes = write ? [...others, write] : others
  for (const listener of listeners) listener()
}

const find = (key: string) => writes.find((one) => one.key === key)

export async function sendWrite<T>(
  { key, label, landed }: Pick<ObjectWrite, 'key' | 'label' | 'landed'>,
  send: () => Promise<T>,
): Promise<WriteResult<T>> {
  if (find(key)) return { kind: 'blocked' }
  if (!navigator.onLine) return { kind: 'offline' }
  const write: ObjectWrite = { key, label, landed, state: 'pending', sentAt: Date.now() }
  put(key, write)
  try {
    const data = await send()
    put(key, null)
    return { kind: 'saved', data }
  } catch (error) {
    if (hasNoAnswer(error)) {
      put(key, { ...write, state: 'unknown' })
      return { kind: 'unknown' }
    }
    put(key, null)
    return { kind: 'refused', error }
  }
}

/**
 * Asks the server what became of an unanswered write. It lifts the block only when that is known: the
 * server carries the write, or it does not and can no longer be busy with it.
 */
export async function checkWrite(key: string): Promise<CheckResult> {
  const write = find(key)
  if (write?.state !== 'unknown') return 'running'
  put(key, { ...write, state: 'checking' })
  // Asked before the read: an answer that was on its way when the limit passed proves nothing.
  const over = Date.now() - write.sentAt >= SERVER_LIMIT_MS
  let landed: boolean
  try {
    landed = await write.landed()
  } catch {
    put(key, { ...write, state: 'unknown' })
    return 'failed'
  }
  if (landed || over) {
    put(key, null)
    return landed ? 'saved' : 'unchanged'
  }
  put(key, { ...write, state: 'unknown' })
  return 'running'
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  // Stryker disable next-line ArrowFunction: a listener left behind only wakes an unmounted component
  return () => listeners.delete(listener)
}

/** Every write that is not over, oldest first. */
export function useOpenWrites(): readonly ObjectWrite[] {
  return useSyncExternalStore(subscribe, () => writes)
}

/** Tests start without the writes of the test before. */
export function clearWrites(): void {
  for (const { key } of writes) put(key, null)
}
