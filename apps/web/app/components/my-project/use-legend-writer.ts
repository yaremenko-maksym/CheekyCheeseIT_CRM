import { useQueryClient } from '@tanstack/react-query'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import type { AddLegendEntryDto, Legend } from '@crm/shared'
import {
  LEGEND_FIELDS,
  LegendChangedError,
  legendWithEntry,
  legendWithWrite,
  postLegendEntry,
  putLegend,
  type LegendWrite,
} from '@/hooks/use-legend'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { snackbar, undoToast } from '@/lib/undo-toast'
import { useProjectWriter } from '@/routes/_authenticated/projects/use-project-writer'

/** The writes of a legend, on top of the one-write-at-a-time rules of its project. */
export function useLegendWriter(projectId: string) {
  const { t } = useLingui()
  const writer = useProjectWriter(projectId)
  const queryClient = useQueryClient()
  const queryKey = ['legend', projectId]

  /** The answer is on the screen at once; the read after it brings what the answer leaves out. */
  const keep = (now: Legend | null) => {
    if (now) queryClient.setQueryData(queryKey, now)
    void queryClient.invalidateQueries({ queryKey })
    return now !== null
  }

  const save = async (write: LegendWrite, changed: string | null = null) => {
    const result = await writer.send(
      (leaves) => putLegend(projectId, write, leaves),
      () => legendWithWrite(projectId, write).then(keep),
      (error) =>
        error instanceof LegendChangedError
          ? changed
          : getApiErrorMessage(error, t`Не вдалося зберегти легенду. Спробуйте ще раз`),
    )
    if (result.kind === 'saved') keep(result.data)
    else if (result.kind === 'refused') keep(null)
    return result
  }

  /** Puts back what the save replaced, unless somebody has changed it since. */
  const undo = async (now: Legend, { values, from }: LegendWrite) => {
    const before = Object.fromEntries(
      LEGEND_FIELDS.map((field) => [
        field,
        (values[field] ?? null) === (from?.[field] ?? null) ? now[field] : from?.[field],
      ]),
    ) as LegendWrite['values']
    const result = await save(
      { values: before, from: now },
      t`Не скасовано: ці поля вже змінив хтось інший.`,
    )
    if (result.kind === 'blocked') toast.error(t`Не скасовано: ще триває інший запис.`)
  }

  return {
    writer,
    save,
    /** Says that a save is done. The first one replaced nothing, so there is nothing to put back. */
    announce: (kind: 'persona' | 'cover', now: Legend, write: LegendWrite) => {
      const message = kind === 'persona' ? msg`Персону збережено` : msg`Кавер-сторі збережено`
      if (write.from) undoToast({ message, undo: () => undo(now, write) })
      else snackbar({ message })
    },
    addEntry: async (entry: AddLegendEntryDto, before: Legend | null) => {
      const result = await writer.send(
        () => postLegendEntry(projectId, entry),
        () => legendWithEntry(projectId, entry, before).then(keep),
        t`Не вдалося додати запис. Спробуйте ще раз`,
      )
      if (result.kind === 'saved') {
        keep(result.data)
        snackbar({ message: msg`Запис додано` })
      } else if (result.kind === 'refused') keep(null)
      return result
    },
    /** The legend a check has just found, as `keep` left it. */
    found: () => queryClient.getQueryData<Legend>(queryKey),
  }
}
