import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  createJobSourceNoteSchema,
  jobSourceDetailSchema,
  resetJobSourceFailuresSchema,
  jobSourceOperationalListSchema,
  type JobSourceDetailDto,
  type JobSourceOperationalListDto,
} from '@crm/shared'
import { api } from '@/lib/axios'
import { hasNoAnswer } from '@/lib/axios-utils'

/**
 * Source-fetch-strategy U7 — the ADMIN source page.
 *
 * ADMIN-only server-side (`@Roles('ADMIN')` + a role check in the service body). The query key is
 * namespaced `['job-source-admin', …]` and is NOT in the persist allow-list (`__root.tsx`): this is
 * operational data about third-party feeds, with no business sitting in IndexedDB. Every response is
 * `.parse()`d — the run/event payload carries bounded third-party-derived samples.
 */

export const jobSourceHealthQueryKey = ['job-source-admin', 'health'] as const
export const jobSourceDetailQueryKey = (id: string) =>
  ['job-source-admin', 'detail', id] as const

/** Offline a read fails at once: a parked one shows a placeholder for ever. */
// Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
const FAILS_OFFLINE = { networkMode: 'always', refetchOnReconnect: true } as const

/** Every source with its current health state, freshness and cadence summary. */
export function useJobSourceHealth(enabled = true) {
  return useQuery<JobSourceOperationalListDto>({
    queryKey: jobSourceHealthQueryKey,
    queryFn: async () => {
      const res = await api.get<unknown>('/job-sourcing/admin/sources/health')
      return jobSourceOperationalListSchema.parse(res.data)
    },
    enabled,
    // Freshness is the point — a stale cached state shown as current would mislead an operator.
    staleTime: 0,
    ...FAILS_OFFLINE,
  })
}

/** One source's run timeline + health-event log. */
export function useJobSourceDetail(id: string | undefined, enabled = true) {
  return useQuery<JobSourceDetailDto>({
    queryKey: jobSourceDetailQueryKey(id ?? ''),
    queryFn: async () => {
      const res = await api.get<unknown>(`/job-sourcing/admin/sources/${id}`)
      return jobSourceDetailSchema.parse(res.data)
    },
    enabled: enabled && !!id,
    staleTime: 0,
    ...FAILS_OFFLINE,
  })
}

/**
 * Clear one source's failure cap (consecutive failures and cooldown) with a required reason, then
 * refresh the list and the timeline. The caller shows the feedback; the body is parsed first so a
 * bad reason never leaves the browser.
 */
export function useResetJobSourceFailures(id: string) {
  const queryClient = useQueryClient()
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: jobSourceHealthQueryKey }),
      queryClient.invalidateQueries({ queryKey: jobSourceDetailQueryKey(id) }),
    ])

  return useMutation<void, unknown, string>({
    // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
    networkMode: 'always',
    mutationFn: async (reason) => {
      const body = resetJobSourceFailuresSchema.parse({ reason })
      await api.post(`/job-sourcing/admin/sources/${id}/reset-failures`, body)
    },
    onSuccess: refresh,
    // No answer: the reset may have been written, so the page asks for the state as it is.
    onError: (error) => {
      if (hasNoAnswer(error)) void refresh()
    },
  })
}

/** Append an ADMIN note as an immutable NOTE health event, then refresh the timeline. */
export function useAddJobSourceNote(id: string) {
  const queryClient = useQueryClient()
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: jobSourceDetailQueryKey(id) })
  }

  // Feedback (success/error) is announced by the caller (the note form's toasts),
  // so this hook only performs the write and refreshes the timeline.
  return useMutation<void, unknown, string>({
    // Stryker disable next-line StringLiteral: the library only tells 'online' from any other value
    networkMode: 'always',
    mutationFn: async (note) => {
      // Validate before the request so a blank note never leaves the browser.
      const body = createJobSourceNoteSchema.parse({ note })
      await api.post(`/job-sourcing/admin/sources/${id}/notes`, body)
    },
    onSuccess: refresh,
    // No answer: the note may be there already, and a second one could not be deleted.
    onError: (error) => {
      if (hasNoAnswer(error)) refresh()
    },
  })
}
