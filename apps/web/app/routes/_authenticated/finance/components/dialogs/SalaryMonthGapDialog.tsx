import { useState } from 'react'
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import { formatMonthLabel, type SalaryMonthGapReceiverDto } from '@crm/shared'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { useLocale } from '@/lib/i18n'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { CashPartiesLoadError } from '@/components/finance/CashPartiesLoadError'
import { useLoadError } from '@/hooks/use-load-error'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { MonthPickerField } from '@/components/ui/month-picker'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'
import { Skeleton } from '@/components/ui/skeleton'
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
import { defaultSalaryMonth } from './create-transaction/shared'

/** A person without a resolvable salary is only listed: the accrual never invents an amount. */
const canAccrue = (receiver: SalaryMonthGapReceiverDto) => receiver.reason === null

/**
 * ADMIN-only: who has no salary accrued for a finished month and why, and the accrual run again for
 * that month. The page renders it for ADMIN and the API refuses everyone else.
 */
export function SalaryMonthGapDialog({ onClose }: { onClose: () => void }) {
  const { t } = useLingui()
  // The last finished month, the one the monthly accrual covers; a later one is never due yet.
  const [lastMonth] = useState(() => defaultSalaryMonth())
  const [month, setMonth] = useState(lastMonth)

  return (
    // Without a trigger the dialog only ever asks to close.
    <Dialog open onOpenChange={onClose}>
      <CrmDialogContent maxWidth="sm:max-w-lg" data-testid="salary-gap-dialog">
        <CrmDialogHeader>
          <DialogTitle className="text-base">
            <Trans>Пропущені зарплати</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>Джуніори та HR, яким не нараховано зарплату за місяць</Trans>
          </DialogDescription>
        </CrmDialogHeader>
        <div className="shrink-0 px-6 pb-4">
          <MonthPickerField
            value={month}
            onChange={setMonth}
            maxMonth={lastMonth}
            triggerClassName="max-lg:min-h-11"
            data-testid="salary-gap-month"
          />
        </div>
        {/* One panel per month: an answer for one month never touches the view of another. */}
        <MonthGap key={month} month={month} />
        <CrmDialogFooter className="border-t-0 pt-0">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            className="max-lg:min-h-11"
            aria-label={t`Закрити вікно пропущених зарплат`}
            data-testid="salary-gap-close"
          >
            <Trans>Закрити</Trans>
          </Button>
        </CrmDialogFooter>
      </CrmDialogContent>
    </Dialog>
  )
}

function MonthGap({ month }: { month: string }) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const qc = useQueryClient()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const monthLabel = formatMonthLabel(month, locale)

  // Under the `finance-summary` prefix: every money write refreshes it, and it is never persisted.
  const queryKey = ['finance-summary', 'salary-month-gap', month]
  const gap = useQuery({
    queryKey,
    queryFn: () => financeApi.getSalaryMonthGap(month),
    networkMode: 'always',
  })
  const gapError = useLoadError(gap)

  const mutationKey = ['salary-month-backfill', month]
  const backfill = useOneAtATime(
    useMutation({
      mutationKey,
      mutationFn: () => financeApi.backfillSalaryMonth(month),
      onSuccess: (report) => {
        qc.setQueryData(queryKey, report)
        void qc.invalidateQueries({ queryKey: ['transactions'] })
        void qc.invalidateQueries({ queryKey: ['finance-summary'] })
        // A person without a salary is still not accrued, so the month is not done.
        const left = report.missing.length
        if (left > 0)
          toast.warning(t`Не всі зарплати за ${monthLabel} нараховано. Ще без нарахування: ${left}`)
        else toast.success(t`Зарплати за ${monthLabel} нараховано`)
      },
      onError: (err) => toast.error(getApiErrorMessage(err, t`Не вдалося нарахувати зарплати`)),
    }),
  )
  // Counts a request sent before the month or the window was reopened too.
  const running = useIsMutating({ mutationKey }) > 0

  // A failed refresh keeps the list that is already loaded.
  if (!gap.data && gapError) {
    return (
      <CrmDialogBody className="pb-4 max-lg:[&_button]:min-h-11">
        <CashPartiesLoadError
          testId="salary-gap-error"
          message={getApiErrorMessage(gapError, t`Не вдалося завантажити пропущені зарплати`)}
          retrying={gap.isFetching}
          onRetry={() => void gap.refetch()}
        />
      </CrmDialogBody>
    )
  }
  if (!gap.data) {
    return (
      <CrmDialogBody className="space-y-2 pb-4" aria-busy data-testid="salary-gap-loading">
        {Array.from({ length: 3 }).map((_, i) => (
          <Skeleton key={i} className="h-14 rounded-lg" />
        ))}
      </CrmDialogBody>
    )
  }

  const { missing } = gap.data
  if (missing.length === 0) {
    return (
      <CrmDialogBody className="pb-4">
        <p
          className="py-8 text-center text-sm text-muted-foreground"
          data-testid="salary-gap-empty"
        >
          <Trans>Пропущених зарплат за {monthLabel} не знайдено</Trans>
        </p>
      </CrmDialogBody>
    )
  }

  const due = missing.filter(canAccrue)
  const accruable = due.length
  const amountsNote = t`Суми беруться із зарплат, які діють сьогодні, а не в обраному місяці.`
  return (
    <>
      <CrmDialogBody className="pb-4">
        <p className="pb-2 text-xs text-muted-foreground" data-testid="salary-gap-amounts-note">
          {amountsNote}
        </p>
        <ul className="divide-y divide-border/50" data-testid="salary-gap-list">
          {missing.map((r) => (
            <li
              key={r.userId}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3 text-sm"
              data-testid={`salary-gap-row-${r.userId}`}
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium [overflow-wrap:anywhere]">{r.displayName}</span>
                  <Badge variant="outline">{i18n._(ROLE_LABEL_MESSAGES[r.role])}</Badge>
                </div>
                {r.projectName && (
                  <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                    {r.projectName}
                  </p>
                )}
              </div>
              {r.expectedAmount !== null && (
                <p className="font-medium tabular-nums">{fmtAmount(r.expectedAmount, 'USD')}</p>
              )}
              {r.reason === 'MISSING_MONTHLY_SALARY' && (
                <p className="text-xs text-amber-400">
                  <Trans>Не вказано місячну зарплату</Trans>
                </p>
              )}
            </li>
          ))}
        </ul>
        {accruable < missing.length && (
          <p className="pt-2 text-xs text-muted-foreground" data-testid="salary-gap-no-salary-hint">
            <Trans>
              Щоб нарахувати зарплату тим, у кого її не вказано, спершу додайте суму в профілі.
            </Trans>
          </p>
        )}
      </CrmDialogBody>
      {accruable > 0 && (
        <div className="shrink-0 border-t border-border/50 px-6 pt-4 pb-2">
          <Button
            type="button"
            className="w-full max-lg:min-h-11"
            disabled={running}
            onClick={() => setConfirmOpen(true)}
            data-testid="salary-gap-backfill"
          >
            {running ? t`Нараховуємо…` : t`Нарахувати зарплати (${accruable})`}
          </Button>
        </div>
      )}
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <Trans>Нарахувати зарплати за {monthLabel}?</Trans>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <Trans>
                З’являться нові зарплати, що очікують на виплату: {accruable}. Гроші при цьому не
                списуються.
              </Trans>{' '}
              {amountsNote} <Trans>Кожен отримає сповіщення.</Trans>
            </AlertDialogDescription>
            <p
              className="max-h-40 overflow-y-auto text-sm [overflow-wrap:anywhere]"
              tabIndex={0}
              data-testid="salary-gap-confirm-names"
            >
              {due.map((r) => r.displayName).join(', ')}
            </p>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="max-lg:min-h-11">
              <Trans>Скасувати</Trans>
            </AlertDialogCancel>
            <AlertDialogAction
              className="max-lg:min-h-11"
              disabled={running}
              onClick={() => backfill.mutate()}
              data-testid="salary-gap-backfill-confirm"
            >
              <Trans>Нарахувати</Trans>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
