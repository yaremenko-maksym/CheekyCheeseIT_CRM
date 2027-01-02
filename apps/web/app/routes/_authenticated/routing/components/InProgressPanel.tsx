import { useState } from 'react'
import { Plus, Wallet } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatDate, type TransactionDto } from '@crm/shared'

import { Button } from '@/components/ui/button'
import { useLocale } from '@/lib/i18n'
import { CreateTransactionDialog } from '@/routes/_authenticated/finance/components/dialogs/CreateTransactionDialog'
import { PayoutDetailDialog } from '@/routes/_authenticated/finance/components/dialogs/PayoutDetailDialog'
import { RetryButton, useOnline } from '@/routes/_authenticated/stats/components/StatsStates'
import { HOME_BOX, HomeSection } from './HomeSection'
import { MoneyRow, MoneyRowSkeleton, type MoneyRowAction } from './MoneyRow'
import { isPayable } from './use-in-progress'

/** «Транзакції в роботі» of a SENIOR and a DROP: income on its way and the payouts to pay. */
export function InProgressPanel({
  rows,
  hasPayable,
  loading,
  failed,
  retrying,
  onRetry,
  onRefresh,
  testIdPrefix,
  onOpenPayout,
}: {
  rows: TransactionDto[]
  /** Some income may go into a new payout request. */
  hasPayable: boolean
  loading: boolean
  /** The list could not be loaded: an empty list would say there is nothing to do. */
  failed: boolean
  retrying: boolean
  onRetry: () => void
  /** A dialog of this panel closed: the lists behind it may have changed. */
  onRefresh: () => void
  testIdPrefix: string
  /** The incomes to start the payout with; none means all of them. */
  onOpenPayout: (ids: string[]) => void
}) {
  const { t } = useLingui()
  const locale = useLocale()
  const [showCreate, setShowCreate] = useState(false)
  const [payoutId, setPayoutId] = useState<string | null>(null)
  const [payoutOpen, setPayoutOpen] = useState(false)

  const actionOf = (tx: TransactionDto): MoneyRowAction | undefined => {
    if (tx.type === 'PAYOUT') {
      const id = tx.payoutRequestId
      if (!id) return undefined
      return {
        label: t`Оплатити`,
        icon: Wallet,
        testId: `${testIdPrefix}-pay-payout-${tx.id}`,
        run: () => {
          setPayoutId(id)
          setPayoutOpen(true)
        },
      }
    }
    if (!isPayable(tx)) return undefined
    return {
      label: t`Створити заявку на виплату`,
      icon: Wallet,
      testId: `${testIdPrefix}-in-progress-payout-${tx.id}`,
      run: () => onOpenPayout([tx.id]),
    }
  }

  // Without a connection the notice of the page says it alone; an open form stays.
  const hidden = !useOnline() && failed && !loading
  const isEmpty = !loading && !failed && rows.length === 0
  const addIncome = (variant: 'ghost' | 'secondary', className: string) => (
    <Button
      variant={variant}
      className={className}
      onClick={() => setShowCreate(true)}
      data-testid={`${testIdPrefix}-add-income`}
    >
      <Plus className="size-4" aria-hidden="true" />
      <Trans>Додати дохід</Trans>
    </Button>
  )

  return (
    <>
      {!hidden && (
        <HomeSection
          title={<Trans>Транзакції в роботі</Trans>}
          testId={`${testIdPrefix}-in-progress-panel`}
          trailing={
            // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
            !isEmpty && addIncome('ghost', '-my-2.5 -mr-3 h-11 px-3 text-[13px]')
          }
        >
          <div className={HOME_BOX}>
            {loading ? (
              [0, 1, 2].map((i) => <MoneyRowSkeleton key={i} short />)
            ) : failed ? (
              <div
                role="alert"
                className="flex flex-col items-center gap-3 px-4 py-6 text-center"
                data-testid={`${testIdPrefix}-in-progress-error`}
              >
                <p className="text-[15px]">
                  <Trans>Не вдалося завантажити транзакції</Trans>
                </p>
                <RetryButton
                  onRetry={onRetry}
                  busy={retrying}
                  testId={`${testIdPrefix}-in-progress-retry`}
                />
              </div>
            ) : isEmpty ? (
              <div className="flex flex-col items-center gap-3 px-4 py-6 text-center">
                <p
                  className="max-w-md text-[15px] leading-[22px] text-muted-foreground"
                  data-testid={`${testIdPrefix}-in-progress-empty`}
                >
                  <Trans>Немає транзакцій у роботі. Додайте дохід, щоб почати.</Trans>
                </p>
                {
                  // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
                  addIncome('secondary', 'h-11 lg:pointer-fine:h-9')
                }
              </div>
            ) : (
              <ul data-testid={`${testIdPrefix}-in-progress-list`}>
                {rows.map((tx) => {
                  const name =
                    tx.type === 'PAYOUT' ? t`Виплата (USDT)` : (tx.projectName ?? t`Без проєкту`)
                  return (
                    <MoneyRow
                      key={tx.id}
                      tx={tx}
                      title={name}
                      name={name}
                      date={formatDate(tx.createdAt, locale, 'shortYY')}
                      action={actionOf(tx)}
                      testId={`${testIdPrefix}-in-progress-row-${tx.id}`}
                      statusTestId={`${testIdPrefix}-in-progress-status-${tx.id}`}
                    />
                  )
                })}
              </ul>
            )}
            {hasPayable && (
              <div className="flex justify-end border-t border-border px-4 py-3">
                <Button
                  variant="secondary"
                  className="h-11 w-full sm:w-auto lg:pointer-fine:h-9"
                  onClick={() => onOpenPayout([])}
                  data-testid={`${testIdPrefix}-create-payout-batch`}
                >
                  <Wallet className="size-4" aria-hidden="true" />
                  <Trans>Створити заявку на виплату</Trans>
                </Button>
              </div>
            )}
          </div>
        </HomeSection>
      )}

      <CreateTransactionDialog
        open={showCreate}
        onClose={() => {
          setShowCreate(false)
          onRefresh()
        }}
      />
      <PayoutDetailDialog
        open={payoutOpen}
        onClose={() => {
          setPayoutOpen(false)
          onRefresh()
        }}
        payoutId={payoutId}
      />
    </>
  )
}
