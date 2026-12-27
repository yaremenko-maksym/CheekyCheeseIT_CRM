import { Trans, useLingui } from '@lingui/react/macro'
import { BACKDATE_LIMIT_DAYS } from '@crm/shared'
import { FIELD as DIALOG_FIELD } from '@/components/finance/write-dialog-styles'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { FIELD, FIELD_ERROR, FIELD_LABEL } from './create-transaction/shared'
import { REASON_PLACEHOLDER } from './TxDateField'

/** The sheet and the small dialogs each have a size of their own for a field. */
const LOOK = {
  // Stryker disable next-line ObjectLiteral: class names only; happy-dom computes no layout.
  sheet: { label: FIELD_LABEL, field: FIELD, error: FIELD_ERROR },
  // Stryker disable next-line ObjectLiteral: class names only; happy-dom computes no layout.
  dialog: {
    // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
    label: 'text-xs text-muted-foreground',
    field: DIALOG_FIELD,
    // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
    error: 'text-[11px] text-destructive',
  },
}

interface BackdateReasonFieldProps {
  /** Prefix of the ids of the dialog this field stands in. */
  idPrefix: string
  look: keyof typeof LOOK
  value: string
  onChange: (reason: string) => void
  /** The submit moves the focus to the first field with one. */
  error: string | null | undefined
}

/** Why the day is older than the backdating window: the server refuses it without a reason. */
export function BackdateReasonField({
  idPrefix,
  look,
  value,
  onChange,
  error,
}: BackdateReasonFieldProps) {
  const { i18n } = useLingui()
  const id = `${idPrefix}-backdate-reason`
  const style = LOOK[look]
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className={style.label}>
        <Trans>Причина давньої дати</Trans>
      </Label>
      <Input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        maxLength={500}
        placeholder={i18n._(REASON_PLACEHOLDER.id, { days: BACKDATE_LIMIT_DAYS })}
        aria-required
        aria-invalid={!!error || undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className={style.field}
        data-testid={id}
      />
      {error && (
        <p id={`${id}-error`} role="alert" className={style.error}>
          {error}
        </p>
      )}
    </div>
  )
}
