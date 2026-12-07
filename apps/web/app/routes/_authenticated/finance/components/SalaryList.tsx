import { useLingui } from '@lingui/react/macro'
import { formatMonthLabel, type TransactionDto } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { ListRow } from '@/components/ui/list-row'
import { RowSkeleton } from '@/components/ui/skeletons'
import { formatAmount } from '@/lib/format-amount'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { STATUS_COLORS, STATUS_LABEL_MESSAGES, TYPE_LABEL_MESSAGES } from '../constants'
import { ColdOfflineState, StaleDataNotice, useOnline } from './ListStateNotices'
import { LIST_CARD } from './TransactionList'

export interface SalaryListProps {
  /** The viewer's own salaries, newest month first. */
  rows: TransactionDto[]
  loading: boolean
  /** The first load failed and nothing is cached. */
  error: boolean
  onRetry: () => void
  /** `dataUpdatedAt` of the list query; 0 / absent = nothing cached (§9.3 cold offline). */
  updatedAt?: number
  onDetail: (tx: TransactionDto) => void
  /** JUNIOR names the project on line 2; HR does not (§5). */
  showProject: boolean
}

/** HR / JUNIOR on phone and tablet (§5): no search, no chips; one card of salary rows by month. */
export function SalaryList({
  rows,
  loading,
  error,
  onRetry,
  updatedAt,
  onDetail,
  showProject,
}: SalaryListProps) {
  const { t, i18n } = useLingui()
  const online = useOnline()
  // A cached empty result is data too (`dataUpdatedAt` set), as on the main list (SOL3-L-2).
  const cached = !!updatedAt || rows.length > 0
  const locale = useLocale()
  const paidOn = new Intl.DateTimeFormat(locale, {
    day: '2-digit',
    month: '2-digit',
    timeZone: 'UTC',
  })

  let body: React.ReactNode
  // §9.3 cold offline: nothing cached and no connection; a paused first load is not a skeleton.
  if (!online && !cached) {
    body = <ColdOfflineState onRetry={onRetry} />
  } else if (loading) {
    body = (
      <div role="status" aria-label={t`Завантаження виплат`}>
        <ul className={LIST_CARD}>
          {Array.from({ length: 4 }, (_, i) => (
            <li key={i}>
              <RowSkeleton />
            </li>
          ))}
        </ul>
      </div>
    )
  } else if (error && !cached) {
    body = (
      <div role="alert" className="flex flex-col items-start gap-2 py-6">
        <p className="text-base font-medium">{t`Не вдалося завантажити виплати`}</p>
        <p className="text-sm text-muted-foreground">
          {t`Сервер не відповів. Нічого не змінено. Спробуйте ще раз.`}
        </p>
        <Button className="mt-2 h-11" onClick={onRetry}>
          {t`Спробувати ще`}
        </Button>
      </div>
    )
  } else if (rows.length === 0) {
    body = <p className="py-6 text-base font-medium">{t`Зарплат ще немає`}</p>
  } else {
    body = (
      <ul className={LIST_CARD}>
        {rows.map((tx) => (
          <li key={tx.id} data-testid="salary-list-row">
            <ListRow
              title={tx.salaryMonth ? formatMonthLabel(tx.salaryMonth, locale) : t`Без місяця`}
              meta={
                <span className="text-emerald-400">{`+${formatAmount(tx.amount, tx.currency)}`}</span>
              }
              type={i18n._(TYPE_LABEL_MESSAGES[tx.type])}
              project={showProject ? (tx.projectName ?? undefined) : undefined}
              trailing={
                tx.status !== 'PAID' ? (
                  <span
                    className={cn(
                      // Stryker disable next-line StringLiteral: pill shape classes only; jsdom computes no layout, the per-width fidelity review checks them
                      'rounded-full border px-2 text-xs leading-5',
                      STATUS_COLORS[tx.status],
                    )}
                  >
                    {i18n._(STATUS_LABEL_MESSAGES[tx.status])}
                  </span>
                ) : tx.txDate ? (
                  <span className="tabular-nums text-muted-foreground">
                    {paidOn.format(new Date(tx.txDate))}
                  </span>
                ) : undefined
              }
              onPress={() => onDetail(tx)}
            />
          </li>
        ))}
      </ul>
    )
  }

  return (
    <div data-testid="salary-list" className="flex w-full flex-col px-4 pb-4 sm:max-w-[560px]">
      {cached ? (
        // §9.3 over cached rows: offline, or a failed refetch, names the data's age.
        <StaleDataNotice
          offline={!online}
          failed={error && !loading}
          updatedAt={updatedAt ?? 0}
          onRetry={onRetry}
        />
      ) : null}
      {body}
    </div>
  )
}
