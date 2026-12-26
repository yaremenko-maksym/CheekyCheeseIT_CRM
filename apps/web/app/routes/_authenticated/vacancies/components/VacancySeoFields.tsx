/**
 * The optional Google-for-Jobs (JobPosting) fields: skills, required experience, qualifications,
 * responsibilities, benefits, work hours. All entered by hand, never invented (see `packages/shared`
 * `vacancySeoFieldsSchema`); `industry` and `occupationalCategory` are computed by the landing and
 * are not form fields.
 */
import { Trans, useLingui } from '@lingui/react/macro'
import { FormField } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import type { AnyField, AnyForm } from './VacancyFormFields'

export interface VacancySeoFieldsProps {
  form: AnyForm
  /** The message of the last failed submit for a field, if it had one. */
  errorOf: (path: string) => string | undefined
  onFieldEdited: (path: string) => void
}

export function VacancySeoFields({ form, errorOf, onFieldEdited }: VacancySeoFieldsProps) {
  const { t } = useLingui()
  const bind = (field: AnyField) => ({
    value: field.state.value as string,
    onChange: (event: { target: { value: string } }) => {
      field.handleChange(event.target.value)
      onFieldEdited(field.name)
    },
    onBlur: field.handleBlur,
  })
  const withError = (path: string) => {
    const error = errorOf(path)
    return error ? { error } : {}
  }
  return (
    <div role="group" aria-labelledby="vacancy-seo-title" className="space-y-3">
      <h3 id="vacancy-seo-title" className="text-[15px] font-semibold">
        Google for Jobs
      </h3>
      <p className="text-[13px] leading-[18px] text-muted-foreground">
        <Trans>Додаткові поля для повнішої розмітки вакансії в пошуку Google.</Trans>
      </p>

      <form.Field name="skills">
        {(field: AnyField) => (
          <FormField label={<Trans>Навички (через кому)</Trans>} optional {...withError('skills')}>
            <Input
              {...bind(field)}
              placeholder="TypeScript, React, Node.js"
              data-testid="vacancy-form-skills"
            />
          </FormField>
        )}
      </form.Field>

      <form.Field name="experienceMonths">
        {(field: AnyField) => (
          <FormField
            label={<Trans>Необхідний досвід (місяців)</Trans>}
            optional
            {...withError('experienceMonths')}
          >
            <Input
              type="number"
              inputMode="numeric"
              min={0}
              max={600}
              {...bind(field)}
              placeholder="36"
              data-testid="vacancy-form-experience-months"
            />
          </FormField>
        )}
      </form.Field>

      <form.Field name="qualifications">
        {(field: AnyField) => (
          <FormField label={<Trans>Кваліфікація</Trans>} optional {...withError('qualifications')}>
            <Textarea {...bind(field)} rows={3} data-testid="vacancy-form-qualifications" />
          </FormField>
        )}
      </form.Field>

      <form.Field name="responsibilities">
        {(field: AnyField) => (
          <FormField label={<Trans>Обов’язки</Trans>} optional {...withError('responsibilities')}>
            <Textarea {...bind(field)} rows={3} data-testid="vacancy-form-responsibilities" />
          </FormField>
        )}
      </form.Field>

      <form.Field name="jobBenefits">
        {(field: AnyField) => (
          <FormField label={<Trans>Бенефіти</Trans>} optional {...withError('jobBenefits')}>
            <Textarea {...bind(field)} rows={2} data-testid="vacancy-form-job-benefits" />
          </FormField>
        )}
      </form.Field>

      <form.Field name="workHours">
        {(field: AnyField) => (
          <FormField label={<Trans>Робочі години</Trans>} optional {...withError('workHours')}>
            <Input
              {...bind(field)}
              placeholder={t`40 годин на тиждень`}
              data-testid="vacancy-form-work-hours"
            />
          </FormField>
        )}
      </form.Field>
    </div>
  )
}
