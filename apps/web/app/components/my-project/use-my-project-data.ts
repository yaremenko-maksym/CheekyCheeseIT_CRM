import { useQuery } from '@tanstack/react-query'
import {
  hrContactSchema,
  salaryMetaSchema,
  transactionSchema,
  type HrContactDto,
} from '@crm/shared'
import { api } from '@/lib/axios'
import { getAxiosStatus } from '@/lib/axios-utils'

/** The JUNIOR's own monthly salary and the day it was changed. */
export function useSalaryMeta() {
  return useQuery({
    queryKey: ['salary', 'meta'],
    queryFn: () =>
      api.get<unknown>('/users/me/salary-meta').then((r) => salaryMetaSchema.parse(r.data)),
    staleTime: 60_000,
  })
}

/** The last three salary payouts, the newest first. */
export function useSalaryPayouts() {
  return useQuery({
    queryKey: ['transactions', 'salary'],
    queryFn: () =>
      api.get<unknown>('/transactions', { params: { type: 'SALARY' } }).then((r) =>
        transactionSchema
          .array()
          .parse(r.data)
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
          .slice(0, 3),
      ),
    staleTime: 60_000,
  })
}

/** Null when the project has no HR, or the viewer may not know who it is. */
export function useHrContact(projectId: string) {
  return useQuery<HrContactDto | null>({
    queryKey: ['hr-contact', projectId],
    queryFn: () =>
      api
        .get<unknown>(`/projects/${projectId}/hr-contact`)
        .then((r) => hrContactSchema.parse(r.data))
        .catch((error: unknown) => {
          const status = getAxiosStatus(error)
          if (status === 403 || status === 404) return null
          throw error
        }),
    staleTime: 5 * 60_000,
  })
}
