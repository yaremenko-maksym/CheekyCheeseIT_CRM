import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import {
  formatMonthLabel,
  type TransactionDto,
  type TransactionManagerAttributionBody,
} from '@crm/shared'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { focusFirstInvalidInDialog } from '@/lib/focus-first-invalid'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { CashPartiesLoadError } from '@/components/finance/CashPartiesLoadError'
import { useLoadError } from '@/hooks/use-load-error'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Dialog,
  CrmDialogContent,
  CrmDialogHeader,
  CrmDialogBody,
  CrmDialogFooter,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/crm-dialog'
import { financeApi } from '../../api'
import { fmtAmount } from '../../constants'
import { formatTxOrCreated } from '../../utils/tx-date'
import { useAllUsers } from '../transaction-row/manager-attribution'

const NO_MANAGER = 'none'

/** A whole percent 0-100, or null when the text is not one. */
function parsePercent(text: string): number | null {
  return /^\d{1,3}$/.test(text) && Number(text) <= 100 ? Number(text) : null
}

/**
 * ADMIN-only: which manager an unpaid junior salary or a manager settlement counts for, and at
 * what percent. The form opens with the values stored now.
 */
export function ManagerAttributionDialog({
  tx,
  onClose,
}: {
  tx: TransactionDto | null
  onClose: () => void
}) {
  // One form per row: a request sent for one row never touches the form of the next.
  return tx && <AttributionForm key={tx.id} tx={tx} onClose={onClose} />
}

function AttributionForm({ tx, onClose }: { tx: TransactionDto; onClose: () => void }) {
  const { t } = useLingui()
  const locale = useLocale()
  const qc = useQueryClient()
  const [picked, setPicked] = useState('')
  const [percentText, setPercentText] = useState(String(tx.managerSharePercent ?? ''))
  const [submitted, setSubmitted] = useState(false)

  const users = useAllUsers()
  const usersError = useLoadError(users)
  // Stryker disable next-line ArrayDeclaration: a text put in the empty list has no role, so the filter drops it
  const managers = (users.data ?? []).filter((u) => u.role === 'MANAGER')
  // A settlement always keeps a manager; only a salary may be left without one.
  const canClear = tx.type === 'SALARY'
  // The API takes an active manager only, so a stored one who is not in the list cannot stay chosen.
  const stored = managers.find((u) => u.id === tx.managerId)?.id
  const isStoredGone = !!users.data && !!tx.managerId && !stored
  const choice = picked || (stored ?? (canClear && tx.managerId === null ? NO_MANAGER : ''))
  const noManager = choice === NO_MANAGER
  const percent = parsePercent(percentText.trim())
  const isUnchanged =
    !!choice &&
    (noManager ? null : choice) === tx.managerId &&
    (noManager || (percent !== null && percent === tx.managerSharePercent))
  const managerError = submitted && !choice
  const percentError = submitted && !!choice && !noManager && percent === null

  // The date tells apart two settlements of one amount, which have neither a receiver nor a month.
  const subject = [
    tx.receiverName,
    tx.salaryMonth && formatMonthLabel(tx.salaryMonth, locale),
    tx.projectName,
    formatTxOrCreated(tx.txDate, tx.createdAt, locale),
    fmtAmount(tx.amount, tx.currency),
  ]
    .filter(Boolean)
    .join(' · ')

  const save = useOneAtATime(
    useMutation({
      mutationFn: (body: TransactionManagerAttributionBody) =>
        financeApi.setManagerAttribution(tx.id, body),
      // On the mutation itself: the outcome is reported even if this form is gone by then.
      onSuccess: () => {
        toast.success(t`Менеджера транзакції змінено: ${subject}`)
        void qc.invalidateQueries({ queryKey: ['transactions'] })
        void qc.invalidateQueries({ queryKey: ['finance-summary'] })
      },
      onError: (err) => toast.error(getApiErrorMessage(err, t`Не вдалося змінити менеджера`)),
    }),
  )

  const submit = () => {
    setSubmitted(true)
    if (!choice || (!noManager && percent === null)) {
      focusFirstInvalidInDialog()
      return
    }
    save.mutate(
      noManager
        ? { managerId: null, managerSharePercent: null }
        : { managerId: choice, managerSharePercent: percent },
      // Per call, so it runs only while the form that sent the request is still open.
      {
        onSuccess: onClose,
        // The disabled button dropped the focus out of the window.
        // Stryker disable next-line OptionalChaining: this runs only while the form is mounted, and the form is inside the window
        onError: () => document.querySelector<HTMLElement>('[role="dialog"]')?.focus(),
      },
    )
  }

  return (
    // Without a trigger the dialog only ever asks to close.
    <Dialog open onOpenChange={onClose}>
      <CrmDialogContent maxWidth="sm:max-w-md" data-testid="manager-attribution-dialog">
        <CrmDialogHeader>
          <DialogTitle className="text-base">
            <Trans>Змінити менеджера</Trans>
          </DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">{subject}</DialogDescription>
        </CrmDialogHeader>
        <form
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <CrmDialogBody className="space-y-4 pb-4 max-lg:[&_button]:min-h-11">
            {!users.data && usersError ? (
              <CashPartiesLoadError
                testId="manager-attribution-load-error"
                message={t`Не вдалося завантажити менеджерів`}
                retrying={users.isFetching}
                onRetry={() => void users.refetch()}
              />
            ) : (
              <div className="space-y-1.5">
                <Label htmlFor="manager-attribution-manager" className="text-xs">
                  <Trans>Менеджер</Trans>
                </Label>
                <Select
                  value={choice}
                  onValueChange={setPicked}
                  disabled={users.isPending || save.isPending}
                >
                  <SelectTrigger
                    id="manager-attribution-manager"
                    className={cn('max-lg:min-h-11', managerError && 'border-destructive')}
                    aria-invalid={managerError}
                    aria-describedby={
                      managerError ? 'manager-attribution-manager-error' : undefined
                    }
                    data-testid="manager-attribution-manager-trigger"
                  >
                    <SelectValue
                      placeholder={
                        users.isPending ? (
                          <Trans context="loading data">Завантаження…</Trans>
                        ) : (
                          t`Виберіть менеджера`
                        )
                      }
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {canClear && (
                      <SelectItem value={NO_MANAGER} className="max-lg:min-h-11">
                        <Trans>Без менеджера</Trans>
                      </SelectItem>
                    )}
                    {managers.map((u) => (
                      <SelectItem key={u.id} value={u.id} className="max-lg:min-h-11">
                        {u.displayName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {managerError && (
                  <p
                    id="manager-attribution-manager-error"
                    role="alert"
                    className="text-xs text-destructive"
                  >
                    <Trans>Виберіть менеджера</Trans>
                  </p>
                )}
                {isStoredGone && !picked && managers.length > 0 && (
                  <p className="text-xs text-muted-foreground">
                    <Trans>Поточного менеджера немає серед активних. Виберіть іншого.</Trans>
                  </p>
                )}
                {users.data && managers.length === 0 && (
                  <p className="text-xs text-muted-foreground">
                    <Trans>Активних менеджерів немає</Trans>
                  </p>
                )}
              </div>
            )}

            {choice && !noManager && (
              <div className="space-y-1.5">
                <Label htmlFor="manager-attribution-percent" className="text-xs">
                  <Trans>Частка менеджера (%)</Trans>
                </Label>
                <Input
                  id="manager-attribution-percent"
                  value={percentText}
                  onChange={(e) => setPercentText(e.target.value)}
                  disabled={save.isPending}
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="off"
                  aria-invalid={percentError}
                  aria-describedby="manager-attribution-percent-hint"
                  className="max-lg:min-h-11"
                  data-testid="manager-attribution-percent-input"
                />
                <p
                  id="manager-attribution-percent-hint"
                  role={percentError ? 'alert' : undefined}
                  className={cn(
                    'text-xs',
                    percentError ? 'text-destructive' : 'text-muted-foreground',
                  )}
                >
                  <Trans>Ціле число від 0 до 100</Trans>
                </p>
              </div>
            )}
          </CrmDialogBody>
          <CrmDialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              className="max-lg:min-h-11"
              data-testid="manager-attribution-cancel"
            >
              <Trans>Скасувати</Trans>
            </Button>
            <Button
              type="submit"
              disabled={!users.data || isUnchanged || save.isPending}
              className="max-lg:min-h-11"
              data-testid="manager-attribution-save"
            >
              {save.isPending ? t`Збереження…` : t`Зберегти`}
            </Button>
          </CrmDialogFooter>
        </form>
      </CrmDialogContent>
    </Dialog>
  )
}
