import { Trans, useLingui } from '@lingui/react/macro'

import { useHrSummary } from '@/hooks/use-hr-summary'
import { useRoutePending } from '@/hooks/use-route-pending'
import { KpiGroup } from '@/routes/_authenticated/stats/components/KpiGroup'
import { HomeSection } from './HomeSection'
import { hasFailed, HomeError, HomePage, HomeStale, useFirstLoad } from './HomeStates'

/** Home of an HR: three recruiting counts. The API answers 403 to any role but HR and ADMIN. */
export function HRDashboard() {
  const { t } = useLingui()
  const query = useHrSummary()
  const { data: summary, isFetching, refetch } = query
  const { loading, waiting } = useFirstLoad([query])
  const { showSkeleton } = useRoutePending(loading)
  const retry = () => void refetch()

  return (
    <HomePage testId="hr-dashboard-hub" waiting={waiting} loaded={summary !== undefined}>
      {hasFailed(query) ? (
        <HomeError testId="hr-kpi-error" onRetry={retry} busy={isFetching} />
      ) : (
        (!loading || showSkeleton) && (
          <HomeSection
            title={<Trans>Зведення</Trans>}
            trailing={
              query.isRefetchError && (
                <HomeStale testId="hr-stale" onRetry={retry} busy={isFetching} />
              )
            }
          >
            <KpiGroup
              counts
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
