import type { ReactFormExtendedApi } from '@tanstack/react-form'
import { useLingui } from '@lingui/react/macro'
import { updateProfileSchema } from '@crm/shared'
import { TechAutocompleteInput } from '@/components/ui/tech-autocomplete-input'
import { useFieldIssue } from '../form-issues'
import { Field, Section, FieldNote } from '../section'
import { RolesSection } from './RolesSection'
import { fieldError } from './validation'

// TanStack Form render props require many generics — same suppression as
// ContactsSection (the form instance is owned by UserDialog).
/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyForm = ReactFormExtendedApi<any, any, any, any, any, any, any, any, any, any, any, any>
/* eslint-enable @typescript-eslint/no-explicit-any */

interface TechStackSectionProps {
  form: Pick<AnyForm, 'Field' | 'Subscribe'>
}

/**
 * Profession section of UserDialog. A SENIOR picks technical roles (`RolesSection`, at least one,
 * shared `seniorRolesSchema`); every other role keeps the `techStack` chip field, with no floor.
 */
export function TechStackSection({ form }: TechStackSectionProps) {
  const { t } = useLingui()
  const rolesIssue = useFieldIssue('technicalRoles')
  return (
    <Section title={t`Професія`}>
      <form.Subscribe selector={(s) => s.values.role as string}>
        {(role) =>
          role === 'SENIOR' ? (
            <form.Field name="technicalRoles">
              {(field) => (
                <>
                  <RolesSection
                    value={field.state.value}
                    onChange={field.handleChange}
                    error={rolesIssue}
                  />
                  <FieldNote name="technicalRoles" />
                </>
              )}
            </form.Field>
          ) : (
            <form.Field
              name="techStack"
              validators={{
                onChange: ({ value }) => fieldError(updateProfileSchema.shape.techStack, value),
              }}
            >
              {(field) => (
                <Field label={t`Технології`} name="techStack" error={field.state.meta.errors[0]}>
                  {(control) => (
                    <TechAutocompleteInput
                      id={control.id}
                      errorId={control['aria-describedby']}
                      value={field.state.value}
                      onChange={field.handleChange}
                      onBlur={field.handleBlur}
                      placeholder={t`Почніть вводити: React, Node.js`}
                    />
                  )}
                </Field>
              )}
            </form.Field>
          )
        }
      </form.Subscribe>
    </Section>
  )
}
