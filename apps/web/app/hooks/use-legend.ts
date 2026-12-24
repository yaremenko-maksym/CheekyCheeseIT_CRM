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
import { getAxiosStatus, hasNoAnswer } from '@/lib/axios-utils'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { assertOnline, writeErrorMessage } from '@/lib/write-errors'

const REFUSED = 'refused'

export type LegendField = keyof UpsertLegendDto
export const LEGEND_FIELDS = Object.keys(upsertLegendSchema.shape) as LegendField[]
const valueOf = (legend: Partial<UpsertLegendDto> | null, field: LegendField) =>
  legend?.[field] ?? null

/** A form shows an absent field as an empty one. */
export const legendFormValues = (legend: Legend | null) =>
  Object.fromEntries(LEGEND_FIELDS.map((field) => [field, legend?.[field] ?? ''])) as Record<
    LegendField,
    string
  >

/** Somebody else wrote the same fields since the form was opened: nothing was sent. */
export class LegendChangedError extends Error {
  constructor(
    readonly now: Legend,
    readonly fields: LegendField[],
  ) {
    super()
  }
}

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

/**
 * The API takes the whole legend, so it is read again right before it is written: the fields the user
 * left alone go back as the server has them now, not as the cache had them. `from` is the legend the
 * form was filled from. A field changed on both sides is not written over, `LegendChangedError` tells.
 */
export function useUpsertLegend(projectId: string) {
  const qc = useQueryClient()
  const { t } = useLingui()
  return useOneAtATime(useMutation({
    networkMode: 'always',
    mutationFn: async ({ values, from }: { values: UpsertLegendDto; from: Legend | null }) => {
      const dto = upsertLegendSchema.parse(values)
      assertOnline()
      const now = await api
        .get<unknown>(`/projects/${projectId}/legend`)
        .then((r) => legendResponseSchema.parse(r.data))
        .catch((error: unknown) => {
          // Nothing was written yet, so the write is not in doubt.
          throw hasNoAnswer(error)
            ? new Error(t`Не вдалося звірити легенду з сервером. Нічого не надіслано.`)
            : error
        })
      const touched = LEGEND_FIELDS.filter((field) => valueOf(dto, field) !== valueOf(from, field))
      const clashes = touched.filter(
        (field) =>
          valueOf(now, field) !== valueOf(from, field) &&
          valueOf(now, field) !== valueOf(dto, field),
      )
      if (now && clashes.length > 0) throw new LegendChangedError(now, clashes)
      const body = Object.fromEntries(
        LEGEND_FIELDS.map((field) => [
          field,
          valueOf(now && !touched.includes(field) ? now : dto, field),
        ]),
      )
      return api
        .put<unknown>(`/projects/${projectId}/legend`, body)
        .then((r) => legendSchema.parse(r.data))
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['legend', projectId] })
      toast.success(t`Легенду збережено`)
    },
    onError: (e: Error) => {
      // It may be there all the same: the list read again shows it.
      void qc.invalidateQueries({ queryKey: ['legend', projectId] })
      // The form shows what was changed, beside the fields.
      if (!(e instanceof LegendChangedError))
        toast.error(writeErrorMessage(e, t`Не вдалося зберегти легенду. Спробуйте ще раз`))
    },
  }))
}

export function useAddLegendEntry(projectId: string) {
  const qc = useQueryClient()
  const { t } = useLingui()
  return useOneAtATime(useMutation({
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
  }))
}
