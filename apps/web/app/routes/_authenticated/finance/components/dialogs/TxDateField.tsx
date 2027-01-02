import { useEffect, useRef } from 'react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { BACKDATE_LIMIT_DAYS } from '@crm/shared'
import { AnimatePresence, m, useReducedMotion } from 'motion/react'
import { getApiErrorCode, getApiErrorMessage } from '@/lib/axios-utils'
import { cn } from '@/lib/utils'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { DatePickerField } from '@/components/ui/date-picker'
import { FIELD, FIELD_ERROR, FIELD_LABEL } from './create-transaction/shared'

// A module-level `msg` plural, not the `plural()` macro: the latter breaks under
// Stryker instrumentation (see DropDashboard). `days` is the server's window.
export const REASON_PLACEHOLDER = msg`Для дат давніших за {days, plural, one {# день} few {# дні} many {# днів} other {# дня}}`

const REASON_HINT = msg`Дату змінено більш ніж на {days, plural, one {# день} few {# дні} many {# днів} other {# дня}}. Вкажіть причину.`

interface TxDateFieldProps {
  value: string
  stored: string
  reason: string
  onChange: (txDate: string) => void
  onReasonChange: (reason: string) => void
  /** The reason is missing: mark the field and focus it. */
  invalid?: boolean
  /** The day is older than the server's window: it takes the date with a reason only. */
  required: boolean
  errorMessage?: string | null | undefined
  /** The server refused the date itself. */
  dateError?: string | undefined
  /** On-chain, company-funded or settled row: the server refuses any date change. */
  locked?: boolean
}

const LOCKED_NOTE_ID = 'admin-edit-tx-date-locked-note-text'
const DATE_ERROR_ID = 'admin-edit-tx-date-error-text'
const REASON_HINT_ID = 'admin-edit-tx-date-reason-hint'
const REASON_ERROR_ID = 'admin-edit-tx-date-reason-error'

export const isReasonRequiredError = (err: unknown) =>
  getApiErrorCode(err) === 'FINANCE_TX_DATE_EDIT_REASON_REQUIRED'

const DATE_REFUSALS = new Set<string | null | undefined>([
  'FINANCE_DATE_FORMAT_INVALID',
  'FINANCE_TX_DATE_INVALID',
  'FINANCE_TX_DATE_IN_FUTURE',
  'FINANCE_TX_DATE_TOO_OLD',
])
/** The text of a refusal whose code names the date, for the field itself; else nothing. */
export const dateRefusal = (err: unknown): string | undefined =>
  DATE_REFUSALS.has(getApiErrorCode(err)) ? getApiErrorMessage(err) : undefined

/**
 * Business date of the transaction. The reason input appears only once the day
 * differs from the stored one: the server asks for it when the new date is
 * older than the backdating window and rejects otherwise.
 */
export function TxDateField({
  value,
  stored,
  reason,
  onChange,
  onReasonChange,
  invalid = false,
  required,
  errorMessage,
  dateError,
  locked = false,
}: TxDateFieldProps) {
  const { i18n } = useLingui()
  const changed = !locked && !!value && value !== stored
  const shouldReduceMotion = useReducedMotion()
  const reasonRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (invalid) reasonRef.current?.focus()
  }, [invalid])

  return (
    <div className="space-y-1.5">
      <Label htmlFor="admin-edit-tx-date-trigger" className={FIELD_LABEL}>
        <Trans>Дата</Trans>
      </Label>
      <DatePickerField
        id="admin-edit-tx-date-trigger"
        value={value}
        onChange={onChange}
        className={FIELD}
        data-testid="admin-edit-tx-date"
        disabled={locked}
        {...(locked && { 'aria-describedby': LOCKED_NOTE_ID })}
        {...(dateError && { 'aria-describedby': DATE_ERROR_ID, 'aria-invalid': true })}
      />
      {dateError && (
        <p id={DATE_ERROR_ID} data-testid="admin-edit-tx-date-error" className={FIELD_ERROR}>
          {dateError}
        </p>
      )}
      {locked && (
        <p
          id={LOCKED_NOTE_ID}
          data-testid="admin-edit-tx-date-locked-note"
          className="text-xs text-muted-foreground"
        >
          <Trans>
            Дату не можна змінити: оплата прив’язана до переказу в блокчейні, оплачена з колишнього
            рахунку компанії або вже має розрахунки
          </Trans>
        </p>
      )}
      <AnimatePresence initial={false}>
        {changed && (
          <m.div
            key="admin-edit-tx-date-reason"
            initial={{ opacity: 0, height: 0, y: -4 }}
            animate={{ opacity: 1, height: 'auto', y: 0 }}
            {...(!shouldReduceMotion && { exit: { opacity: 0, height: 0, y: -4 } })}
            transition={{ duration: shouldReduceMotion ? 0 : 0.18, ease: [0.16, 1, 0.3, 1] }}
            className="-mx-0.5 -mb-0.5 space-y-1.5 overflow-hidden px-0.5 pb-0.5"
            data-testid="admin-edit-tx-date-reason"
          >
            <Label htmlFor="admin-edit-tx-date-reason-field" className={FIELD_LABEL}>
              {required ? (
                <Trans>Причина зміни дати (обов’язково)</Trans>
              ) : (
                <Trans>Причина зміни дати (необов’язково)</Trans>
              )}
            </Label>
            <Input
              id="admin-edit-tx-date-reason-field"
              ref={reasonRef}
              aria-invalid={invalid || undefined}
              aria-required={required}
              aria-describedby={
                invalid && errorMessage ? REASON_ERROR_ID : required ? REASON_HINT_ID : undefined
              }
              value={reason}
              onChange={(e) => onReasonChange(e.target.value)}
              maxLength={500}
              data-testid="admin-edit-tx-date-reason-input"
              placeholder={i18n._(REASON_PLACEHOLDER.id, { days: BACKDATE_LIMIT_DAYS })}
              className={cn(FIELD, invalid && 'border-destructive focus-visible:ring-destructive')}
            />
            {invalid && errorMessage ? (
              <p
                id={REASON_ERROR_ID}
                role="alert"
                data-testid="admin-edit-tx-date-reason-error"
                className={FIELD_ERROR}
              >
                {errorMessage}
              </p>
            ) : (
              required && (
                <p id={REASON_HINT_ID} className="text-[13px] text-muted-foreground">
                  {i18n._(REASON_HINT.id, { days: BACKDATE_LIMIT_DAYS })}
                </p>
              )
            )}
          </m.div>
        )}
      </AnimatePresence>
    </div>
  )
}
