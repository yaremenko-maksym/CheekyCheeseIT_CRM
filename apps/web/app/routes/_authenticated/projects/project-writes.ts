import { useSyncExternalStore } from 'react'
import type { ProjectDetailDto, UpdateProjectDto } from '@crm/shared'
import { hasNoAnswer } from '@/lib/axios-utils'

/**
 * The writes of projects that are not over: on their way, or left without an answer. One project
 * takes one write at a time, so a second press sends nothing, and an unanswered write blocks the next
 * one until a check settles it. The block belongs to the viewer and the project, not to a dialog:
 * closing the form, hiding a notice or leaving the page does not lift it.
 *
 * shortcut: lives as long as the page; keep it in sessionStorage if a reload must not lift the block.
 */
export interface ProjectWrite {
  state: 'pending' | 'unknown' | 'checking'
  /** The press, or later: when the write left after a read of its own. */
  sentAt: number
  /**
   * Asks the server whether it already carries this write; rejects without an answer. Null when it
   * was not found and this account would not see it.
   */
  landed: (sentAt: number) => Promise<Landed>
}

/** `gone`: the server no longer has what the write was about, and nothing says why. */
type Landed = boolean | null | 'gone'

export type WriteResult<T> =
  | { kind: 'saved'; data: T }
  /** The server answered no: nothing was written. */
  | { kind: 'refused'; error: unknown }
  /** No answer, or a server that failed after it may have written. */
  | { kind: 'unknown' }
  /** No connection when the button was pressed: nothing was sent, and nothing will be. */
  | { kind: 'offline' }
  /** Another write of this project is not over: nothing was sent. */
  | { kind: 'blocked' }

/**
 * `gone`: what the write was about is not there any more, and nothing says whose hand took it away.
 * `unseen`: the server is done with it, but only another account can see whether it is there.
 */
export type CheckResult = 'saved' | 'unchanged' | 'gone' | 'unseen' | 'running' | 'failed'

/** The proxy gives up after 10 s to connect and 60 s to read; then a margin. */
export const SERVER_LIMIT_MS = 75_000

let writes: ReadonlyMap<string, ProjectWrite> = new Map()
const listeners = new Set<() => void>()

function put(key: string, write: ProjectWrite | null): void {
  const next = new Map(writes)
  if (write) next.set(key, write)
  else next.delete(key)
  writes = next
  for (const listener of listeners) listener()
}

/** In place of a project id: the create form writes a project that has none yet. */
export const NEW_PROJECT = 'new'

/** One account never meets the unfinished writes of another. */
export const writeKey = (viewerId: string | undefined, projectId: string) =>
  `${viewerId} ${projectId}`

/** `leaves`: a request that reads before it writes calls it when the write itself goes. */
export type SendRequest<T> = (leaves: () => void) => Promise<T>

export async function sendWrite<T>(
  key: string,
  send: SendRequest<T>,
  landed: ProjectWrite['landed'],
): Promise<WriteResult<T>> {
  if (writes.has(key)) return { kind: 'blocked' }
  if (!navigator.onLine) return { kind: 'offline' }
  let write: ProjectWrite = { state: 'pending', sentAt: Date.now(), landed }
  put(key, write)
  try {
    const data = await send(() => {
      write = { ...write, sentAt: Date.now() }
    })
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
  const write = writes.get(key)
  if (write?.state !== 'unknown') return 'running'
  put(key, { ...write, state: 'checking' })
  // Asked before the read: an answer that was on its way when the limit passed proves nothing.
  const over = Date.now() - write.sentAt >= SERVER_LIMIT_MS
  let landed: Landed
  try {
    landed = await write.landed(write.sentAt)
  } catch {
    put(key, { ...write, state: 'unknown' })
    return 'failed'
  }
  if (landed === true) {
    put(key, null)
    return 'saved'
  }
  if (over && landed !== null) {
    put(key, null)
    return landed === 'gone' ? 'gone' : 'unchanged'
  }
  put(key, { ...write, state: 'unknown' })
  return over ? 'unseen' : 'running'
}

/** Lifts the block of a write this account cannot check: the user asked somebody who can. */
export const releaseWrite = (key: string): void => put(key, null)

/** The write of this project that is not over, if there is one. */
export function useProjectWrite(key: string): ProjectWrite | undefined {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      // Stryker disable next-line ArrowFunction: a listener left behind only wakes an unmounted component
      return () => listeners.delete(listener)
    },
    () => writes.get(key),
  )
}

/** Tests start without the writes of the test before. */
export function clearWrites(): void {
  for (const key of writes.keys()) put(key, null)
}

/**
 * Whether the project carries what an edit asked for. A new senior share waits for the senior, so the
 * proposal is what the save leaves; the value may also be the one in force already. The API stores
 * the usual share of a person as «no share of its own», and leaves an emptied payment type as it was.
 */
export function editLanded(request: UpdateProjectDto, project: ProjectDetailDto): boolean {
  return Object.entries(request).every(([field, wanted]) => {
    if (wanted === undefined) return true
    const now = (project as unknown as Record<string, unknown>)[field] ?? null
    if (field === 'paymentType' && wanted === null) return true
    if (field === 'dropSharePercentOverride')
      return now === wanted || (now === null && wanted === (project.dropSharePercentDefault ?? 5))
    if (field !== 'seniorSharePercentOverride') return now === wanted
    const usual = project.seniorSharePercentDefault
    const same = (value: unknown) => value === wanted || (value === null && wanted === usual)
    return project.pendingSeniorShare ? same(project.pendingSeniorShare.percent) : same(now)
  })
}
