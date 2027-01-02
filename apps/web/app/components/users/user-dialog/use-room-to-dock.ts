import { useSyncExternalStore } from 'react'

/** From here the panel stands beside the list instead of over it (spec §2.4). */
const DOCK_QUERY = '(min-width: 90rem)'

function subscribeDock(onChange: () => void): () => void {
  const query = window.matchMedia(DOCK_QUERY)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

export function useRoomToDock(): boolean {
  return useSyncExternalStore(subscribeDock, () => window.matchMedia(DOCK_QUERY).matches)
}
