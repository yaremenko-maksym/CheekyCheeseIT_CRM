import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'

import { ConfirmPayoutDialog } from '@/components/finance/ConfirmPayoutDialog'
import { ADMIN_SUMMARY_QUERY_KEY, useAdminSummary } from '@/hooks/use-admin-summary'
import { useRoutePending } from '@/hooks/use-route-pending'
import { ActiveTransactionsTable } from '@/routes/_authenticated/finance/components/ActiveTransactionsTable'
import { PaySalaryDialog } from '@/routes/_authenticated/finance/components/dialogs/PaySalaryDialog'
import { SettleSeniorPayoutDialog } from '@/routes/_authenticated/finance/components/dialogs/SettleSeniorPayoutDialog'
import { KpiGroup } from '@/routes/_authenticated/stats/components/KpiGroup'
import { HomeSection } from './HomeSection'
import { hasFailed, HomeError, HomePage, HomeStale, useFirstLoad } from './HomeStates'

type PayAction = 'settle' | 'confirm' | 'salary'

/** Home of an ADMIN: four counts and the active transactions, each paid in the finance dialog of its kind. */
export function AdminDashboard() {
  const qc = useQueryClient()
  const { t } = useLingui()
  const query = useAdminSummary()
  const { data: summary, isFetching, refetch } = query
  const { loading, waiting } = useFirstLoad([query])
  const { showSkeleton } = useRoutePending(loading)
  const [paying, setPaying] = useState<{ action: PayAction; tx: TransactionDto } | null>(null)

  const retry = () => void refetch()
  const close = () => {
    setPaying(null)
    // The dialogs refresh the finance lists; this one is of Home only.
    void qc.invalidateQueries({ queryKey: ADMIN_SUMMARY_QUERY_KEY })
  }
  const rowOf = (action: PayAction) => (paying?.action === action ? paying.tx : null)

  return (
    <HomePage testId="admin-dashboard-hub" waiting={waiting} loaded={summary !== undefined}>
      {hasFailed(query) ? (
        <HomeError testId="admin-kpi-error" onRetry={retry} busy={isFetching} />
      ) : (
        (!loading || showSkeleton) && (
          <>
            <HomeSection
              title={<Trans>Зведення</Trans>}
              trailing={
                query.isRefetchError && (
                  <HomeStale testId="admin-stale" onRetry={retry} busy={isFetching} />
                )
              }
            >
              <KpiGroup
                counts
                testId={summary ? 'admin-kpi-grid' : 'admin-kpi-loading'}
                items={[
                  {
                    label: t`Активних проєктів`,
                    value: summary && String(summary.kpis.activeProjects),
                    testId: 'kpi-active-projects',
                  },
                  {
                    label: t`Співробітників`,
                    value: summary && String(summary.kpis.employees),
                    testId: 'kpi-employees',
                  },
                  {
                    label: t`Проєктів не оплачено цього місяця`,
                    value: summary && String(summary.kpis.projectsUnpaidThisMonth),
                    testId: 'kpi-projects-unpaid',
                  },
                  {
                    label: t`Співбесід`,
                    value: summary && String(summary.kpis.activeInterviews),
                    testId: 'kpi-active-interviews',
                  },
                ]}
              />
            </HomeSection>
            <HomeSection title={<Trans>Активні транзакції</Trans>}>
              <ActiveTransactionsTable
                transactions={summary?.activeTransactions}
                onConfirmPayout={(tx) => setPaying({ action: 'confirm', tx })}
                onSettleSeniorPayout={(tx) => setPaying({ action: 'settle', tx })}
                onPaySalary={(tx) => setPaying({ action: 'salary', tx })}
              />
            </HomeSection>
          </>
        )
      )}

      {/* Always here, without a `key`: each remembers the rows it is still sending (`useRowMutation`),
          so none is sent twice and a late answer closes no window of another row. */}
      <SettleSeniorPayoutDialog tx={rowOf('settle')} onClose={close} />
      <ConfirmPayoutDialog tx={rowOf('confirm')} onClose={close} />
      <PaySalaryDialog tx={rowOf('salary')} onClose={close} />
    </HomePage>
  )
}
