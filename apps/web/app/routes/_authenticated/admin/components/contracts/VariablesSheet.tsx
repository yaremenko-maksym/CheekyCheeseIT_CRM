import { Trans, useLingui } from '@lingui/react/macro'
import { customVariableSchema, type CustomVariable } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ResponsiveSheet } from '@/components/ui/responsive-sheet'
import { translateZodIssue } from '@/lib/axios-utils'

function Field({
  variable,
  name,
  label,
  onChange,
}: {
  variable: CustomVariable
  name: 'label' | 'defaultValue'
  label: string
  onChange: (value: string) => void
}) {
  const id = `variable-${variable.key}-${name}`
  const issue = customVariableSchema.shape[name].safeParse(variable[name]).error?.issues[0]
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="text-[13px] font-normal text-muted-foreground">
        {label}
      </Label>
      <Input
        id={id}
        value={variable[name] ?? ''}
        onChange={(event) => onChange(event.target.value)}
        autoComplete="off"
        className="h-12 text-base"
        aria-invalid={issue ? true : undefined}
        aria-describedby={issue ? `${id}-error` : undefined}
      />
      {issue ? (
        <p id={`${id}-error`} className="text-[13px] text-destructive">
          {translateZodIssue(issue)}
        </p>
      ) : null}
    </div>
  )
}

/**
 * On the phone only the name and the default value of a custom variable can be changed: a key, a
 * system variable or the text could break the template. Every change goes into the page's draft, so
 * closing the sheet loses nothing.
 */
export function VariablesSheet({
  open,
  onOpenChange,
  variables,
  onChange,
  canPublish,
  onPublish,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  variables: CustomVariable[]
  onChange: (variables: CustomVariable[]) => void
  canPublish: boolean
  onPublish: () => void
}) {
  const { t } = useLingui()
  const change = (key: string, patch: Partial<CustomVariable>) =>
    onChange(variables.map((item) => (item.key === key ? { ...item, ...patch } : item)))
  const valid = variables.every((item) => customVariableSchema.safeParse(item).success)

  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={onOpenChange}
      title={<Trans>Власні змінні</Trans>}
      quietStart
      footer={
        <Button
          type="button"
          className="h-12 w-full"
          disabled={!canPublish || !valid}
          onClick={onPublish}
          data-testid="phone-publish-button"
        >
          <Trans>Опублікувати</Trans>
        </Button>
      }
    >
      {variables.length === 0 ? (
        <p className="py-2 text-sm text-muted-foreground">
          <Trans>Власних змінних ще немає</Trans>
        </p>
      ) : (
        <div className="flex flex-col gap-6 py-2">
          {variables.map((variable) => (
            <fieldset key={variable.key} className="flex min-w-0 flex-col gap-3">
              <legend className="pb-2 font-mono text-[13px] text-primary [overflow-wrap:anywhere]">
                {`{{${variable.key}}}`}
              </legend>
              <Field
                variable={variable}
                name="label"
                label={t`Назва`}
                onChange={(label) => change(variable.key, { label })}
              />
              <Field
                variable={variable}
                name="defaultValue"
                label={t`Значення за замовчуванням (необов’язково)`}
                onChange={(defaultValue) => change(variable.key, { defaultValue })}
              />
            </fieldset>
          ))}
        </div>
      )}
    </ResponsiveSheet>
  )
}
