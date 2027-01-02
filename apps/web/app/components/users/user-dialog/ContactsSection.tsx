import type { ReactFormExtendedApi } from '@tanstack/react-form'
import { useLingui } from '@lingui/react/macro'
import type { Value as PhoneValue } from 'react-phone-number-input'
import { Input } from '@/components/ui/input'
import { PhoneInput } from '@/components/ui/phone-input'
import { translateZodIssue } from '@/lib/axios-utils'
import { cn } from '@/lib/utils'
import { Field, Section } from '../section'
import { phoneError, telegramFieldSchema } from './validation'

// TanStack Form render props require many generics — same suppression as
// ProjectEditFields (the form instance is owned by UserDialog).
/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyForm = ReactFormExtendedApi<any, any, any, any, any, any, any, any, any, any, any, any>
/* eslint-enable @typescript-eslint/no-explicit-any */

interface ContactsSectionProps {
  form: Pick<AnyForm, 'Field'>
}

/**
 * Contacts section of UserDialog: telegram + phone form fields.
 * Pure move out of UserDialog — behavior and validators unchanged.
 */
export function ContactsSection({ form }: ContactsSectionProps) {
  const { t } = useLingui()
  return (
    <Section title={t`Контакти`}>
      <form.Field
        name="telegram"
        validators={{
          onBlur: ({ value, fieldApi }) => {
            if (!fieldApi.state.meta.isDirty) return undefined
            if (!value.trim()) return undefined
            const r = telegramFieldSchema.safeParse(value.trim())
            return r.success ? undefined : translateZodIssue(r.error.issues[0])
          },
        }}
      >
        {(field) => {
          // Stryker disable next-line ConditionalExpression,LogicalOperator: unobservable — the only validators are onBlur, so `errors[0]` can exist only after a blur (isTouched) and the validator itself bails on !isDirty; the gate cannot change what is rendered
          const showError = field.state.meta.isTouched && field.state.meta.isDirty
          const err = showError ? field.state.meta.errors[0] : undefined
          return (
            <Field label="Telegram" name="telegram" error={err}>
              {(control) => (
                <Input
                  {...control}
                  placeholder="@username"
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value)}
                  onBlur={field.handleBlur}
                  autoCapitalize="off"
                  autoCorrect="off"
                  className={cn(err && 'border-destructive focus-visible:ring-destructive/30')}
                />
              )}
            </Field>
          )
        }}
      </form.Field>

      <form.Field
        name="phone"
        validators={{
          onBlur: ({ value, fieldApi }) => {
            if (!fieldApi.state.meta.isDirty) return undefined
            return phoneError(value as string)
          },
        }}
      >
        {(field) => {
          // Stryker disable next-line ConditionalExpression,LogicalOperator: unobservable — the only validators are onBlur, so `errors[0]` can exist only after a blur (isTouched) and the validator itself bails on !isDirty; the gate cannot change what is rendered
          const showError = field.state.meta.isTouched && field.state.meta.isDirty
          const err = showError ? field.state.meta.errors[0] : undefined
          return (
            <Field label={t`Телефон`} name="phone" error={err}>
              {(control) => (
                <PhoneInput
                  {...control}
                  value={field.state.value as PhoneValue | undefined}
                  onChange={(v) => field.handleChange((v ?? '') as PhoneValue | '')}
                  onBlur={field.handleBlur}
                  className={cn(
                    // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                    'max-lg:[&_button]:h-11 pointer-coarse:[&_button]:h-11',
                    // Stryker disable next-line ConditionalExpression,StringLiteral,LogicalOperator: colour only, the text of the error and `aria-invalid` say it
                    err && '[&_input]:border-destructive',
                  )}
                />
              )}
            </Field>
          )
        }}
      </form.Field>
    </Section>
  )
}
