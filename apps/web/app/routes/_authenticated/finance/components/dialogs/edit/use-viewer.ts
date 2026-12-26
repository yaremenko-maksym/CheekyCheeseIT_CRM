import { useAuth } from '@/context/auth'
import type { Viewer } from '../../../list-view'

export function useViewer(): Viewer {
  const { user } = useAuth()
  return { id: user?.id, role: user?.role }
}
