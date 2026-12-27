import { useAuth } from '@/context/auth'

export function useViewer() {
  const { user } = useAuth()
  return { id: user?.id, role: user?.role }
}
