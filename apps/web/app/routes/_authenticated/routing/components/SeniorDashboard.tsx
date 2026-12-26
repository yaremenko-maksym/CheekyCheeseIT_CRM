import { Trans, useLingui } from '@lingui/react/macro'
import { formatMoney } from '@crm/shared'

import { useAuth } from '@/context/auth'
import { usePendingItems } from '@/hooks/use-pending-items'
import { useRoutePending } from '@/hooks/use-route-pending'
import { SENIOR_SUMMARY_QUERY_KEY, useSeniorSummary } from '@/hooks/use-senior-summary'
import { useLocale } from '@/lib/i18n'
import { CompanySharePayoutStrip } from '@/routes/_authenticated/finance/components/CompanySharePayoutStrip'
import { CompanySharePayoutModal } from '@/routes/_authenticated/finance/components/dialogs/CompanySharePayoutModal'
import { KpiGroup } from '@/routes/_authenticated/stats/components/KpiGroup'
import { EarningsSkeleton, EarningsStatsBlock } from './EarningsStatsBlock'
import { HomeSection } from './HomeSection'
import {
  hasFailed,
  HomeError,
  HomePage,
  HomeStale,
  isWaiting,
  useFirstLoad,
  useOnline,
} from './HomeStates'
import { InProgressPanel } from './InProgressPanel'
import { PendingProjectApprovalsPanel } from './PendingProjectApprovalsPanel'
import { useInProgress } from './use-in-progress'

/** Home of a SENIOR: what waits for them first (share to pay, decisions), then the figures and lists. */
export function SeniorDashboard() {
  const { user } = useAuth()
  const { t } = useLingui()
  const locale = useLocale()
  const usd = (value: number) => formatMoney(value, 'USD', locale)

  const summaryQuery = useSeniorSummary()
  const { data: summary } = summaryQuery
  const pendingItems = usePendingItems()
  const work = useInProgress('SENIOR_INCOME', SENIOR_SUMMARY_QUERY_KEY)

  // One skeleton until every block knows its size: the first two blocks may be absent, and a late one
  // would push the figures down.
  const { loading, waiting } = useFirstLoad([summaryQuery, pendingItems, work.query])
  const { showSkeleton } = useRoutePending(loading)
  const failed = !loading && hasFailed(summaryQuery)
  // Without a connection the notice of the page says it alone, with no heading over nothing.
  const hidden = !useOnline() && failed
  const retry = () => {
    void summaryQuery.refetch()
    if (pendingItems.isError) pendingItems.refetch()
    if (work.query.isError) void work.query.refetch()
  }
  const busy = summaryQuery.isFetching || pendingItems.isFetching || work.query.isFetching

  // All figures appear together, when every block has loaded.
  const shown = loading ? undefined : summary
  const figures = !hidden && (
    <HomeSection
      title={<Trans>Зведення</Trans>}
      trailing={
        [summaryQuery, pendingItems, work.query].some((query) => query.isRefetchError) && (
          <HomeStale testId="senior-stale" onRetry={retry} busy={busy} />
        )
      }
    >
      {failed ? (
        <HomeError testId="senior-kpi-error" onRetry={retry} busy={busy} />
      ) : (
        <KpiGroup
          testId={loading ? 'senior-kpi-loading' : 'senior-kpi-grid'}
          items={[
            {
              label: t`Активні проєкти`,
              value: shown && String(shown.activeProjects.count),
              sub: t`Проєкти, де ви сеньйор`,
              testId: 'kpi-active-projects',
            },
            {
              label: t`Дохід за місяць`,
              value: shown && usd(shown.seniorShareIncome.thisMonth),
              sub: shown ? t`Усього ${usd(shown.seniorShareIncome.total)}` : null,
              testId: 'kpi-senior-income',
            },
            {
              label: t`Очікують виплати`,
              value: shown && String(shown.pendingPayouts.count),
              sub: shown ? usd(shown.pendingPayouts.amount) : null,
              testId: 'kpi-pending-payouts',
            },
          ]}
        />
      )}
    </HomeSection>
  )
  const list = (
    <InProgressPanel
      rows={work.rows}
      hasPayable={work.validated.length > 0}
      loading={loading || isWaiting(work.query)}
      failed={hasFailed(work.query)}
      retrying={work.query.isFetching}
      onRetry={() => void work.query.refetch()}
      onRefresh={work.refresh}
      testIdPrefix="senior"
      onOpenPayout={work.openPayout}
    />
  )

  return (
    <HomePage
      testId="senior-dashboard-hub"
      waiting={waiting}
      loaded={!loading && Boolean(summary ?? work.query.data ?? pendingItems.mine[0])}
    >
      {(!loading || showSkeleton) && (
        <>
          {/* The strip and the decisions may be absent: no placeholder promises them. */}
          {!loading && user && work.query.data && (
            <CompanySharePayoutStrip
              transactions={work.query.data}
              isLoading={false}
              currentUserId={user.id}
              userSeniorSharePercent={user.seniorSharePercent}
              onOpen={() => work.openPayout([])}
            />
          )}
          {!loading && <PendingProjectApprovalsPanel items={pendingItems} columns={3} />}
          {figures}
          <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_25rem] xl:gap-4">
            {list}
            {loading && <EarningsSkeleton />}
            {!loading && summary && (
              <EarningsStatsBlock
                stats={summary.earningsStats}
                totalEarned={summary.seniorShareIncome.total}
                thisMonthEarned={summary.seniorShareIncome.thisMonth}
                activeProjects={summary.activeProjects.items}
              />
            )}
          </div>
        </>
      )}
      <CompanySharePayoutModal {...work.payoutModal} />
    </HomePage>
  )
}
