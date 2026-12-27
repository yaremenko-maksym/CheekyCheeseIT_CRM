import type { ReactFormExtendedApi } from '@tanstack/react-form'
import { useLingui } from '@lingui/react/macro'
import { z } from 'zod'
import { adminUpdateUserSchema, CONTRACT_ROLES } from '@crm/shared'
import { Input } from '@/components/ui/input'
import { translateZodIssue } from '@/lib/axios-utils'
import { Field, Section } from '../section'
import { fieldError } from './validation'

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
                  if (!value.trim()) return undefined
                  const r = z
                    .string()
                    .min(5, 'zod.LEGAL_FULL_NAME_MIN')
                    .max(200)
                    .safeParse(value.trim())
                  if (r.success) return undefined
                  return translateZodIssue(r.error.issues[0])
                },
              }}
            >
              {(field) => {
                // Stryker disable next-line ConditionalExpression,LogicalOperator: unobservable — the only validator bails on !isDirty and runs only on blur (isTouched); the gate cannot change what is rendered
                const showError = field.state.meta.isTouched && field.state.meta.isDirty
                const err = showError ? field.state.meta.errors[0] : undefined
                return (
                  <Field
                    label={t`Юридичне ПІБ`}
                    name="legalFullName"
                    error={err}
                    required={isCreate && CONTRACT_ROLES.has(role)}
                    hint={t`Використовується в MSA-контракті замість імені та прізвища. Формат, як у паспорті: прізвище, ім’я, по батькові.`}
                  >
                    {(control) => (
                      <Input
                        {...control}
                        placeholder={t`Іваненко Іван Іванович`}
                        value={field.state.value}
                        onChange={(e) => field.handleChange(e.target.value)}
                        onBlur={field.handleBlur}
                        autoCapitalize="words"
                        autoComplete="off"
                        data-testid="user-dialog-legal-full-name"
                      />
                    )}
                  </Field>
                )
              }}
            </form.Field>

            {/* ── Адреса реєстрації (ФОП) ──────────────────────── */}
            <form.Field
              name="registrationAddress"
              validators={{
                onBlur: ({ value, fieldApi }) =>
                  fieldApi.state.meta.isDirty
                    ? fieldError(adminUpdateUserSchema.shape.registrationAddress, value.trim())
                    : undefined,
              }}
            >
              {(field) => (
                <Field
                  label={t`Адреса реєстрації (ФОП)`}
                  name="registrationAddress"
                  error={field.state.meta.errors[0]}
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
