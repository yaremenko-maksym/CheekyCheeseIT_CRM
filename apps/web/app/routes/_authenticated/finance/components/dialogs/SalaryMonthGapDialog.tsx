import { useState } from 'react'
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import { formatMonthLabel, type SalaryMonthGapReceiverDto } from '@crm/shared'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { useLocale } from '@/lib/i18n'
import { useOneAtATime } from '@/hooks/use-one-at-a-time'
import { CashPartiesLoadError } from '@/components/finance/CashPartiesLoadError'
import { WriteButton, WriteDialogFooter } from '@/components/finance/WriteDialog'
import { useLoadError } from '@/hooks/use-load-error'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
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
  DialogTitle,
  DialogDescription,
} from '@/components/ui/crm-dialog'
import { financeApi } from '../../api'
import { fmtAmount } from '../../constants'
import { useFormSession } from '../../hooks/useFormSession'
import { ROW_WRITE_NETWORK_MODE, isUnknownOutcome, trackRowWrite } from '../../row-writes'
import { RowWriteAlert } from '../RowWriteAlert'
import { UnknownNotice } from '../UnknownNotice'
import { defaultSalaryMonth } from './create-transaction/shared'

// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const BODY = 'pb-4'

/** A person without a resolvable salary is only listed: the accrual never invents an amount. */
const canAccrue = (receiver: SalaryMonthGapReceiverDto) => receiver.reason === null

/**
 * ADMIN-only: who has no salary accrued for a finished month and why, and the accrual run again for
 * that month. The page renders it for ADMIN and the API refuses everyone else.
 */
export function SalaryMonthGapDialog({ onClose }: { onClose: () => void }) {
  // The last finished month, the one the monthly accrual covers; a later one is never due yet.
  const [lastMonth] = useState(() => defaultSalaryMonth())
  const [month, setMonth] = useState(lastMonth)

  return (
    // Without a trigger the dialog only ever asks to close.
    <Dialog open onOpenChange={onClose}>
      {/* One height for every month and state: the window stands still when the list comes. */}
      <CrmDialogContent maxWidth="sm:max-w-lg" className="h-160" data-testid="salary-gap-dialog">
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
            // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
            triggerClassName="h-9 text-sm pointer-coarse:h-11 pointer-coarse:text-base"
            data-testid="salary-gap-month"
          />
        </div>
        {/* One panel per month: an answer for one month never touches the view of another. */}
        <MonthGap key={month} month={month} onClose={onClose} />
      </CrmDialogContent>
    </Dialog>
  )
}

function MonthGap({ month, onClose }: { month: string; onClose: () => void }) {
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

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['transactions'] })
    void qc.invalidateQueries({ queryKey: ['finance-summary'] })
  }
  const mutationKey = ['salary-month-backfill', month]
  const backfill = useOneAtATime(
    useMutation({
      mutationKey,
      // Run even offline, so that `trackRowWrite` refuses; the default would queue it.
      networkMode: ROW_WRITE_NETWORK_MODE,
      // It has no row to mark yet: only the refusal offline and the lost answer are shared.
      mutationFn: (_sent: { isCurrent: () => boolean }) =>
        trackRowWrite([], () => financeApi.backfillSalaryMonth(month)),
      onSuccess: (report) => {
        setConfirmOpen(false)
        qc.setQueryData(queryKey, report)
        refresh()
        // A person without a salary is still not accrued, so the month is not done.
        const left = report.missing.length
        if (left > 0)
          toast.warning(t`Не всі зарплати за ${monthLabel} нараховано. Ще без нарахування: ${left}`)
        else toast.success(t`Зарплати за ${monthLabel} нараховано`)
      },
      onError: (err, sent) => {
        const isUnknown = isUnknownOutcome(err)
        if (isUnknown) {
          setConfirmOpen(false)
          refresh()
        }
        // The panel that sent it says it itself; without that panel only a message can.
        if (sent.isCurrent()) return
        const reason = getApiErrorMessage(err, t`Спробуйте ще раз трохи пізніше.`)
        toast.error(
          isUnknown
            ? t`Зарплати за ${monthLabel}: невідомо, чи їх нараховано. Відкрийте «Пропущені зарплати», щоб перевірити.`
            : t`Зарплати за ${monthLabel} не нараховано. ${reason}`,
        )
      },
    }),
  )
  const startWrite = useFormSession(month, backfill.reset)
  // Counts a request sent before the month or the window was reopened too.
  const running = useIsMutating({ mutationKey }) > 0
  const isUnknown = isUnknownOutcome(backfill.error)

  // Stryker disable next-line ArrayDeclaration: a text put in the empty list has no `reason`, so the filter drops it
  const missing = gap.data?.missing ?? []
  const due = missing.filter(canAccrue)
  const accruable = due.length
  const amountsNote = t`Суми беруться із зарплат, які діють сьогодні, а не в обраному місяці.`
  const failure = (
    <RowWriteAlert
      error={backfill.error}
      fallback={t`Не вдалося нарахувати зарплати`}
      testId="salary-gap-write-error"
    />
  )

  const body = () => {
    // A failed refresh keeps the list that is already loaded.
    if (!gap.data && gapError)
      return (
        <CrmDialogBody className={BODY}>
          <CashPartiesLoadError
            testId="salary-gap-error"
            message={getApiErrorMessage(gapError, t`Не вдалося завантажити пропущені зарплати`)}
            retrying={gap.isFetching}
            onRetry={() => void gap.refetch()}
          />
        </CrmDialogBody>
      )
    if (!gap.data)
      return (
        <CrmDialogBody
          // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
          className={`space-y-2 ${BODY}`}
          aria-busy
          data-testid="salary-gap-loading"
        >
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-14 rounded-lg" />
          ))}
        </CrmDialogBody>
      )
    if (missing.length === 0)
      return (
        <CrmDialogBody className={BODY}>
          <p
            className="py-8 text-center text-sm text-muted-foreground"
            data-testid="salary-gap-empty"
          >
            <Trans>Пропущених зарплат за {monthLabel} не знайдено</Trans>
          </p>
        </CrmDialogBody>
      )
    return (
      <CrmDialogBody className={BODY}>
        <p className="pb-2 text-xs text-muted-foreground" data-testid="salary-gap-amounts-note">
          {amountsNote}
        </p>
        <ul className="divide-y divide-border/50" data-testid="salary-gap-list">
          {missing.map((r) => (
            <li
              key={r.userId}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 py-3 text-sm"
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
                {r.reason === 'MISSING_MONTHLY_SALARY' && (
                  <p className="text-xs leading-5 text-amber-300">
                    <Trans>Не вказано місячну зарплату</Trans>
                  </p>
                )}
              </div>
              {r.expectedAmount !== null && (
                <p className="font-medium tabular-nums">{fmtAmount(r.expectedAmount, 'USD')}</p>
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
    )
  }

  return (
    <>
      {body()}
      {/* Beside the button that it is about, not at the end of a list that scrolls. */}
      <div className="shrink-0 border-t border-border/50 px-6 py-3 empty:hidden">
        {isUnknown && accruable > 0 && (
          <UnknownNotice
            testId="salary-gap-unknown"
            advice={t`Оновіть список: він покаже, кому ще не нараховано. Не повторюйте дію, доки список не оновиться.`}
            onCheck={async () => !(await gap.refetch()).isError}
            onAcknowledge={backfill.reset}
          />
        )}
        {!confirmOpen && failure}
      </div>
      <WriteDialogFooter>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onClose}
          aria-label={t`Закрити вікно пропущених зарплат`}
          data-testid="salary-gap-close"
        >
          <Trans>Закрити</Trans>
        </Button>
        {accruable > 0 && (
          <WriteButton
            type="button"
            size="sm"
            isPending={running}
            pendingText={t`Нараховуємо`}
            disabled={isUnknown}
            onClick={() => {
              backfill.reset()
              setConfirmOpen(true)
            }}
            data-testid="salary-gap-backfill"
          >
            {t`Нарахувати зарплати (${accruable})`}
          </WriteButton>
        )}
      </WriteDialogFooter>
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent
          quietStart
          className="w-[calc(100%-1.5rem)] rounded-lg bg-card sm:max-w-[440px]"
        >
          <AlertDialogHeader className="text-left">
            <AlertDialogTitle className="text-base">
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
          {failure}
          {/* Equal halves from 640; on the phone the action stands above the way back. */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <AlertDialogCancel
              // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
              className="order-2 mt-0 min-h-11 sm:order-1 [@media(pointer:fine)]:min-h-9"
            >
              <Trans>Скасувати</Trans>
            </AlertDialogCancel>
            <WriteButton
              type="button"
              isPending={running}
              pendingText={t`Нараховуємо`}
              onClick={() => backfill.mutate({ isCurrent: startWrite() })}
              // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
              className="order-1 min-h-11 sm:order-2 [@media(pointer:fine)]:min-h-9"
              data-testid="salary-gap-backfill-confirm"
            >
              <Trans>Нарахувати</Trans>
            </WriteButton>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
