import { useRef, useState, type ReactNode } from 'react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import type { Vacancy, VacancyStatus } from '@crm/shared'
import { vacancySchema } from '@crm/shared'
import { ConfirmCard, Facts } from '@/components/recruiting/ConfirmCard'
import { api } from '@/lib/axios'
import { trackFeatureClick } from '@/lib/telemetry'
import { snackbar, undoToast } from '@/lib/undo-toast'
import { VacancyStatusPill } from './components/VacancyMarks'
import { getVacancyPublishGate } from './constants'
import { readVacancies, type VacancyWrites } from './use-vacancy-writes'

interface Question {
  kind: 'publish' | 'delete'
  vacancy: Vacancy
  /** The vacancy was changed since it was drawn: the card shows the new one and asks again. */
  changed?: boolean
}

/**
 * Publish, close, restore and delete, the same on the list and on the page of a vacancy. Close and
 * restore save at once with a real way back (the reverse transition); publish and delete ask first:
 * a published vacancy never returns to a draft, and a deleted one does not return at all.
 */
export function useVacancyActions(
  writes: VacancyWrites,
  onDeleted?: () => void,
): {
  publish: (vacancy: Vacancy) => void
  close: (vacancy: Vacancy) => void
  restore: (vacancy: Vacancy) => void
  remove: (vacancy: Vacancy) => void
  dialog: ReactNode
} {
  const { t } = useLingui()
  const [question, setQuestion] = useState<Question | null>(null)
  const [checking, setChecking] = useState(false)
  const isChecking = useRef(false)

  const setStatus = async (
    vacancy: Vacancy,
    status: VacancyStatus,
    { optimistic = true, held }: { optimistic?: boolean; held?: string } = {},
  ): Promise<Vacancy | null> => {
    const patch = () =>
      api
        .patch<unknown>(`/vacancies/${vacancy.id}`, { status })
        .then((r) => vacancySchema.parse(r.data))
    const result = await writes.send({
      id: vacancy.id,
      label: vacancy.title,
      // Runs only for a write that goes out, so an offline or a blocked press shows nothing.
      send: async () => {
        if (optimistic) {
          await writes.stopReading()
          writes.showStatus(vacancy.id, status)
        }
        return patch()
      },
      landed: async () =>
        (await readVacancies()).find((v) => v.id === vacancy.id)?.status === status,
      refused: t`Не вдалося змінити статус вакансії. Спробуйте ще раз.`,
      ...(held && { held }),
    })
    // Only a refusal is known to have changed nothing. Without an answer the new status stays under
    // the «unknown» notice, and its check reads the list again.
    if (result.kind === 'refused' && optimistic) writes.showStatus(vacancy.id, vacancy.status)
    if (result.kind !== 'saved') return null
    writes.put(result.data)
    return result.data
  }

  /**
   * The way back of a status, from the vacancy as the action left it. The API takes no version, so
   * the status is read right before the write: another one set meanwhile is not written over.
   */
  const undo = async (left: Vacancy, status: VacancyStatus) => {
    let current: Vacancy | undefined
    try {
      current = (await readVacancies()).find((v) => v.id === left.id)
    } catch {
      toast.error(t`Не вдалося перевірити вакансію. Нічого не надіслано.`)
      return
    }
    if (current?.status !== left.status) {
      toast.error(
        current
          ? t`Статус вакансії вже змінили. Нічого не надіслано.`
          : t`Вакансію вже видалено. Нічого не надіслано.`,
      )
      writes.refresh()
      return
    }
    await setStatus(current, status, {
      held: t`Попередня дія з цим записом ще не завершена. Спробуйте ще раз трохи пізніше.`,
    })
  }

  const close = async (vacancy: Vacancy) => {
    const saved = await setStatus(vacancy, 'CLOSED')
    if (!saved) return
    // The server refuses to publish without a salary range, so an old vacancy has no way back yet.
    if (!getVacancyPublishGate(saved).canPublish) snackbar({ message: msg`Вакансію закрито` })
    else {
      undoToast({
        message: msg`Вакансію закрито`,
        undo: () => undo(saved, 'PUBLISHED'),
      })
    }
  }

  const restore = async (vacancy: Vacancy) => {
    const saved = await setStatus(vacancy, 'PUBLISHED')
    if (!saved) return
    undoToast({
      message: msg`Вакансію відновлено`,
      undo: () => undo(saved, 'CLOSED'),
    })
  }

  /** What goes public is the text on the server, so it must still be the one on the screen. */
  const publish = async (vacancy: Vacancy) => {
    if (isChecking.current) return
    isChecking.current = true
    setChecking(true)
    let current: Vacancy | undefined
    try {
      current = (await readVacancies()).find((v) => v.id === vacancy.id)
    } catch {
      toast.error(t`Не вдалося перевірити вакансію. Нічого не надіслано.`)
      return
    } finally {
      isChecking.current = false
      setChecking(false)
    }
    if (!current) {
      writes.drop(vacancy.id)
      setQuestion(null)
      toast.error(t`Вакансію вже видалено.`)
      return
    }
    writes.put(current)
    if (current.status !== 'DRAFT') {
      setQuestion(null)
      toast.error(t`Статус вакансії вже змінили.`)
      return
    }
    if (current.updatedAt !== vacancy.updatedAt) {
      setQuestion((asked) => asked && { kind: 'publish', vacancy: current, changed: true })
      return
    }
    trackFeatureClick('vacancy-publish')
    const saved = await setStatus(current, 'PUBLISHED', { optimistic: false })
    setQuestion(null)
    if (saved) snackbar({ message: msg`Вакансію опубліковано` })
  }

  const remove = async (vacancy: Vacancy) => {
    trackFeatureClick('vacancy-delete')
    const result = await writes.send({
      id: vacancy.id,
      label: vacancy.title,
      send: () => api.delete(`/vacancies/${vacancy.id}`),
      landed: async () => !(await readVacancies()).some((v) => v.id === vacancy.id),
      refused: t`Не вдалося видалити вакансію. Спробуйте ще раз.`,
    })
    setQuestion(null)
    if (result.kind !== 'saved') return
    writes.drop(vacancy.id)
    snackbar({ message: msg`Вакансію видалено` })
    onDeleted?.()
  }

  const asked = question?.vacancy
  const pending = checking || (asked !== undefined && writes.of(asked.id).state === 'pending')

  const dialog = (
    <>
      <ConfirmCard
        open={question?.kind === 'publish'}
        title={<Trans>Опублікувати вакансію?</Trans>}
        description={
          <Trans>
            Вона з’явиться на сайті. Повернути її в чернетку не вийде, її можна лише закрити.
          </Trans>
        }
        act={<Trans>Опублікувати</Trans>}
        pending={pending}
        testId="vacancy-publish-confirm"
        onBack={() => setQuestion(null)}
        onAct={() => asked && void publish(asked)}
      >
        {question?.changed ? (
          <p role="alert" className="mb-2 rounded-lg bg-amber-500/10 px-3 py-2 text-sm">
            <Trans>Вакансію щойно змінили. Перевірте її текст, перш ніж публікувати.</Trans>
          </p>
        ) : null}
        {asked ? (
          <Facts
            rows={[
              { label: t`Вакансія`, value: asked.title },
              { label: t`Було`, value: <VacancyStatusPill status="DRAFT" /> },
              { label: t`Стане`, value: <VacancyStatusPill status="PUBLISHED" /> },
            ]}
          />
        ) : null}
      </ConfirmCard>
      <ConfirmCard
        open={question?.kind === 'delete'}
        title={<Trans>Видалити вакансію?</Trans>}
        description={<Trans>Вакансію буде видалено назавжди. Цю дію не можна скасувати.</Trans>}
        act={<Trans>Видалити</Trans>}
        destructive
        pending={pending}
        testId="vacancy-delete-dialog"
        actTestId={asked && `vacancy-delete-confirm-${asked.id}`}
        onBack={() => setQuestion(null)}
        onAct={() => asked && void remove(asked)}
      >
        {asked ? (
          <Facts
            rows={[
              { label: t`Вакансія`, value: asked.title },
              { label: t`Статус`, value: <VacancyStatusPill status={asked.status} /> },
              { label: t`Відгуків`, value: asked.applicationsCount },
            ]}
          />
        ) : null}
      </ConfirmCard>
    </>
  )

  return {
    publish: (vacancy) => setQuestion({ kind: 'publish', vacancy }),
    close: (vacancy) => void close(vacancy),
    restore: (vacancy) => void restore(vacancy),
    remove: (vacancy) => setQuestion({ kind: 'delete', vacancy }),
    dialog,
  }
}

export type VacancyActions = ReturnType<typeof useVacancyActions>
