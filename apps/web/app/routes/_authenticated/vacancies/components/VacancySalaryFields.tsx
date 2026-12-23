/**
 * VacancySalaryFields — task-vacancy-salary-range (owner decision 2026-07-31:
 * Google Search Console flagged every vacancy's structured data as missing
 * `baseSalary` and was substituting its own market estimate — a public
 * salary range is now MANDATORY on every vacancy). Unlike `VacancySeoFields`
 * (optional Google-for-Jobs enrichment), these 4 fields are REQUIRED by
 * `createVacancySchema` and by `VacanciesService` before a vacancy can be
 * published — a legacy vacancy without a range (3 already PUBLISHED on prod
 * before this change) simply shows this section blank until the owner fills
 * it in here.
 *
 * Deliberately NOT built on top of `AmountCurrencyInput`
 * (`@/components/ui/amount-currency-input`) — that component fetches a live
 * NBU exchange rate for a FINANCE amount (an unrelated side effect for a
 * public job-posting salary range) and only handles ONE amount+currency
 * pair, not a min/max range sharing one currency/period. `CURRENCIES`
 * there happens to list the same 4 codes, but this form is driven by the
 * vacancies domain's OWN `VacancySalaryCurrency` enum (`@crm/shared`) —
 * the actual source of truth for what `createVacancySchema` accepts.
 *
 * Shared by `VacancySheet` (create/edit) and `$vacancyId.tsx` (inline edit) —
 * same pattern as `VacancySeoFields`.
 */
import { useId } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { msg } from '@lingui/core/macro'
import { i18n } from '@lingui/core'
import {
  SALARY_AMOUNT_DECIMAL_PLACES,
  VACANCY_SALARY_CURRENCIES,
  VACANCY_SALARY_MAX,
  VACANCY_SALARY_PERIODS,
  salaryAmountFloorError,
} from '@crm/shared'
import { amountTextError } from '@/lib/amount-text-error'
import { translateZodMessage } from '@/lib/axios-utils'
import { cn, parseStrictAmount } from '@/lib/utils'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SALARY_PERIOD_LABEL_MESSAGES } from '../constants'
import type { AnyField, AnyForm } from './VacancyFormFields'

export interface VacancySalaryFieldsProps {
  form: AnyForm
}

/**
 * Deliberately does NOT flag an empty value as an error here — unlike title/
 * slug/descriptionMd (which structurally can never have been empty on an
 * EXISTING vacancy, since they were already required before this task), a
 * legacy vacancy's salary can be genuinely `null` on edit (AC3), and TanStack
 * Form evaluates every field's validator at submit-time regardless of
 * whether that specific field was touched — an unconditional "required" rule
 * here would block saving an UNRELATED field edit on a legacy vacancy that
 * hasn't had its salary filled in yet (empirically confirmed: this was a
 * real bug, caught by VacancySheet.test.tsx's edit-mode PATCH tests before
 * this comment was added). The CREATE-mode "must be filled in" requirement
 * is enforced by `createVacancySchema` itself (`validators.onSubmit` below +
 * the fallback toast in `onSubmitInvalid`) — this validator only catches an
 * invalid (non-positive) value once something has actually been typed.
 */
const POSITIVE_NUMBER_MSG = msg`Введіть додатне число`
const MAX_BELOW_MIN_MSG = msg`Максимум не може бути меншим за мінімум`

// task-i18n-stage3c-pr2 — resolved through the module-level `i18n` singleton,
// not `useLingui()`: this is a plain validator function called from
// `form.Field`'s `validators.onBlur`, outside any component render (same
// convention as `zodIssueRu`/`getVacancyPublishGate` in `../constants`).
function validateAmount(value: string): string | undefined {
  const textError = amountTextError(value, SALARY_AMOUNT_DECIMAL_PLACES)
  if (textError) return i18n._(textError)
  // An empty field is NaN: no check below refuses it.
  const n = parseStrictAmount(value)
  if (n <= 0) return i18n._(POSITIVE_NUMBER_MSG)
  if (n > VACANCY_SALARY_MAX) {
    return i18n._(msg`Сума не може перевищувати ${i18n.number(VACANCY_SALARY_MAX)}`)
  }
  return translateZodMessage(salaryAmountFloorError(n))
}

export function VacancySalaryFields({ form }: VacancySalaryFieldsProps) {
  const { i18n } = useLingui()
  const id = useId()
  // A correction re-checks both fields (the maximum is compared with the minimum), but only
  // where an error already shows: a first value is judged on blur.
  // `!`: both fields below are always rendered together, so their meta exists.
  const recheckErrors = () => {
    for (const name of ['salaryMin', 'salaryMax']) {
      if (form.getFieldMeta(name)!.errorMap.onBlur) void form.validateField(name, 'blur')
    }
  }
  return (
    <div role="group" aria-labelledby={`${id}-title`} className="space-y-3">
      <Label id={`${id}-title`}>
        <Trans>Вилка зарплати</Trans>
      </Label>
      <p className="text-xs text-muted-foreground">
        <Trans>Обов’язкова для всіх вакансій — використовується в розмітці для Google.</Trans>
      </p>

      <div className="grid grid-cols-2 gap-[14px]">
        <form.Field
          name="salaryMin"
          listeners={{ onChange: recheckErrors }}
          validators={{ onBlur: ({ value }: { value: string }) => validateAmount(value) }}
        >
          {(field: AnyField) => {
            const err = field.state.meta.isTouched ? field.state.meta.errors[0] : undefined
            return (
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-min`} className={cn('text-xs', err && 'text-destructive')}>
                  <Trans>Мінімум</Trans>
                </Label>
                <Input
                  type="text"
                  inputMode="decimal"
                  value={field.state.value ?? ''}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                    field.handleChange(e.target.value)
                  }
                  onBlur={field.handleBlur}
                  placeholder="3000"
                  data-testid="vacancy-form-salary-min"
                  id={`${id}-min`}
                  aria-invalid={err ? true : undefined}
                  aria-describedby={err ? `${id}-min-error` : undefined}
                  className={cn(err && 'border-destructive focus-visible:ring-destructive/30')}
                />
                {err && (
                  <p id={`${id}-min-error`} role="alert" className="text-xs text-destructive">
                    {err}
                  </p>
                )}
              </div>
            )
          }}
        </form.Field>

        <form.Field
          name="salaryMax"
          listeners={{ onChange: recheckErrors }}
          validators={{
            onBlur: ({ value }: { value: string }) => {
              const baseErr = validateAmount(value)
              if (baseErr) return baseErr
              if (value.trim() === '') return undefined
              // Cross-field check via the outer `form` closure (same pattern
              // as VacancyFormFields' title -> slug auto-link) — no schema-
              // level refine here, see createVacancySalaryFieldsSchema's doc
              // in packages/shared for why (breaks .partial()).
              // An empty or unreadable minimum is NaN: no comparison.
              const min = parseStrictAmount(String(form.state.values.salaryMin ?? ''))
              if (parseStrictAmount(value) < min) {
                return i18n._(MAX_BELOW_MIN_MSG)
              }
              return undefined
            },
          }}
        >
          {(field: AnyField) => {
            const err = field.state.meta.isTouched ? field.state.meta.errors[0] : undefined
            return (
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-max`} className={cn('text-xs', err && 'text-destructive')}>
                  <Trans>Максимум</Trans>
                </Label>
                <Input
                  type="text"
                  inputMode="decimal"
                  value={field.state.value ?? ''}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                    field.handleChange(e.target.value)
                  }
                  onBlur={field.handleBlur}
                  placeholder="5000"
                  data-testid="vacancy-form-salary-max"
                  id={`${id}-max`}
                  aria-invalid={err ? true : undefined}
                  aria-describedby={err ? `${id}-max-error` : undefined}
                  className={cn(err && 'border-destructive focus-visible:ring-destructive/30')}
                />
                {err && (
                  <p id={`${id}-max-error`} role="alert" className="text-xs text-destructive">
                    {err}
                  </p>
                )}
              </div>
            )
          }}
        </form.Field>
      </div>

      <div className="grid grid-cols-2 gap-[14px]">
        <form.Field name="salaryCurrency">
          {(field: AnyField) => (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-currency`} className="text-xs">
                <Trans>Валюта</Trans>
              </Label>
              <Select value={field.state.value} onValueChange={(v) => field.handleChange(v)}>
                <SelectTrigger id={`${id}-currency`} data-testid="vacancy-form-salary-currency">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {VACANCY_SALARY_CURRENCIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </form.Field>

        <form.Field name="salaryPeriod">
          {(field: AnyField) => (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-period`} className="text-xs">
                <Trans>Період</Trans>
              </Label>
              <Select value={field.state.value} onValueChange={(v) => field.handleChange(v)}>
                <SelectTrigger id={`${id}-period`} data-testid="vacancy-form-salary-period">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {VACANCY_SALARY_PERIODS.map((p) => (
                    <SelectItem key={p} value={p}>
                      {i18n._(SALARY_PERIOD_LABEL_MESSAGES[p])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </form.Field>
      </div>
    </div>
  )
}
