import { useQuery, type QueryClient } from '@tanstack/react-query'
import type { BoardSeniorDto } from '@crm/shared'
import { api } from '@/lib/axios'
import { getApiErrorCode } from '@/lib/axios-utils'

export const BOARD_SENIORS_QUERY_KEY = ['interviews', 'seniors'] as const

/**
 * Board selector data source — `GET /interviews/seniors`
 * (task-hr-drop-team-senior-board).
 *
 * Replaces the OLD client-side derivation the `/interviews` selector used:
 * `GET /users` (queryKey ['users']) intersected in JS with `GET /teams`
 * (queryKey ['teams']) for HR. That intersection silently diverged from the
 * server's own access gate — `TeamsService.findAll` filters out DROP-type
 * teams for an HR caller (a separate, unrelated decision about the
 * team-LIST page), so an HR whose only shared team with a senior was a
 * drop-team lost that senior from the selector, even though
 * `GET /interviews?seniorId=<id>` would have opened the board just fine.
 * `GET /interviews/seniors` is backed by `InterviewsService
 * .getAccessibleSeniorIds` for HR — the SAME function that gates
 * `GET /interviews` — so the selector and the list endpoint can never
 * disagree again.
 *
 * `enabled` is the caller's role gate (ADMIN/HR see the selector; SENIOR
 * doesn't need it — the backend would answer with just themselves, but the
 * page never renders a `<select>` for SENIOR in the first place).
 *
 * The create-project form offers the same seniors: `POST /projects` refuses the others. It passes a
 * `staleTime` of 0, so that each opening of the form sees a team change made meanwhile.
 */
export function useBoardSeniors(enabled: boolean, staleTime = 5 * 60_000) {
  return useQuery<BoardSeniorDto[]>({
    queryKey: BOARD_SENIORS_QUERY_KEY,
    queryFn: () => api.get<BoardSeniorDto[]>('/interviews/seniors').then((r) => r.data),
    enabled,
    staleTime,
  })
}

/**
 * A write on one card changes two boards, its senior's and «усі», each with its own cache entry. The open
 * one is refetched, the others go stale. The selector's list shares the prefix and is left alone.
 */
export function invalidateBoards(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({
    queryKey: ['interviews'],
    predicate: ({ queryKey }) => queryKey[1] !== BOARD_SENIORS_QUERY_KEY[1],
  })
}

/**
 * S4 (PR #1593): a MANAGER's write refused with `MANAGER_USER_NOT_EXCLUSIVE` means the senior was
 * shared since the selector loaded, so its cached `canWrite` is stale: refetch the selector.
 */
export function refreshBoardSeniorsOnNotExclusive(queryClient: QueryClient, error: unknown): void {
  if (getApiErrorCode(error) === 'MANAGER_USER_NOT_EXCLUSIVE')
    void queryClient.invalidateQueries({ queryKey: BOARD_SENIORS_QUERY_KEY })
}
