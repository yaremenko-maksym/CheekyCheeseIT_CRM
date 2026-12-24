import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatMoney } from '@crm/shared'

import { useDropProjects } from '@/hooks/use-drop-incomes'
import { DROP_SUMMARY_QUERY_KEY, useDropSummary } from '@/hooks/use-drop-summary'
import { usePendingItems } from '@/hooks/use-pending-items'
import { useRoutePending } from '@/hooks/use-route-pending'
import { useLocale } from '@/lib/i18n'
import { CompanySharePayoutModal } from '@/routes/_authenticated/finance/components/dialogs/CompanySharePayoutModal'
import { KpiGroup } from '@/routes/_authenticated/stats/components/KpiGroup'
import { hasFailed } from '@/routes/_authenticated/stats/components/StatsStates'
import { HomeSection } from './HomeSection'
import { HomePage, HomeStale, isFirstLoad } from './HomeStates'
import { InProgressPanel } from './InProgressPanel'
import { PendingProjectApprovalsPanel } from './PendingProjectApprovalsPanel'
import { useInProgress } from './use-in-progress'

// A module-level `msg`, not the `plural()` macro: Stryker's per-test instrumentation leaves the `#`
// of that macro in the text, which fails the dry run of the whole mutation gate. Resolved by `.id`:
// `lingui extract` crashes on a spread descriptor.
const OBLIGATIONS = msg`{pendingObligationCount, plural, one {# зобов’язання} few {# зобов’язання} many {# зобов’язань} other {# зобов’язання}}`

/**
 * Home of a DROP: the figures, the decisions, the transactions in progress. What the company still
 * owes is its own figure, never added to the balance. Only the drop's own endpoints are called: the
 * senior summary answers 403 here.
 */
export function DropDashboard() {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const usd = (value: number) => formatMoney(value, 'USD', locale)

  const summaryQuery = useDropSummary()
  const projectsQuery = useDropProjects()
  const { data: summary } = summaryQuery
  const { data: projects } = projectsQuery
  const pendingItems = usePendingItems()
  const work = useInProgress('DROP_INCOME', DROP_SUMMARY_QUERY_KEY)

  // One skeleton until every block knows its size (see SeniorDashboard).
  const loading = [summaryQuery, projectsQuery, pendingItems, work.query].some(isFirstLoad)
  const { showSkeleton } = useRoutePending(loading)
  const failed = hasFailed(summaryQuery)
  const projectsFailed = hasFailed(projectsQuery)
  const retry = () => {
    void summaryQuery.refetch()
    if (projectsQuery.isError) void projectsQuery.refetch()
    if (pendingItems.isError) pendingItems.refetch()
    if (work.query.isError) void work.query.refetch()
  }
  const busy = [summaryQuery, projectsQuery, pendingItems, work.query].some((q) => q.isFetching)

  const shown = loading ? undefined : summary
  // Not a zero: the figure is unknown. The count of projects has its own request.
  const unknown = t`Невідомо`
  const missing = failed && !loading ? unknown : undefined
  const figures = (
    <HomeSection
      title={<Trans>Зведення</Trans>}
      trailing={
        (failed ||
          projectsFailed ||
          [summaryQuery, projectsQuery, pendingItems, work.query].some((q) => q.isRefetchError)) &&
        !loading && (
          <HomeStale
            testId={failed ? 'drop-kpi-error' : 'drop-stale'}
            missing={failed || projectsFailed}
            onRetry={retry}
            busy={busy}
          />
        )
      }
    >
      <KpiGroup
        testId={loading ? 'drop-kpi-loading' : 'drop-kpi-grid'}
        items={[
          {
            label: t`Активні проєкти`,
            value: projectsFailed ? unknown : loading ? undefined : String(projects?.length ?? 0),
            sub: t`Проєкти, де ви дроп`,
            testId: 'drop-kpi-active-projects',
          },
          {
            label: t`Мій баланс (частка)`,
            value: shown ? usd(shown.balance) : missing,
            sub: shown ? t`Частка ${shown.dropSharePercent} %` : null,
            testId: 'drop-kpi-balance',
          },
          {
            label: t`Очікує виплати`,
            value: shown ? usd(shown.pendingObligationAmount) : missing,
            sub: !shown
              ? null
              : shown.pendingObligationCount > 0
                ? i18n._(OBLIGATIONS.id, { pendingObligationCount: shown.pendingObligationCount })
                : t`Немає зобов’язань`,
            testId: 'drop-kpi-pending-obligation',
          },
          {
            label: t`Доходи в роботі`,
            value: shown ? String(shown.pendingIncomesCount) : missing,
            sub: t`Очікують валідації`,
            testId: 'drop-kpi-pending',
          },
        ]}
      />
    </HomeSection>
  )
  const list = (
    <InProgressPanel
      rows={work.rows}
      hasPayable={work.validated.length > 0}
      loading={loading}
      failed={hasFailed(work.query)}
      retrying={work.query.isFetching}
      onRetry={() => void work.query.refetch()}
      onRefresh={work.refresh}
      testIdPrefix="drop"
      onOpenPayout={work.openPayout}
    />
  )

  return (
    <HomePage testId="drop-dashboard-hub" loading={loading}>
      {loading ? (
        showSkeleton && (
          <>
            {figures}
            {list}
          </>
        )
      ) : (
        <>
          {figures}
          {/* A DROP has no access to /projects: this is their one place to decide on a project. */}
          <PendingProjectApprovalsPanel items={pendingItems} columns={4} />
          {list}
        </>
      )}
      <CompanySharePayoutModal {...work.payoutModal} />
    </HomePage>
  )
}
