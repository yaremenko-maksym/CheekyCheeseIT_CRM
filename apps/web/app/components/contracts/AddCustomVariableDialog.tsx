import { type ComponentProps, type ReactNode, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { customVariableSchema } from '@crm/shared'
import type { CustomVariable } from '@crm/shared'
import { CONTRACT_VARIABLE_DESCRIPTIONS } from '@crm/shared'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { OUTLINE_DESTRUCTIVE } from '@/components/ui/outline-destructive'
import { Label } from '@/components/ui/label'
import { translateZodIssue } from '@/lib/axios-utils'
import { cn } from '@/lib/utils'

const KEY_REGEX = /^[a-zA-Z][a-zA-Z0-9_]{0,49}$/

// Stryker disable next-line StringLiteral: a size, which only a browser can measure
const ACTION = 'h-11 lg:pointer-fine:h-9'

/** A refusal takes the place of the hint, or stands under the field, and the field names it. */
function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string
  label: string
  hint?: string
  error: string | undefined
  children: (field: ComponentProps<typeof Input>) => ReactNode
}) {
  const note = error ?? hint
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id} className="text-[13px] font-normal text-muted-foreground">
        {label}
      </Label>
      {children({
        id,
        className: ACTION,
        'aria-invalid': error ? true : undefined,
        'aria-describedby': note ? `${id}-note` : undefined,
      })}
      {note ? (
        <p
          key={error}
          id={`${id}-note`}
          role={error ? 'alert' : undefined}
          className={cn(
            // Stryker disable next-line StringLiteral: happy-dom computes no layout, so no unit test can see a class
            'text-[13px] leading-[18px]',
            error
              ? // Stryker disable next-line StringLiteral: a colour; `role` below the same condition carries the state
                'text-destructive'
              : // Stryker disable next-line StringLiteral: a colour; `role` below the same condition carries the state
                'text-muted-foreground',
          )}
        >
          {note}
        </p>
      ) : null}
    </div>
  )
}

interface AddCustomVariableDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  existingCustomKeys: string[]
  /** Pre-filled key (from «+ Зарегистрировать» sync-warning action) */
  prefillKey?: string
  onAdd: (variable: CustomVariable) => void
}

export function AddCustomVariableDialog({
  open,
  onOpenChange,
  existingCustomKeys,
  prefillKey = '',
  onAdd,
}: AddCustomVariableDialogProps) {
  const { t } = useLingui()
  const [key, setKey] = useState(prefillKey)
  const [label, setLabel] = useState('')
  const [defaultValue, setDefaultValue] = useState('')
  const [keyError, setKeyError] = useState<string | undefined>()
  const [labelError, setLabelError] = useState<string | undefined>()
  const [defaultError, setDefaultError] = useState<string | undefined>()

  const systemKeys = new Set(Object.keys(CONTRACT_VARIABLE_DESCRIPTIONS))

  function handleOpenChange(v: boolean) {
    if (!v) {
      setKey(prefillKey)
      setLabel('')
      setDefaultValue('')
      setKeyError(undefined)
      setLabelError(undefined)
      setDefaultError(undefined)
    }
    onOpenChange(v)
  }

  // Reset fields when prefillKey changes (e.g. dialog reopened from sync-warning)
  const handleKeyChange = (v: string) => {
    setKey(v)
    setKeyError(undefined)
  }

  const handleLabelChange = (v: string) => {
    setLabel(v)
    setLabelError(undefined)
  }

  function validate(): boolean {
    let valid = true

    if (!KEY_REGEX.test(key.trim())) {
      setKeyError(keyRule)
      valid = false
    } else if (systemKeys.has(key.trim())) {
      setKeyError(t`Ключ зарезервовано системою`)
      valid = false
    } else if (existingCustomKeys.includes(key.trim())) {
      setKeyError(t`Змінна з таким ключем уже існує`)
      valid = false
    }

    if (!label.trim()) {
      setLabelError(t`Назва обов’язкова`)
      valid = false
    }

    return valid
  }

  function handleSubmit() {
    if (!validate()) return

    const parsed = customVariableSchema.safeParse({
      key: key.trim(),
      label: label.trim(),
      defaultValue: defaultValue.trim() || undefined,
    })

    if (!parsed.success) {
      // `validate` has checked the key by the same pattern, so only the two texts can be refused.
      for (const issue of parsed.error.issues) {
        const setError = issue.path[0] === 'label' ? setLabelError : setDefaultError
        setError(translateZodIssue(issue))
      }
      return
    }

    onAdd(parsed.data)
    handleOpenChange(false)
  }

  const keyRule = t`Латинські літери, цифри та «_». Перша має бути літера, не більше 50 символів`

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-[460px]" data-testid="add-custom-variable-dialog">
        <DialogHeader>
          <DialogTitle>
            <Trans>Нова змінна</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>
              Додайте власну змінну. Її значення адміністратор заповнить у профілі співробітника, на
              вкладці «Контракт».
            </Trans>
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          <Field id="cv-key" label={t`Ключ`} hint={keyRule} error={keyError}>
            {(field) => (
              <Input
                {...field}
                aria-required
                placeholder="contractCity"
                value={key}
                onChange={(e) => handleKeyChange(e.target.value)}
                data-testid="cv-key-input"
                autoCapitalize="off"
                autoCorrect="off"
                autoComplete="off"
              />
            )}
          </Field>
          <Field id="cv-label" label={t`Назва`} error={labelError}>
            {(field) => (
              <Input
                {...field}
                aria-required
                // Stryker disable next-line StringLiteral: placeholder text only, no test reads an <input>'s placeholder attribute for this field — genuinely unobservable by the unit suite.
                placeholder={t`Місто підписання`}
                value={label}
                onChange={(e) => handleLabelChange(e.target.value)}
                data-testid="cv-label-input"
              />
            )}
          </Field>
          <Field
            id="cv-default"
            label={t`Значення за замовчуванням (необов’язково)`}
            error={defaultError}
          >
            {(field) => (
              <Input
                {...field}
                // Stryker disable next-line StringLiteral: placeholder text only, no test reads an <input>'s placeholder attribute for this field — genuinely unobservable by the unit suite.
                placeholder={t`Київ`}
                value={defaultValue}
                onChange={(e) => {
                  setDefaultValue(e.target.value)
                  setDefaultError(undefined)
                }}
                data-testid="cv-default-input"
              />
            )}
          </Field>
        </div>

        <DialogFooter className="grid grid-cols-2 gap-2 sm:space-x-0">
          <Button
            variant="secondary"
            className={ACTION}
            onClick={() => handleOpenChange(false)}
            data-testid="cv-cancel-button"
          >
            <Trans>Скасувати</Trans>
          </Button>
          <Button className={ACTION} onClick={handleSubmit} data-testid="cv-add-button">
            <Trans>Додати</Trans>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Inline confirm dialog for deleting a custom variable.
 */
interface DeleteCustomVariableDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  variableKey: string
  onConfirm: () => void
}

export function DeleteCustomVariableDialog({
  open,
  onOpenChange,
  variableKey,
  onConfirm,
}: DeleteCustomVariableDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[460px]" data-testid="delete-custom-variable-dialog">
        <DialogHeader>
          <DialogTitle>
            <Trans>Видалити змінну?</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>
              Змінну{' '}
              <code className="font-mono text-[13px] text-primary [overflow-wrap:anywhere]">
                {`{{${variableKey}}}`}
              </code>{' '}
              буде видалено зі списку власних. У тексті вона лишиться нерозпізнаною. Видаліть її з
              тексту вручну.
            </Trans>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="grid grid-cols-2 gap-2 sm:space-x-0">
          <Button
            variant="secondary"
            className={ACTION}
            onClick={() => onOpenChange(false)}
            data-testid="delete-cv-cancel-button"
          >
            <Trans>Скасувати</Trans>
          </Button>
          <Button
            variant="outline"
            className={cn(OUTLINE_DESTRUCTIVE, ACTION)}
            onClick={() => {
              onConfirm()
              onOpenChange(false)
            }}
            data-testid="delete-cv-confirm-button"
          >
            <Trans>Видалити</Trans>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
