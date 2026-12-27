import { useLingui } from '@lingui/react/macro'
import { formatMonthLabel } from '@crm/shared'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { fmtAmount, STATUS_COLORS, statusLabelMessage } from '../constants'
import { formatTxOrCreated } from '../utils/tx-date'
import { CopyHashButton } from './CopyHashButton'
import { ReadState } from './ListStateNotices'
import type { SalaryListProps } from './SalaryList'

/** HR / JUNIOR on the desktop: their own salaries. The hash wraps in full, it is never cut. */
export function SalaryTable({
  rows,
  loading,
  isSkeletonShown,
  error,
  onRetry,
  updatedAt,
  onDetail,
  showProject,
  showHash,
}: SalaryListProps & { isSkeletonShown: boolean; showHash: boolean }) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const periodOf = (tx: (typeof rows)[number]) =>
    tx.salaryMonth
      ? formatMonthLabel(tx.salaryMonth, locale)
      : formatTxOrCreated(tx.txDate, tx.createdAt, locale)
  // Without a project and a hash (HR) the table ends with the amount.
  const amountHead = <th key="amount" className="py-3 px-4 text-right font-medium">{t`Сума`}</th>
  const amountOf = (tx: (typeof rows)[number]) => (
    <td
      key="amount"
      className="py-3 px-4 text-right text-sm tabular-nums font-medium text-green-500"
    >
      {`+${fmtAmount(tx.amount, tx.currency)}`}
    </td>
  )
  return (
    <Card>
      <CardContent className="p-0">
        <ReadState
          loading={loading}
          error={error}
          updatedAt={updatedAt}
          onRetry={onRetry}
          errorTitle={t`Не вдалося завантажити виплати`}
          skeleton={
            isSkeletonShown ? (
              <div className="p-6 space-y-3">
                {Array.from({ length: 3 }).map((_, i) => (
                  <Skeleton key={i} className="h-12 rounded-lg" />
                ))}
              </div>
            ) : null
          }
        >
          {rows.length === 0 ? (
            <div className="py-16 text-center text-sm text-muted-foreground">{t`Зарплат ще немає`}</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-border text-xs text-muted-foreground">
                    {showProject && amountHead}
                    {showProject && (
                      <th className="py-3 px-4 text-left font-medium">{t`Проєкт`}</th>
                    )}
                    <th className="py-3 px-4 text-left font-medium">{t`Місяць`}</th>
                    <th className="py-3 px-4 text-left font-medium">{t`Дата`}</th>
                    <th className="py-3 px-4 text-left font-medium">{t`Статус`}</th>
                    {showHash && (
                      <th className="py-3 px-4 text-left font-medium">{t`Хеш транзакції`}</th>
                    )}
                    {!showProject && amountHead}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((salaryTx) => (
                    <tr
                      key={salaryTx.id}
                      className="border-b border-border/50 hover:bg-muted/30 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      tabIndex={0}
                      aria-label={t`Відкрити транзакцію за ${periodOf(salaryTx)}`}
                      onClick={() => onDetail(salaryTx)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          onDetail(salaryTx)
                        }
                      }}
                    >
                      {showProject && amountOf(salaryTx)}
                      {showProject && (
                        <td className="py-3 px-4 text-sm text-muted-foreground">
                          {salaryTx.projectName ?? t`Без проєкту`}
                        </td>
                      )}
                      <td className="py-3 px-4 text-sm text-muted-foreground">
                        {formatMonthLabel(salaryTx.salaryMonth, locale)}
                      </td>
                      <td className="py-3 px-4 text-xs text-muted-foreground">
                        {formatTxOrCreated(salaryTx.txDate, salaryTx.createdAt, locale)}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={cn(
                            // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
                            'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium',
                            STATUS_COLORS[salaryTx.status],
                          )}
                        >
                          {i18n._(statusLabelMessage(salaryTx.status, salaryTx.type))}
                        </span>
                      </td>
                      {showHash && (
                        <td
                          className="py-3 px-4 text-xs font-mono text-muted-foreground"
                          onClick={(e) => e.stopPropagation()}
                          // Enter on the copy button is not Enter on the row.
                          onKeyDown={(e) => e.stopPropagation()}
                        >
                          {salaryTx.txHash ? (
                            <span className="flex items-center gap-1">
                              <span className="break-all">{salaryTx.txHash}</span>
                              <CopyHashButton hash={salaryTx.txHash} />
                            </span>
                          ) : null}
                        </td>
                      )}
                      {!showProject && amountOf(salaryTx)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </ReadState>
      </CardContent>
    </Card>
  )
}
