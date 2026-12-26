import { useEffect, useRef } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { BACKDATE_LIMIT_DAYS } from '@crm/shared'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { REASON_PLACEHOLDER } from './TxDateField'

interface BackdateReasonFieldProps {
  /** Prefix of the ids of the dialog this field stands in. */
  idPrefix: string
  value: string
  onChange: (reason: string) => void
  error: string | null | undefined
}

/** Why the day is older than the backdating window: the server refuses it without a reason. */
export function BackdateReasonField({
  idPrefix,
  value,
  onChange,
  error,
}: BackdateReasonFieldProps) {
  const { i18n } = useLingui()
  const id = `${idPrefix}-backdate-reason`
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    // Stryker disable next-line OptionalChaining: the input is always rendered, so the ref is set when the effect runs
    if (error) inputRef.current?.focus()
  }, [error])
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        <Trans>Причина давньої дати</Trans>
      </Label>
      <Input
        id={id}
        ref={inputRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        maxLength={500}
        placeholder={i18n._(REASON_PLACEHOLDER.id, { days: BACKDATE_LIMIT_DAYS })}
        aria-invalid={!!error || undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className="h-9 text-sm max-sm:min-h-11"
        data-testid={id}
      />
      {error && (
        <p id={`${id}-error`} role="alert" className="text-[11px] text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
