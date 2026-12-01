import { useEffect } from 'react'
import { holdReload } from '@/lib/reload-guard'

/** Holds the service-worker reload while `active` (a dirty form, an upload in flight). */
export function useReloadGuard(active: boolean, reason: 'dirty-form' | 'upload'): void {
  useEffect(() => (active ? holdReload(reason) : undefined), [active, reason])
}
