import { Trans, useLingui } from '@lingui/react/macro'

import { useHrSummary } from '@/hooks/use-hr-summary'
import { useRoutePending } from '@/hooks/use-route-pending'
import { KpiGroup } from '@/routes/_authenticated/stats/components/KpiGroup'
import { hasFailed } from '@/routes/_authenticated/stats/components/StatsStates'
import { HomeSection } from './HomeSection'
import { HomeError, HomePage, HomeStale, isFirstLoad } from './HomeStates'

/** Home of an HR: three recruiting counts. The API answers 403 to any role but HR and ADMIN. */
export function HRDashboard() {
  const { t } = useLingui()
  const query = useHrSummary()
  const { data: summary, isFetching, refetch } = query
  const { showSkeleton } = useRoutePending(query.isLoading)
  const retry = () => void refetch()

  return (
    <HomePage testId="hr-dashboard-hub" loading={isFirstLoad(query)}>
      {hasFailed(query) ? (
        <HomeError testId="hr-kpi-error" onRetry={retry} busy={isFetching} />
      ) : (
        (summary || showSkeleton) && (
          <HomeSection
            title={<Trans>Зведення</Trans>}
            trailing={
              query.isRefetchError && (
                <HomeStale testId="hr-stale" onRetry={retry} busy={isFetching} />
              )
            }
          >
            <KpiGroup
              testId={summary ? 'hr-kpi-grid' : 'hr-kpi-loading'}
              items={[
                {
                  label: t`Відкриті співбесіди`,
                  value: summary && String(summary.openInterviews),
                  sub: t`В активних стадіях`,
                  testId: 'kpi-open-interviews',
                },
                {
                  label: t`Найнято за місяць`,
                  value: summary && String(summary.hiredThisMonth),
                  sub: t`Перейшли в «Найнято»`,
                  testId: 'kpi-hired-month',
                },
                {
                  label: t`Активні проєкти`,
                  value: summary && String(summary.activeProjects),
                  sub: t`Проєкти сеньйорів команд`,
                  testId: 'kpi-active-projects',
                },
              ]}
            />
          </HomeSection>
        )
      )}
    </HomePage>
  )
}
