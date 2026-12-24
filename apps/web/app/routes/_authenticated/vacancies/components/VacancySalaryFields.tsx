/**
 * The public salary range (owner decision 2026-07-31): MANDATORY for a new vacancy
 * (`createVacancySchema`) and for publishing any vacancy (`VacanciesService`). A vacancy from before
 * that decision shows it blank until somebody fills it in.
 *
 * Deliberately NOT built on `AmountCurrencyInput`: that one fetches a live exchange rate for a
 * finance amount and holds one amount, not a range with one currency and one period.
 */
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
import { parseStrictAmount } from '@/lib/utils'
import { FormField } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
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
  /** The message of the last failed submit for a field, if it had one. */
  errorOf: (path: string) => string | undefined
  onFieldEdited: (path: string) => void
}

/**
 * Does NOT flag an empty value: a vacancy from before the range was mandatory has none, and the form
 * runs every field's validator at submit, so a "required" rule here would block an unrelated edit of
 * it. A missing amount where one is needed is an error of the submit (`vacancySubmitErrors`).
 */
const POSITIVE_NUMBER_MSG = msg`Введіть додатне число`
const MAX_BELOW_MIN_MSG = msg`Максимум не може бути меншим за мінімум`

// The module-level `i18n`, not `useLingui()`: a validator runs outside a component render.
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

export function VacancySalaryFields({ form, errorOf, onFieldEdited }: VacancySalaryFieldsProps) {
  const { i18n } = useLingui()
  // A correction re-checks both fields (the maximum is compared with the minimum), but only
  // where an error already shows: a first value is judged on blur.
  // `!`: both fields below are always rendered together, so their meta exists.
  const recheckErrors = () => {
    for (const name of ['salaryMin', 'salaryMax']) {
      if (form.getFieldMeta(name)!.errorMap.onBlur) void form.validateField(name, 'blur')
    }
  }
  const errorProps = (field: AnyField) => {
    const error =
      (field.state.meta.isTouched ? (field.state.meta.errors[0] as string) : undefined) ??
      errorOf(field.name)
    return error ? { error } : {}
  }
  const bind = (field: AnyField) => ({
    type: 'text',
    inputMode: 'decimal' as const,
    value: field.state.value as string,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      field.handleChange(event.target.value)
      onFieldEdited(field.name)
    },
    onBlur: field.handleBlur,
  })
  return (
    <div role="group" aria-labelledby="vacancy-salary-title" className="space-y-3">
      <div>
        <h3 id="vacancy-salary-title" className="text-[15px] font-semibold">
          <Trans>Зарплата</Trans>
        </h3>
        <p className="text-[13px] leading-[18px] text-muted-foreground">
          <Trans>Обов’язкова: її видно на сайті та в пошуку Google.</Trans>
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <form.Field
          name="salaryMin"
          listeners={{ onChange: recheckErrors }}
          validators={{ onBlur: ({ value }: { value: string }) => validateAmount(value) }}
        >
          {(field: AnyField) => (
            <FormField label={<Trans>Від</Trans>} {...errorProps(field)}>
              <Input
                {...bind(field)}
                inputMode="decimal"
                placeholder="3000"
                data-testid="vacancy-form-salary-min"
              />
            </FormField>
          )}
        </form.Field>

        <form.Field
          name="salaryMax"
          listeners={{ onChange: recheckErrors }}
          validators={{
            onBlur: ({ value }: { value: string }) => {
              const baseErr = validateAmount(value)
              if (baseErr) return baseErr
              // An empty or unreadable amount is NaN: no comparison. The order is not a schema rule,
              // see `createVacancySalaryFieldsSchema` in packages/shared for why.
              const min = parseStrictAmount(String(form.state.values.salaryMin))
              return parseStrictAmount(value) < min ? i18n._(MAX_BELOW_MIN_MSG) : undefined
            },
          }}
        >
          {(field: AnyField) => (
            <FormField label={<Trans>До</Trans>} {...errorProps(field)}>
              <Input
                {...bind(field)}
                inputMode="decimal"
                placeholder="5000"
                data-testid="vacancy-form-salary-max"
              />
            </FormField>
          )}
        </form.Field>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <form.Field name="salaryCurrency">
          {(field: AnyField) => (
            <Select value={field.state.value} onValueChange={(v) => field.handleChange(v)}>
              <FormField label={<Trans>Валюта</Trans>}>
                <SelectTrigger data-testid="vacancy-form-salary-currency">
                  <SelectValue />
                </SelectTrigger>
              </FormField>
              <SelectContent>
                {VACANCY_SALARY_CURRENCIES.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </form.Field>

        <form.Field name="salaryPeriod">
          {(field: AnyField) => (
            <Select value={field.state.value} onValueChange={(v) => field.handleChange(v)}>
              <FormField label={<Trans>Період</Trans>}>
                <SelectTrigger data-testid="vacancy-form-salary-period">
                  <SelectValue />
                </SelectTrigger>
              </FormField>
              <SelectContent>
                {VACANCY_SALARY_PERIODS.map((p) => (
                  <SelectItem key={p} value={p}>
                    {i18n._(SALARY_PERIOD_LABEL_MESSAGES[p])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </form.Field>
      </div>
    </div>
  )
}
