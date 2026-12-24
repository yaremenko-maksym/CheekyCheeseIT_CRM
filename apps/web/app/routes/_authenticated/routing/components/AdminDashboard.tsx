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
import { hasFailed } from '@/routes/_authenticated/stats/components/StatsStates'
import { HomeSection } from './HomeSection'
import { HomeError, HomePage, HomeStale, isFirstLoad } from './HomeStates'

type PayAction = 'settle' | 'confirm' | 'salary'

/** Home of an ADMIN: four counts and the active transactions, each paid in the finance dialog of its kind. */
export function AdminDashboard() {
  const qc = useQueryClient()
  const { t } = useLingui()
  const query = useAdminSummary()
  const { data: summary, isFetching, refetch } = query
  const { showSkeleton } = useRoutePending(query.isLoading)
  const [paying, setPaying] = useState<{ action: PayAction; tx: TransactionDto } | null>(null)

  const failed = hasFailed(query)
  const retry = () => void refetch()
  const close = () => {
    setPaying(null)
    // The dialogs refresh the finance lists; this one is of Home only.
    void qc.invalidateQueries({ queryKey: ADMIN_SUMMARY_QUERY_KEY })
  }
  const txOf = (action: PayAction) => (paying?.action === action ? paying.tx : null)

  return (
    <HomePage testId="admin-dashboard-hub" loading={isFirstLoad(query)}>
      {failed ? (
        <HomeError testId="admin-kpi-error" onRetry={retry} busy={isFetching} />
      ) : (
        (summary || showSkeleton) && (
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
                transactions={summary?.activeTransactions ?? []}
                loading={!summary}
                onConfirmPayout={(tx) => setPaying({ action: 'confirm', tx })}
                onSettleSeniorPayout={(tx) => setPaying({ action: 'settle', tx })}
                onPaySalary={(tx) => setPaying({ action: 'salary', tx })}
              />
            </HomeSection>
          </>
        )
      )}

      <SettleSeniorPayoutDialog tx={txOf('settle')} onClose={close} />
      <ConfirmPayoutDialog tx={txOf('confirm')} onClose={close} />
      <PaySalaryDialog tx={txOf('salary')} onClose={close} />
    </HomePage>
  )
}
