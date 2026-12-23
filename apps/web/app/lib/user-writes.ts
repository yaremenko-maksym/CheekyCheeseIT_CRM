import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import type { UserProfileDto } from '@crm/shared'
import { api } from '@/lib/axios'
import { feedbackSession, subscribeFeedback } from '@/lib/undo-toast'

/**
 * The writes of the Users screen that are not settled yet (spec `users.md` §2.9.1): pending, failed
 * or without an answer. While the container of a write is open it says so itself; once it is closed
 * the banner above the list does, and the navigation shows a dot on every screen. A success is no
 * entry: its snackbar is the end of it.
 */
export type WriteKind = 'create' | 'edit' | 'contract' | 'ready' | 'archive' | 'restore'
export type WriteState =
  | 'pending'
  | 'failed'
  | 'unknown'
  /** What a check found: nothing was saved. */
  | 'unchanged'
  /** What a check of an edit found: someone else changed the same fields meanwhile. */
  | 'conflict'
  /** What a check of a create found: a user with that email is there. */
  | 'exists'

export interface Write {
  id: string
  kind: WriteKind
  state: WriteState
  /** Nobody yet for a create. */
  userId: string | null
  name: string
  /** A create is known by its email. */
  email?: string
  /** The container is open and shows the outcome itself. */
  open: boolean
  /** Typed values wait in memory: hiding the banner or leaving the page loses them. */
  holdsValues: boolean
  /** Restored after a page reload: only the kind and the user are left. */
  reloaded?: boolean
  checking?: boolean
  checkFailed?: boolean
  /** Opens the container again, with what was typed. */
  onOpen?: (() => void) | undefined
  /** Sends the same write again. */
  onRetry?: (() => void) | undefined
  /** Asks the server what happened; the returned step is taken only if the entry is still there. */
  onCheck?: (() => Promise<() => void>) | undefined
}

const STORAGE_KEY = 'users-writes'

let writes: Write[] = []
let viewer: string | null = null
let session = feedbackSession()
const listeners = new Set<() => void>()

/** Only the kind, the user id and whether it failed: never a name, an email or a form value (P5). */
function persist(): void {
  // Until the viewer is known the storage still holds what the last page left.
  if (!viewer) return
  const left = writes
    .filter((w) => w.state !== 'exists' && !(w.open && w.state === 'failed'))
    .map(({ kind, userId, state }) => ({ kind, userId, failed: state === 'failed' }))
  try {
    if (left.length > 0) {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ viewer, writes: left }))
    } else sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    // No storage (private mode, quota): the banners then last as long as the page.
  }
}

function commit(next: Write[]): void {
  writes = next
  persist()
  for (const listener of listeners) listener()
}

// Another account: nothing of the previous one is left, in memory or in storage.
subscribeFeedback(() => {
  if (session === feedbackSession()) return
  session = feedbackSession()
  commit([])
})

export const findWrite = (id: string): Write | undefined => writes.find((w) => w.id === id)

/** Newest first. A new write of the same container takes the place of its last one. */
export function putWrite(write: Write): void {
  commit([write, ...writes.filter((w) => w.id !== write.id)])
}

export function patchWrite(id: string, patch: Partial<Write>): void {
  if (findWrite(id)) commit(writes.map((w) => (w.id === id ? { ...w, ...patch } : w)))
}

export function dropWrite(id: string): void {
  if (findWrite(id)) commit(writes.filter((w) => w.id !== id))
}

/** The container is gone with its values; what is left can still be checked or opened anew. */
export function detachWrite(id: string): void {
  patchWrite(id, { open: false, holdsValues: false, onOpen: undefined, onRetry: undefined })
}

export async function checkWrite(id: string): Promise<void> {
  const write = findWrite(id)
  if (!write?.onCheck || write.checking) return
  patchWrite(id, { checking: true, checkFailed: false })
  try {
    const settle = await write.onCheck()
    if (!findWrite(id)) return
    patchWrite(id, { checking: false })
    settle()
  } catch {
    // A check without an answer says nothing about the write.
    patchWrite(id, { checking: false, checkFailed: true })
  }
}

interface Stored {
  viewer: string
  writes: { kind: WriteKind; userId: string | null; failed: boolean }[]
}

/** After a page load: what the last page of the same person in this tab left unsettled. */
export function restoreWrites(viewerId: string): void {
  if (viewer === viewerId) return
  viewer = viewerId
  let stored: Stored | null = null
  try {
    stored = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null') as Stored | null
  } catch {
    // Unreadable: there is nothing to restore.
  }
  const own = stored?.viewer === viewerId ? stored.writes : []
  commit([
    ...writes,
    ...own.map(({ kind, userId, failed }, at): Write => ({
      id: `reloaded-${at}`,
      kind,
      userId,
      state: failed ? 'failed' : 'unknown',
      name: '',
      open: false,
      holdsValues: false,
      reloaded: true,
    })),
  ])
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  // Stryker disable next-line ArrowFunction: a listener left behind only wakes an unmounted component, which draws nothing
  return () => listeners.delete(listener)
}

/** Every unsettled write, newest first. */
export function useWrites(): Write[] {
  return useSyncExternalStore(subscribe, () => writes)
}

/** The write of one container, and whether that container is open when an answer comes. */
export function useContainerWrite(id: string, open: boolean) {
  const write = useWrites().find((one) => one.id === id)
  const isOpen = useRef(open)
  useEffect(() => {
    isOpen.current = open
    patchWrite(id, { open })
  }, [id, open])
  useEffect(
    () => () => {
      isOpen.current = false
      detachWrite(id)
    },
    [id],
  )
  return { write, isOpen }
}

/** Every user, archived ones too, straight from the server; the cached «Усі» list takes the answer. */
export async function readAllUsers(queryClient: QueryClient): Promise<UserProfileDto[]> {
  const asked = feedbackSession()
  const { data } = await api.get<UserProfileDto[]>('/users?archived=all')
  // The account changed meanwhile: the answer is not for the new one, nor for its cache.
  // Stryker disable next-line StringLiteral: the callers only read that it failed
  if (asked !== feedbackSession()) throw new Error('another session')
  queryClient.setQueryData(['users-admin', { archived: 'all' }], data)
  return data
}

/** Whether a user is archived now; rejects without an answer. */
export async function readArchived(queryClient: QueryClient, userId: string): Promise<boolean> {
  const user = (await readAllUsers(queryClient)).find((one) => one.id === userId)
  // Stryker disable next-line ConditionalExpression,StringLiteral: the callers only read that it failed, and the next line fails without a user too
  if (!user) throw new Error('user not in the list')
  return Boolean(user.archivedAt)
}
