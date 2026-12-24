import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useLingui } from '@lingui/react/macro'
import {
  addLegendEntrySchema,
  legendResponseSchema,
  legendSchema,
  upsertLegendSchema,
  type AddLegendEntryDto,
  type Legend,
  type UpsertLegendDto,
} from '@crm/shared'
import { api } from '@/lib/axios'
import { getAxiosStatus } from '@/lib/axios-utils'
import { assertOnline, writeErrorMessage } from '@/lib/write-errors'

const REFUSED = 'refused'

/**
 * Fetch the legend for a project.
 *
 * - 200 + null body → no legend yet → returns null (not an error; server-contract change)
 * - 404 → kept as fallback (real project-not-found still returns 404 on network errors)
 * - 403 → viewer lacks access (subject excluded etc.) → returns null silently
 *
 * `refused` tells the last two from "no legend yet": only the latter may offer a new one.
 */
export function useLegend(projectId: string | undefined, enabled = true) {
  const query = useQuery<Legend | null | typeof REFUSED>({
    queryKey: ['legend', projectId],
    queryFn: async () => {
      try {
        const res = await api.get<unknown>(`/projects/${projectId}/legend`)
        // legendResponseSchema is legendSchema.nullable() — handles both Legend and null
        return legendResponseSchema.parse(res.data)
      } catch (err: unknown) {
        // 404 = project not found (real 404 from loadProject) — treat as null
        // 403 = no permission (subject excluded) — silent
        if (getAxiosStatus(err) === 404 || getAxiosStatus(err) === 403) return REFUSED
        throw err
      }
    },
    enabled: enabled && !!projectId,
    staleTime: 30_000,
    retry: (failureCount, error: unknown) => {
      const status = getAxiosStatus(error)
      if (status === 403 || status === 404 || status === 400) return false
      return failureCount < 2
    },
  })
  const refused = query.data === REFUSED
  return { ...query, refused, data: query.data === REFUSED ? null : query.data }
}

export function useUpsertLegend(projectId: string) {
  const qc = useQueryClient()
  const { t } = useLingui()
  return useMutation({
    networkMode: 'always',
    mutationFn: async (data: UpsertLegendDto) => {
      const dto = upsertLegendSchema.parse(data)
      assertOnline()
      return api
        .put<unknown>(`/projects/${projectId}/legend`, dto)
        .then((r) => legendSchema.parse(r.data))
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['legend', projectId] })
      toast.success(t`Легенду збережено`)
    },
    onError: (e: Error) => {
      // It may be there all the same: the list read again shows it.
      void qc.invalidateQueries({ queryKey: ['legend', projectId] })
      toast.error(writeErrorMessage(e, t`Не вдалося зберегти легенду. Спробуйте ще раз`))
    },
  })
}

export function useAddLegendEntry(projectId: string) {
  const qc = useQueryClient()
  const { t } = useLingui()
  return useMutation({
    networkMode: 'always',
    mutationFn: async (data: AddLegendEntryDto) => {
      const dto = addLegendEntrySchema.parse(data)
      assertOnline()
      return api
        .post<unknown>(`/projects/${projectId}/legend/entries`, dto)
        .then((r) => legendSchema.parse(r.data))
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['legend', projectId] })
      toast.success(t`Запис додано`)
    },
    onError: (e: Error) => {
      // It may be there all the same: the list read again shows it.
      void qc.invalidateQueries({ queryKey: ['legend', projectId] })
      toast.error(writeErrorMessage(e, t`Не вдалося додати запис. Спробуйте ще раз`))
    },
  })
}
