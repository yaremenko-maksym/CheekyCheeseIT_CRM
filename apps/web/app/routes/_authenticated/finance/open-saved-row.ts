import { useSyncExternalStore } from 'react'
import { useAuth } from '@/context/auth'

/** «Відкрити» on the snackbar of a saved create: the row Фінанси should show once it is listed, to
 * the person who saved it only. */
let savedRow: { id: string; userId: string } | null = null
const listeners = new Set<() => void>()

function set(row: typeof savedRow): void {
  savedRow = row
  for (const listener of listeners) listener()
}

export const openSavedRow = (id: string, userId: string): void => set({ id, userId })
export const clearSavedRow = (): void => set(null)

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
