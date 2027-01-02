import { useEffect, useRef, useState } from 'react'
import { useForm, useStore } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import type { UpdateVacancy, Vacancy, VacancyTranslationLocale } from '@crm/shared'
import { createVacancySchema, updateVacancySchema, vacancySchema } from '@crm/shared'
import { FormPanel } from '@/components/recruiting/FormPanel'
import { Button } from '@/components/ui/button'
import { VACANCIES_QUERY_KEY } from '@/hooks/use-vacancies'
import { api } from '@/lib/axios'
import { focusFirstInvalid } from '@/lib/focus-first-invalid'
import { useFormAbandonTracking } from '@/lib/telemetry'
import { snackbar } from '@/lib/undo-toast'
import {
  buildVacancyDto,
  emptyVacancyFormValues,
  VACANCY_LANGUAGE_MESSAGES,
  valuesFromVacancy,
  type VacancyFormValues,
  type VacancyTranslationFocusRequest,
} from '../constants'
import { NEW_VACANCY, readVacancies, type VacancyWrites } from '../use-vacancy-writes'
import {
  editLanded,
  localeOfError,
  planVacancyEdit,
  rebaseValues,
  vacancySubmitErrors,
  type VacancyUnit,
} from '../vacancy-edit'
import { VacancyFormFields, type VacancyFormStep } from './VacancyFormFields'

const MAIN_FIELDS = ['title', 'slug', 'salaryMin', 'salaryMax', 'descriptionMd'] as const

const UNIT_LABELS = {
  title: msg`Назва`,
  slug: msg`Адреса на сайті`,
  descriptionMd: msg`Опис`,
  domain: msg`Напрям`,
  employmentType: msg`Зайнятість`,
  salary: msg`Зарплата`,
  skills: msg`Навички`,
  experienceMonths: msg`Необхідний досвід`,
  qualifications: msg`Кваліфікація`,
  responsibilities: msg`Обов’язки`,
  jobBenefits: msg`Бенефіти`,
  workHours: msg`Робочі години`,
} satisfies Record<Exclude<VacancyUnit, `translations.${string}`>, MessageDescriptor>

const seed = (vacancy: Vacancy | null): VacancyFormValues =>
  vacancy ? valuesFromVacancy(vacancy) : emptyVacancyFormValues()

interface Conflict {
  from: Vacancy
  current: Vacancy
  units: VacancyUnit[]
}

interface VacancySheetProps {
  /** `null` creates a vacancy. The caller gives every opening its own `key`. */
  vacancy: Vacancy | null
  open: boolean
  writes: VacancyWrites
  onClose: () => void
  onDirtyChange: (dirty: boolean) => void
}

/** The form of a vacancy: a new draft, or an edit that sends only what was changed. */
export function VacancySheet({ vacancy, open, writes, onClose, onDirtyChange }: VacancySheetProps) {
  const { t, i18n } = useLingui()
  const queryClient = useQueryClient()
  /** The vacancy the form was filled from: what «changed» is measured against. */
  const [base, setBase] = useState(vacancy)
  const [conflict, setConflict] = useState<Conflict | null>(null)
  const [step, setStep] = useState<VacancyFormStep>('main')
  // A stored address never follows the title: the page of the vacancy would move.
  const [slugAutoLinked, setSlugAutoLinked] = useState(vacancy === null)
  const [focusRequest, setFocusRequest] = useState<VacancyTranslationFocusRequest | null>(null)
  const [submitErrors, setSubmitErrors] = useState<Record<string, string> | null>(null)
  const [reading, setReading] = useState(false)
  const submitButton = useRef<HTMLButtonElement>(null)
  const conflictNotice = useRef<HTMLDivElement>(null)
  /** False once the form is closed or gone: a text discarded during the read is not sent. */
  const shown = useRef(open)
  useEffect(() => {
    shown.current = open
    return () => {
      shown.current = false
    }
  }, [open])

  // It is drawn above the fields, and the button that led to it is under them.
  useEffect(() => {
    if (conflict) conflictNotice.current!.focus()
  }, [conflict])

  const form = useForm({
    defaultValues: seed(vacancy),
    validators: {
      // Only whether there is one matters here; `onSubmitInvalid` shows the errors at the fields.
      onSubmit: ({ value }) => (vacancySubmitErrors(value, base) ? 'invalid' : undefined),
    },
    onSubmitInvalid: ({ value, formApi }) => {
      const errors = vacancySubmitErrors(value, base) ?? {}
      setSubmitErrors(errors)
      const inMain = MAIN_FIELDS.some(
        (name) => errors[name] || formApi.getFieldMeta(name)!.errors.length,
      )
      setStep(inMain ? 'main' : 'more')
      const locale = localeOfError(errors)
      if (locale) setFocusRequest({ locale, nonce: Date.now() })
      // One message, however often it is pressed.
      toast.error(t`Перевірте поля форми. Є помилки.`, { id: 'vacancy-form-invalid' })
      // In the next frame: the errors and the step of this submit are not rendered yet.
      requestAnimationFrame(() =>
        focusFirstInvalid(document.querySelector('[data-testid="vacancy-sheet"]')),
      )
    },
    onSubmit: ({ value }) => save(value),
  })

  const baseline = JSON.stringify(seed(base))
  const isDirty = useStore(form.store, (s) => JSON.stringify(s.values) !== baseline)
  const { markSubmitted } = useFormAbandonTracking('vacancy', { open, isDirty })
  const dirty = open && isDirty
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange])

  const done = (saved: Vacancy, message: MessageDescriptor) => {
    writes.put(saved)
    snackbar({ message })
    markSubmitted()
    onClose()
  }

  const create = async (values: VacancyFormValues) => {
    const dto = buildVacancyDto(values)
    // Before the write: a body that does not parse never went out, so it is not «no answer».
    const body = createVacancySchema.parse(dto)
    const known = new Set(
      queryClient.getQueryData<Vacancy[]>(VACANCIES_QUERY_KEY)?.map((v) => v.id),
    )
    const result = await writes.send({
      id: NEW_VACANCY,
      label: dto.title,
      send: () => api.post<unknown>('/vacancies', body).then((r) => vacancySchema.parse(r.data)),
      landed: async () =>
        (await readVacancies()).some((v) => !known.has(v.id) && editLanded(dto, v)),
      refused: t`Не вдалося створити вакансію. Спробуйте ще раз.`,
    })
    if (result.kind === 'saved') done(result.data, msg`Чернетку створено`)
  }

  const sendEdit = async (id: string, label: string, dto: UpdateVacancy) => {
    const body = updateVacancySchema.parse(dto)
    const result = await writes.send({
      id,
      label,
      send: () =>
        api.patch<unknown>(`/vacancies/${id}`, body).then((r) => vacancySchema.parse(r.data)),
      landed: async () => {
        const now = (await readVacancies()).find((v) => v.id === id)
        return now !== undefined && editLanded(dto, now)
      },
      refused: t`Не вдалося оновити вакансію. Спробуйте ще раз.`,
    })
    if (result.kind === 'saved') done(result.data, msg`Вакансію оновлено`)
  }

  const edit = async (values: VacancyFormValues, from: Vacancy) => {
    if (Object.keys(planVacancyEdit(values, from, from).dto).length === 0) {
      onClose()
      return
    }
    // The API takes no version, so the newest text is read right before the write.
    let current: Vacancy | undefined
    setReading(true)
    try {
      current = (await readVacancies()).find((v) => v.id === from.id)
    } catch {
      if (shown.current) toast.error(t`Не вдалося перевірити вакансію. Нічого не надіслано.`)
      return
    } finally {
      setReading(false)
    }
    if (!shown.current) return
    if (!current) {
      toast.error(t`Вакансію вже видалено. Нічого не надіслано.`)
      return
    }
    const { dto, conflicts } = planVacancyEdit(values, from, current)
    if (conflicts.length > 0) {
      setConflict({ from, current, units: conflicts })
      return
    }
    await sendEdit(from.id, current.title, dto)
  }

  const save = (values: VacancyFormValues, from = base) =>
    from ? edit(values, from) : create(values)

  const resolveConflict = ({ from, current }: Conflict, keepMine: boolean) => {
    const values = rebaseValues(form.state.values, from, current, keepMine)
    // The defaults stay: `useForm` would put its own back over new ones on the next render.
    form.reset(values, { keepDefaultValues: true })
    setBase(current)
    setConflict(null)
    // The pressed button goes with the notice.
    submitButton.current!.focus()
    if (keepMine) void save(values, current)
  }

  const onFieldEdited = (path: string) =>
    setSubmitErrors(
      (old) =>
        old &&
        Object.fromEntries(
          Object.entries(old).filter(([key]) => key !== path && !key.startsWith(`${path}.`)),
        ),
    )

  const unitLabel = (unit: VacancyUnit) => {
    if (!unit.startsWith('translations.')) {
      return i18n._(UNIT_LABELS[unit as keyof typeof UNIT_LABELS])
    }
    const locale = unit.slice('translations.'.length) as VacancyTranslationLocale
    const language = i18n._(VACANCY_LANGUAGE_MESSAGES[locale])
    return t`Переклад: ${language}`
  }

  const writer = writes.of(vacancy?.id ?? NEW_VACANCY)
  return (
    <FormPanel
      open={open}
      title={vacancy ? <Trans>Редагування</Trans> : <Trans>Нова вакансія</Trans>}
      description={
        vacancy ? <Trans>Редагування вакансії</Trans> : <Trans>Створення нової вакансії</Trans>
      }
      dirty={isDirty}
      writer={reading ? { ...writer, state: 'pending', blocked: true } : writer}
      submitLabel={vacancy ? t`Зберегти` : t`Створити чернетку`}
      submitRef={submitButton}
      submitTrack={vacancy ? undefined : 'vacancy-create'}
      onSubmit={() => void form.handleSubmit()}
      onClose={onClose}
      onSettled={(result) => {
        if (result !== 'saved') return
        markSubmitted()
        onClose()
      }}
      testId="vacancy-sheet"
    >
      {conflict ? (
        <div
          ref={conflictNotice}
          role="alert"
          tabIndex={-1}
          data-testid="vacancy-conflict"
          className="space-y-3 outline-none rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-[15px] leading-5"
        >
          <p>
            <Trans>Поки ви редагували, вакансію змінили. Відрізняється:</Trans>{' '}
            <span className="font-semibold">{conflict.units.map(unitLabel).join(', ')}</span>
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => resolveConflict(conflict, true)}
              data-testid="vacancy-conflict-mine"
            >
              <Trans>Зберегти мої зміни</Trans>
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => resolveConflict(conflict, false)}
              data-testid="vacancy-conflict-theirs"
            >
              <Trans>Взяти нову версію</Trans>
            </Button>
          </div>
        </div>
      ) : null}
      <VacancyFormFields
        form={form}
        step={step}
        onStepChange={setStep}
        stored={vacancy !== null}
        slugAutoLinked={slugAutoLinked}
        onSlugAutoLinkedChange={setSlugAutoLinked}
        focusRequest={focusRequest}
        submitFieldErrors={submitErrors}
        onFieldEdited={onFieldEdited}
      />
    </FormPanel>
  )
}
