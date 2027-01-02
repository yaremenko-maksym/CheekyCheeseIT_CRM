import { useSyncExternalStore } from 'react'
import { useAuth } from '@/context/auth'

/** «Відкрити» on the snackbar of a saved create: the row Фінанси should show once it is listed, to
 * the person who saved it only. */
interface SavedRow {
  id: string
  userId: string
  /** Listed only while «Показати видалені» is on. */
  isDeleted: boolean
}
let savedRow: SavedRow | null = null
const listeners = new Set<() => void>()

function set(row: SavedRow | null): void {
  savedRow = row
  for (const listener of listeners) listener()
}

export const openSavedRow = (id: string, userId: string, { isDeleted = false } = {}): void =>
  set({ id, userId, isDeleted })
export const clearSavedRow = (): void => set(null)

/** Read in an effect that follows `useSavedRowRequest`, never while rendering. */
// Stryker disable next-line OptionalChaining: asked only after `useSavedRowRequest` named a row, so there is one.
export const isSavedRowDeleted = (): boolean => savedRow?.isDeleted === true

export function useSavedRowRequest(): string | null {
  const { user } = useAuth()
  const row = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => savedRow,
  )
  return row && row.userId === user?.id ? row.id : null
}
