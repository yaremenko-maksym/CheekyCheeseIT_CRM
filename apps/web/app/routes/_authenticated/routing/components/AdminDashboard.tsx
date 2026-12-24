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
import { HomeError, HomePage, HomeStale, useFirstLoad } from './HomeStates'

const PAY_DIALOGS = {
  settle: SettleSeniorPayoutDialog,
  confirm: ConfirmPayoutDialog,
  salary: PaySalaryDialog,
}
type PayAction = keyof typeof PAY_DIALOGS

/** Home of an ADMIN: four counts and the active transactions, each paid in the finance dialog of its kind. */
export function AdminDashboard() {
  const qc = useQueryClient()
  const { t } = useLingui()
  const query = useAdminSummary()
  const { data: summary, isFetching, refetch } = query
  const loading = useFirstLoad([query])
  const { showSkeleton } = useRoutePending(loading)
  const [paying, setPaying] = useState<{ action: PayAction; tx: TransactionDto } | null>(null)

  const retry = () => void refetch()
  const close = () => {
    // A late answer closes the window it belongs to, never another one opened meanwhile.
    setPaying((open) =>
      open?.action === paying?.action && open?.tx.id === paying?.tx.id ? null : open,
    )
    // The dialogs refresh the finance lists; this one is of Home only.
    void qc.invalidateQueries({ queryKey: ADMIN_SUMMARY_QUERY_KEY })
  }
  const PayDialog = paying && PAY_DIALOGS[paying.action]

  return (
    <HomePage testId="admin-dashboard-hub" loading={loading} loaded={summary !== undefined}>
      {!loading && !summary ? (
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
                transactions={summary?.activeTransactions}
                onConfirmPayout={(tx) => setPaying({ action: 'confirm', tx })}
                onSettleSeniorPayout={(tx) => setPaying({ action: 'settle', tx })}
                onPaySalary={(tx) => setPaying({ action: 'salary', tx })}
              />
            </HomeSection>
          </>
        )
      )}

      {/* A window of its own for each transaction: a late answer cannot clear the form of the next. */}
      {PayDialog && <PayDialog key={paying.tx.id} tx={paying.tx} onClose={close} />}
    </HomePage>
  )
}
