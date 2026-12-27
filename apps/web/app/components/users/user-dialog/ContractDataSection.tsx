import type { ReactFormExtendedApi } from '@tanstack/react-form'
import { useLingui } from '@lingui/react/macro'
import { z } from 'zod'
import { CONTRACT_ROLES } from '@crm/shared'
import { Input } from '@/components/ui/input'
import { translateZodCode, translateZodIssue } from '@/lib/axios-utils'
import { cn } from '@/lib/utils'
import { Field, Section } from '../section'

// TanStack Form render props require many generics — same suppression as
// ContactsSection (the form instance is owned by UserDialog).
/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyForm = ReactFormExtendedApi<any, any, any, any, any, any, any, any, any, any, any, any>
/* eslint-enable @typescript-eslint/no-explicit-any */

interface ContractDataSectionProps {
  form: Pick<AnyForm, 'Field' | 'Subscribe'>
  isCreate: boolean
}

/**
 * Contract data section of UserDialog (not for an ADMIN or a MANAGER): legalFullName +
 * registrationAddress form fields. Pure move out of UserDialog — behavior and
 * validators unchanged.
 */
export function ContractDataSection({ form, isCreate }: ContractDataSectionProps) {
  const { t } = useLingui()
  return (
    <form.Subscribe selector={(s) => s.values.role}>
      {(role) =>
        // Owner 2026-12-09: a MANAGER signs no contract, so the dialog asks no contract data of him.
        role !== 'ADMIN' && role !== 'MANAGER' ? (
          <Section title={t`Дані для контракту`}>
            <form.Field
              name="legalFullName"
              validators={{
                onBlur: ({ value, fieldApi }) => {
                  if (!fieldApi.state.meta.isDirty) return undefined
                  if (!value.trim()) {
                    // The API cannot clear a name that is on record: say so, do not drop the edit.
                    // Stryker disable next-line OptionalChaining: the user dialog always sets defaultValues, only the type of TanStack Form leaves them optional
                    return fieldApi.form.options.defaultValues?.legalFullName
                      ? translateZodCode('LEGAL_FULL_NAME_REQUIRED_FOR_CONTRACT')
                      : undefined
                  }
                  const r = z
                    .string()
                    .min(5, 'zod.LEGAL_FULL_NAME_MIN')
                    .max(200)
                    .safeParse(value.trim())
                  if (r.success) return undefined
                  return translateZodIssue(r.error.issues[0])
                },
                // A3-3 AC6 / bug #2: surface superRefine error on submit attempt
                // for contract-eligible roles (SENIOR/HR/JUNIOR/DROP/MANAGER).
                // This fires when form.handleSubmit() is called and makes the
                // red border + error text visible without requiring blur first.
                onSubmit: ({ value }) => {
                  if (isCreate && CONTRACT_ROLES.has(role) && !value.trim()) {
                    return translateZodCode('LEGAL_FULL_NAME_REQUIRED_FOR_CONTRACT')
                  }
                  return undefined
                },
              }}
            >
              {(field) => {
                // Show inline error in two cases:
                // 1. onBlur validator fired (field was touched + dirty)
                // 2. onSubmit validator fired (user clicked «Далее» without
                //    filling legalFullName for a contract-eligible role).
                //    TanStack Form populates errorMap.onSubmit after handleSubmit.
                const blurErr =
                  // Stryker disable next-line ConditionalExpression,LogicalOperator: unobservable — the only onBlur validator bails on !isDirty and runs only on blur (isTouched), so `errorMap.onBlur` can exist only when the field is both touched and dirty; the gate cannot change what is rendered
                  field.state.meta.isTouched && field.state.meta.isDirty
                    ? (field.state.meta.errorMap.onBlur as string | undefined)
                    : undefined
                const submitErr = field.state.meta.errorMap.onSubmit as string | undefined
                const err = submitErr ?? blurErr
                const showError = !!err
                return (
                  <Field
                    label={t`Юридичне ПІБ`}
                    error={showError ? err : undefined}
                    hint={t`Використовується в MSA-контракті замість імені та прізвища. Формат, як у паспорті: прізвище, ім’я, по батькові.`}
                  >
                    {(control) => (
                      <Input
                        {...control}
                        placeholder={t`Іваненко Іван Іванович`}
                        value={field.state.value}
                        onChange={(e) => field.handleChange(e.target.value)}
                        onBlur={field.handleBlur}
                        aria-invalid={showError ? true : undefined}
                        autoCapitalize="words"
                        autoComplete="off"
                        className={cn(
                          showError && 'border-destructive focus-visible:ring-destructive/30',
                        )}
                        data-testid="user-dialog-legal-full-name"
                      />
                    )}
                  </Field>
                )
              }}
            </form.Field>

            {/* ── Адреса реєстрації (ФОП) ──────────────────────── */}
            <form.Field name="registrationAddress">
              {(field) => (
                <Field
                  label={t`Адреса реєстрації (ФОП)`}
                  hint={t`Ця адреса підставляється в текст контракту`}
                >
                  {(control) => (
                    <Input
                      {...control}
                      placeholder={t`м. Київ, вул. Хрещатик, 1`}
                      value={field.state.value}
                      onChange={(e) => field.handleChange(e.target.value)}
                      onBlur={field.handleBlur}
                      data-testid="user-dialog-registration-address"
                    />
                  )}
                </Field>
              )}
            </form.Field>
          </Section>
        ) : null
      }
    </form.Subscribe>
  )
}
