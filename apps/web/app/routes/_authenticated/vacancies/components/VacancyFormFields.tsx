/**
 * The fields of the vacancy form (create and edit), in two steps: the vacancy itself, then the
 * translations and the Google-for-Jobs fields. Both steps stay mounted, so every validator runs on a
 * submit and nothing typed is lost on the way between them.
 *
 * No «Рівень» and no «Локація»: every position is a full-remote SENIOR role
 * (task-vacancies-form-simplify). A row with other values keeps them: an edit never sends the two.
 *
 * `form`/`field` are typed `AnyForm`/`AnyField` (all-`any` generics), the pattern of this codebase
 * for passing a `useForm()` instance across a component boundary.
 */
import { useEffect, useRef } from 'react'
import type { FieldApi, ReactFormExtendedApi } from '@tanstack/react-form'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { createVacancySchema } from '@crm/shared'
import { FormField } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import {
  DOMAIN_LABELS,
  DOMAIN_OPTIONS,
  EMPLOYMENT_TYPE_LABEL_MESSAGES,
  slugifyTitle,
  zodIssueRu,
} from '../constants'
import { VacancySalaryFields } from './VacancySalaryFields'
import { VacancySeoFields } from './VacancySeoFields'
import {
  VacancyTranslationFields,
  type VacancyTranslationFocusRequest,
} from './VacancyTranslationFields'

/* eslint-disable @typescript-eslint/no-explicit-any */
export type AnyField = FieldApi<
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any
>
export type AnyForm = ReactFormExtendedApi<
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any
>
/* eslint-enable @typescript-eslint/no-explicit-any */

const EMPLOYMENT_TYPE_OPTIONS = ['FULL_TIME', 'PART_TIME', 'CONTRACT'] as const

export type VacancyFormStep = 'main' | 'more'

// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
const STEP_ROW =
  // Stryker disable next-line StringLiteral: presentational classes; the look is checked in the browser by vacancies-screen.spec.ts
  'flex min-h-12 w-full items-center gap-2 rounded-[10px] text-left text-[15px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

export interface VacancyFormFieldsProps {
  form: AnyForm
  step: VacancyFormStep
  onStepChange: (step: VacancyFormStep) => void
  /** The vacancy is on the server: its address has links that lead to it. */
  stored: boolean
  /** Slug regenerates from title while true; user editing the slug directly flips it off. */
  slugAutoLinked: boolean
  onSlugAutoLinkedChange: (linked: boolean) => void
  /** Bumped by the parent when a submit found an error inside a translation tab, to open that tab. */
  focusRequest: VacancyTranslationFocusRequest | null
  /** Dot-path → message, from the last failed submit. */
  submitFieldErrors: Record<string, string> | null
  /** A field was edited: its message of the last submit is stale. */
  onFieldEdited: (path: string) => void
}

export function VacancyFormFields({
  form,
  step,
  onStepChange,
  stored,
  slugAutoLinked,
  onSlugAutoLinkedChange,
  focusRequest,
  submitFieldErrors,
  onFieldEdited,
}: VacancyFormFieldsProps) {
  const { t, i18n } = useLingui()
  const mainStep = useRef<HTMLDivElement>(null)
  const moreStep = useRef<HTMLDivElement>(null)
  // The pressed button is hidden with its step. A failed submit changes the step too, and takes the
  // focus to its error itself.
  const walked = useRef(false)
  const walk = (next: VacancyFormStep) => {
    walked.current = true
    onStepChange(next)
  }
  useEffect(() => {
    if (!walked.current) return
    walked.current = false
    const now = (step === 'main' ? mainStep : moreStep).current!
    now.focus({ preventScroll: true })
    now.scrollIntoView({ block: 'start' })
  }, [step])
  /** A list field reports the item («skills.2»); the message belongs to the field. */
  const errorOf = (path: string) =>
    Object.entries(submitFieldErrors ?? {}).find(
      ([key]) => key === path || key.startsWith(`${path}.`),
    )?.[1]
  const errorProps = (field: AnyField) => {
    const error =
      (field.state.meta.isTouched ? (field.state.meta.errors[0] as string) : undefined) ??
      errorOf(field.name)
    return error ? { error } : {}
  }

  return (
    <>
      <div
        ref={mainStep}
        role="group"
        aria-label={t`Вакансія`}
        tabIndex={-1}
        hidden={step !== 'main'}
        data-testid="vacancy-form-step-main"
        className="space-y-3 outline-none"
      >
        <form.Field
          name="title"
          validators={{
            onBlur: ({ value }: { value: string }) => {
              const r = createVacancySchema.shape.title.safeParse(value.trim())
              return r.success ? undefined : zodIssueRu(r.error.issues[0])
            },
          }}
        >
          {(field: AnyField) => (
            <FormField label={<Trans>Назва</Trans>} required {...errorProps(field)}>
              {/* A long title is read whole: the field grows with it (at most 120 characters)
                  and never scrolls, so no line is cut. It holds one line of text. */}
              <Textarea
                rows={1}
                value={field.state.value}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) e.preventDefault()
                }}
                onChange={(e) => {
                  const next = e.target.value.replace(/\s*\n\s*/g, ' ')
                  field.handleChange(next)
                  onFieldEdited('title')
                  if (slugAutoLinked) {
                    form.setFieldValue('slug', slugifyTitle(next))
                    onFieldEdited('slug')
                  }
                }}
                onBlur={field.handleBlur}
                placeholder={t`Наприклад, Senior Go Engineer`}
                data-testid="vacancy-form-title"
                // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
                className="field-sizing-content min-h-12 py-[11px] leading-6"
              />
            </FormField>
          )}
        </form.Field>

        <form.Field
          name="slug"
          validators={{
            onBlur: ({ value }: { value: string }) => {
              const r = createVacancySchema.shape.slug.safeParse(value.trim())
              return r.success
                ? undefined
                : zodIssueRu(r.error.issues[0], t`Малі латинські літери, цифри та дефіс`)
            },
          }}
        >
          {(field: AnyField) => (
            <FormField
              label={<Trans>Адреса на сайті після /careers/</Trans>}
              hint={
                stored ? (
                  <Trans>Якщо змінити адресу, старі посилання на вакансію не працюватимуть.</Trans>
                ) : slugifyTitle(String(form.state.values.title)) ? (
                  <Trans>Складається з назви, можна змінити.</Trans>
                ) : (
                  <Trans>Латиниця, цифри, дефіс.</Trans>
                )
              }
              required
              {...errorProps(field)}
            >
              <Input
                value={field.state.value}
                onChange={(e) => {
                  onSlugAutoLinkedChange(false)
                  field.handleChange(e.target.value)
                  onFieldEdited('slug')
                }}
                onBlur={field.handleBlur}
                placeholder="senior-go-engineer"
                data-testid="vacancy-form-slug"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                className="font-mono"
              />
            </FormField>
          )}
        </form.Field>

        <form.Field name="domain">
          {(field: AnyField) => (
            <Select value={field.state.value} onValueChange={(v) => field.handleChange(v)}>
              <FormField label={<Trans>Напрям</Trans>}>
                <SelectTrigger data-testid="vacancy-form-domain">
                  <SelectValue />
                </SelectTrigger>
              </FormField>
              <SelectContent>
                {DOMAIN_OPTIONS.map((d) => (
                  <SelectItem key={d} value={d}>
                    {DOMAIN_LABELS[d]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </form.Field>

        <form.Field name="employmentType">
          {(field: AnyField) => (
            <Select value={field.state.value} onValueChange={(v) => field.handleChange(v)}>
              <FormField label={<Trans>Зайнятість</Trans>}>
                <SelectTrigger data-testid="vacancy-form-employment-type">
                  <SelectValue />
                </SelectTrigger>
              </FormField>
              <SelectContent>
                {EMPLOYMENT_TYPE_OPTIONS.map((option) => (
                  <SelectItem key={option} value={option}>
                    {i18n._(EMPLOYMENT_TYPE_LABEL_MESSAGES[option])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </form.Field>

        <VacancySalaryFields form={form} errorOf={errorOf} onFieldEdited={onFieldEdited} />

        <form.Field
          name="descriptionMd"
          validators={{
            onBlur: ({ value }: { value: string }) => {
              const r = createVacancySchema.shape.descriptionMd.safeParse(value)
              return r.success ? undefined : zodIssueRu(r.error.issues[0])
            },
          }}
        >
          {(field: AnyField) => (
            <FormField
              label={<Trans>Опис</Trans>}
              hint={<Trans>Підтримує Markdown</Trans>}
              required
              {...errorProps(field)}
            >
              <Textarea
                value={field.state.value}
                onChange={(e) => {
                  field.handleChange(e.target.value)
                  onFieldEdited('descriptionMd')
                }}
                onBlur={field.handleBlur}
                rows={10}
                data-testid="vacancy-form-description"
              />
            </FormField>
          )}
        </form.Field>

        <button
          type="button"
          onClick={() => walk('more')}
          data-testid="vacancy-form-more"
          className={STEP_ROW}
        >
          <span className="flex-1">
            <Trans>Переклади та SEO</Trans>
          </span>
          <ChevronRight aria-hidden className="size-5 text-muted-foreground" />
        </button>
      </div>

      <div
        ref={moreStep}
        role="group"
        aria-label={t`Переклади та SEO`}
        tabIndex={-1}
        hidden={step !== 'more'}
        data-testid="vacancy-form-step-more"
        className="space-y-6 outline-none"
      >
        <button
          type="button"
          onClick={() => walk('main')}
          data-testid="vacancy-form-back"
          className={STEP_ROW}
        >
          <ChevronLeft aria-hidden className="size-5 text-muted-foreground" />
          <Trans>Назад до вакансії</Trans>
        </button>
        <VacancyTranslationFields
          form={form}
          focusRequest={focusRequest}
          submitFieldErrors={submitFieldErrors}
          onFieldEdited={onFieldEdited}
        />
        <VacancySeoFields form={form} errorOf={errorOf} onFieldEdited={onFieldEdited} />
      </div>
    </>
  )
}
