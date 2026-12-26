import { useQuery } from '@tanstack/react-query'
import type { ProjectDto } from '@crm/shared'
import { api } from '@/lib/axios'

/**
 * Stable query-key for the JUNIOR-facing projects list.
 *
 * Namespaced as `['junior', 'projects']` (NOT the shared `['projects']`):
 *  1. Avoids cache collision with the ADMIN/SENIOR `['projects']` list —
 *     a non-junior list would otherwise overwrite / be read by the hub,
 *     leaking unmasked rows or stale shapes.
 *  2. Keeps junior project data OFF disk — `'junior'` is NOT in the
 *     `PERSISTED_KEY_PREFIXES` allow-list in __root.tsx, so masked junior
 *     data is never written to IndexedDB.
 *
 * IMPORTANT: Do NOT add `'junior'` to the persist allow-list in __root.tsx.
 */
export const JUNIOR_PROJECTS_QUERY_KEY = ['junior', 'projects'] as const

/**
 * JUNIOR-facing hook for fetching the current user's projects.
 *
 * Used on both /project (hub) and /legend to derive activeProject.
 * See query-key comment above for persist-isolation rationale.
 *
 * `wanted` is the project of the address: a list from before that does not know it is read again.
 */
export function useJuniorProjects(wanted?: string) {
  return useQuery<ProjectDto[]>({
    queryKey: JUNIOR_PROJECTS_QUERY_KEY,
    queryFn: () => api.get<ProjectDto[]>('/projects').then((r) => r.data),
    staleTime: 5 * 60_000,
    refetchOnMount: ({ state }) =>
      // Stryker disable next-line OptionalChaining: without a list react-query loads it and does not ask here
      wanted === undefined || state.data?.some((p) => p.id === wanted) ? true : 'always',
  })
}
