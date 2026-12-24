import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import type { VacancyApplication, VacancyApplicationStatus } from '@crm/shared'
import { formatDate } from '@crm/shared'
import { ConfirmCard, Facts } from '@/components/recruiting/ConfirmCard'
import { useObjectWriter } from '@/hooks/use-object-writer'
import { applicationsQueryKey, VACANCIES_QUERY_KEY } from '@/hooks/use-vacancies'
import { api } from '@/lib/axios'
import { useLocale } from '@/lib/i18n'
import { snackbar, undoToast } from '@/lib/undo-toast'

/**
 * The status and the removal of the applications of one vacancy. A status saves at once and has a
 * real way back; a removal erases the resume file too, so it asks first.
 */
export function useApplicationActions(vacancyId: string) {
  const { t } = useLingui()
  const locale = useLocale()
  const queryClient = useQueryClient()
  const key = applicationsQueryKey(vacancyId)
  const url = `/vacancies/${vacancyId}/applications`
  const [question, setQuestion] = useState<VacancyApplication | null>(null)
  /** The status each application is being given: shown at once, dropped with the answer. */
  const [targets, setTargets] = useState<Record<string, VacancyApplicationStatus | undefined>>({})

  const writer = useObjectWriter(`application ${vacancyId}`, () => {
    void queryClient.invalidateQueries({ queryKey: key, exact: true })
    // The vacancy carries the count of its applications.
    void queryClient.invalidateQueries({ queryKey: VACANCIES_QUERY_KEY, exact: true })
  })
  const cached = () => queryClient.getQueryData<VacancyApplication[]>(key)
  const update = (change: (old: VacancyApplication[]) => VacancyApplication[]) =>
    queryClient.setQueryData<VacancyApplication[]>(key, (old) => old && change(old))
  const read = () => api.get<VacancyApplication[]>(url).then((r) => r.data)

  const save = async (application: VacancyApplication, status: VacancyApplicationStatus) => {
    const { id } = application
    // A press on an object whose last write is not over changes nothing, not even the picture.
    if (writer.of(id).blocked) return false
    setTargets((old) => ({ ...old, [id]: status }))
    const result = await writer.send({
      id,
      label: application.fullName,
      send: () => api.patch<VacancyApplication>(`${url}/${id}`, { status }).then((r) => r.data),
      landed: async () => (await read()).find((a) => a.id === id)?.status === status,
      refused: t`Не вдалося змінити статус відгуку. Спробуйте ще раз.`,
    })
    if (result.kind === 'saved') {
      update((old) => old.map((a) => (a.id === id ? result.data : a)))
    }
    setTargets((old) => ({ ...old, [id]: undefined }))
    return result.kind === 'saved'
  }

  const setStatus = async (application: VacancyApplication, status: VacancyApplicationStatus) => {
    const { id, status: before } = application
    if (status === before || !(await save(application, status))) return
    undoToast({
      message: msg`Статус відгуку змінено`,
      undo: async () => {
        const now = cached()?.find((a) => a.id === id)
        if (now?.status === status) await save(now, before)
        else toast.error(t`Статус відгуку вже змінили.`)
      },
    })
  }

  const remove = async ({ id, fullName }: VacancyApplication) => {
    const result = await writer.send({
      id,
      label: fullName,
      send: () => api.delete(`${url}/${id}`),
      landed: async () => !(await read()).some((a) => a.id === id),
      refused: t`Не вдалося видалити відгук. Спробуйте ще раз.`,
    })
    setQuestion(null)
    if (result.kind !== 'saved') return
    update((old) => old.filter((a) => a.id !== id))
    snackbar({ message: msg`Відгук видалено` })
  }

  const hasFile = question?.resumeSizeBytes !== null
  const dialog = (
    <ConfirmCard
      open={question !== null}
      title={<Trans>Видалити відгук?</Trans>}
      description={
        hasFile ? (
          <Trans>Відгук і файл резюме буде видалено назавжди. Цю дію не можна скасувати.</Trans>
        ) : (
          <Trans>Відгук буде видалено назавжди. Цю дію не можна скасувати.</Trans>
        )
      }
      act={<Trans>Видалити</Trans>}
      destructive
      pending={question !== null && writer.of(question.id).state === 'pending'}
      testId="candidate-delete-dialog"
      actTestId={question ? `candidate-delete-confirm-${question.id}` : undefined}
      onBack={() => setQuestion(null)}
      onAct={() => question && void remove(question)}
    >
      {question ? (
        <Facts
          rows={[
            { label: t`Кандидат`, value: question.fullName },
            { label: t`Отримано`, value: formatDate(question.createdAt, locale, 'short') },
            { label: t`Резюме`, value: hasFile ? 'PDF' : t`Видалено` },
          ]}
        />
      ) : null}
    </ConfirmCard>
  )

  return {
    of: writer.of,
    unanswered: writer.unanswered,
    /** What the screen shows: the status on its way, else the one the server gave. */
    statusOf: ({ id, status }: VacancyApplication) => targets[id] ?? status,
    setStatus: (application: VacancyApplication, status: VacancyApplicationStatus) =>
      void setStatus(application, status),
    remove: setQuestion,
    dialog,
  }
}

export type ApplicationActions = ReturnType<typeof useApplicationActions>
