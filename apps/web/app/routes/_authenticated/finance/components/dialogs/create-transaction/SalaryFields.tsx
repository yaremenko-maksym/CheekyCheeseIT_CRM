import { Trans, useLingui } from '@lingui/react/macro'
import { cn } from '@/lib/utils'
import { Label } from '@/components/ui/label'
import { MonthPickerField } from '@/components/ui/month-picker'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { CashPartiesLoadError } from '@/components/finance/CashPartiesLoadError'
import { FIELD, FIELD_ERROR, FIELD_LABEL, type UserOption } from './shared'

// Salary — receiver + month.
export function SalaryFields({
  receiverId,
  setReceiverId,
  clearFieldError,
  fieldErrors,
  salaryTargets,
  salaryTargetsLoadFailed,
  onRetrySalaryTargets,
  salaryMonth,
  setSalaryMonth,
  minMonth,
}: {
  receiverId: string
  setReceiverId: (v: string) => void
  clearFieldError: (field: string) => void
  fieldErrors: Record<string, string>
  salaryTargets: UserOption[]
  salaryTargetsLoadFailed: boolean
  onRetrySalaryTargets: () => void
  salaryMonth: string
  setSalaryMonth: (v: string) => void
  minMonth: string | undefined
}) {
  const { t } = useLingui()
  return (
    <div className="space-y-1.5">
      <div className="space-y-4" data-testid="create-transaction-salary-grid">
        <div className="space-y-1.5">
          <Label className={FIELD_LABEL}>
            <Trans>Співробітник</Trans>
          </Label>
          <Select
            value={receiverId}
            onValueChange={(v) => {
              setReceiverId(v)
              clearFieldError('receiver')
            }}
          >
            <SelectTrigger
              className={cn(FIELD, fieldErrors.receiver && 'border-destructive')}
              aria-invalid={!!fieldErrors.receiver}
              data-testid="create-transaction-receiver-trigger"
            >
              <SelectValue
                placeholder={
                  // Stryker disable next-line StringLiteral: unselected-state placeholder — the empty-selection case is asserted via `create-transaction-error-receiver`'s message, not this generic placeholder.
                  t`Виберіть співробітника`
                }
              />
            </SelectTrigger>
            <SelectContent>
              {salaryTargets.map((u) => (
                <SelectItem key={u.id} value={u.id}>
                  {u.displayName}
                  <span className="ml-1 text-[10px] text-muted-foreground">({u.role})</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {salaryTargetsLoadFailed && (
            <CashPartiesLoadError
              testId="create-transaction-salary-recipients-error"
              message={<Trans>Не вдалося завантажити список співробітників.</Trans>}
              onRetry={onRetrySalaryTargets}
            />
          )}
        </div>
        <div className="space-y-1.5">
          <Label
            id="create-transaction-salary-month-label"
            htmlFor="create-transaction-salary-month-trigger"
            className={FIELD_LABEL}
          >
            <Trans>Місяць</Trans>
          </Label>
          <MonthPickerField
            id="create-transaction-salary-month-trigger"
            aria-labelledby="create-transaction-salary-month-label"
            value={salaryMonth}
            onChange={setSalaryMonth}
            minMonth={minMonth}
            triggerClassName={FIELD}
            data-testid="create-transaction-salary-month"
          />
        </div>
      </div>
      {fieldErrors.receiver && (
        <p className={FIELD_ERROR} data-testid="create-transaction-error-receiver">
          {fieldErrors.receiver}
        </p>
      )}
    </div>
  )
}
