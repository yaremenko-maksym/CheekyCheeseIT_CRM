import { useQuery } from '@tanstack/react-query'
import type { UserProfileDto } from '@crm/shared'
import { api } from '@/lib/axios'

/**
 * The archived person who has `email`, once a request was refused because of it. Reads the list with
 * the archive (the «Усі» view shares it) and loads it when no view has yet.
 */
export function useArchivedHolder(email: string, enabled: boolean): UserProfileDto | null {
  const { data } = useQuery({
    queryKey: ['users-admin', { archived: 'all' }],
    queryFn: () => api.get<UserProfileDto[]>('/users?archived=all').then((r) => r.data),
    enabled,
  })
  if (!enabled) return null
  const wanted = email.trim().toLowerCase()
  return data?.find((user) => user.archivedAt && user.email.toLowerCase() === wanted) ?? null
}
