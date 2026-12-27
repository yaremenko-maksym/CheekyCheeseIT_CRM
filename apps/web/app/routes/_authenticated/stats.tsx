import { formatPercent } from '@/components/stats/format-percent'
import { useRoutePending } from '@/hooks/use-route-pending'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'

import { formatMonthLabel, type Locale } from '@crm/shared'
import { monthsInPeriod, type ChartPeriod } from '@/components/stats/chart-months'
import { FinanceChart } from '@/components/stats/FinanceChart'
import { formatUsd, isNegativeAmount } from '@/components/stats/format-usd'
import { monthCountLabel, monthInSentence, periodLabel } from '@/components/stats/period-label'
import { useAuth } from '@/context/auth'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { financeApi } from './finance/api'
import { IncomeComplianceSection } from './stats/components/IncomeComplianceSection'
import { KpiGroup, StatsHeading } from './stats/components/KpiGroup'
import { ManagerStatsView } from './stats/components/partner-accounts/ManagerStatsView'
import { PartnerAccountsSection } from './stats/components/partner-accounts/PartnerAccountsSection'
import {
  hasFailed,
  OfflineNotice,
  RefreshFailed,
  StatsEmpty,
  StatsError,
  useOnline,
} from './stats/components/StatsStates'
import { computeExtraStats } from './stats/utils/computeExtraStats'

// Re-exported so existing importers (unit tests) keep resolving from the route module.
export { receiverStatus } from './stats/components/IncomeComplianceSection'

export const Route = createFileRoute('/_authenticated/stats')({
  component: StatsPage,
})

/** One decimal, also a zero: the figures of one tile keep one form. */
const ONE_DECIMAL = { minimumFractionDigits: 1, maximumFractionDigits: 1 }

/** «+50,0 % проти травня 2026»; null when there is no earlier month to compare with. */
function trendLabel(
  trend: number | null | undefined,
  locale: Locale,
  suffix: string,
): string | null {
  if (typeof trend !== 'number') return null
  return `${formatPercent(trend, locale, { ...ONE_DECIMAL, signDisplay: 'exceptZero' })} ${suffix}`
}

// ── Main page ──────────────────────────────────────────────────────────────────

// Exported for the role-split unit test (stats.test.tsx). The route still binds
// it via `Route.component = StatsPage` below.
export function StatsPage() {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const { user } = useAuth()
  const navigate = useNavigate()

  // /stats: ADMIN sees the economic part (P&L + charts + monthly breakdown) and every partner
  // account. Manager-role plan PR 9: a MANAGER sees only the manager's own
  // partner account (`ManagerStatsView`, no company-wide query). The server backs both
  // (`getSummary` is role-shaped; `/finance/partner-accounts` is ADMIN-only). Other roles are
  // bounced to the dashboard at / (defense-in-depth over the route-access guard).
  const isAdmin = user?.role === 'ADMIN'
  const isManager = user?.role === 'MANAGER'

  useEffect(() => {
    if (user && !isAdmin && !isManager) {
      void navigate({ to: '/' })
    }
  }, [user, isAdmin, isManager, navigate])

  const query = useQuery({
    queryKey: ['finance-summary'],
    queryFn: financeApi.getSummary,
    enabled: isAdmin,
  })
  const online = useOnline()
  // The chart period also scopes the average and the best month (owner 2026-12-05).
  const [period, setPeriod] = useState<ChartPeriod>('12')

  // Every hook must run on every render regardless of the early returns below (Rules of Hooks).
  const { pending, showSkeleton } = useRoutePending(query.isLoading)
  if (user && isManager) return <ManagerStatsView />
  if (!user || !isAdmin) return null

  const summary = pending ? undefined : query.data
  const failed = hasFailed(query)
  // The API returns every month; the period slices them here, so changing it sends no request.
  const months = summary && monthsInPeriod(summary.monthly, period)
  const extra = (months && computeExtraStats({ monthly: months })) ?? undefined
  const isEmpty = months?.length === 0
  // Months without data are absent, so the one compared with may be older than a month.
  const comparedMonth = extra?.prevMonth && monthInSentence(extra.prevMonth.month, locale)
  const usd = (value: number | undefined, signed = false) =>
    value === undefined ? undefined : formatUsd(value, locale, { signed })

  return (
    <div className="flex flex-col h-full" data-testid="stats-page-admin">
      <div className="flex-1 min-h-0 overflow-y-auto px-4 pt-4 pb-6 sm:px-6 lg:pt-6">
        {/* The title in the bar of the shell is not a heading. */}
        <h1 className="sr-only">
          <Trans>Статистика</Trans>
        </h1>
        {failed ? (
          <div className="space-y-6">
            {!online && <OfflineNotice loaded={false} />}
            <StatsError onRetry={() => void query.refetch()} busy={query.isFetching} />
          </div>
        ) : (
          <div
            // The placeholders keep their place from the first frame and shimmer only on a slow load.
            className={cn(
              // Stryker disable next-line StringLiteral: spacing only, no test can tell it from none.
              'space-y-6',
              pending && !showSkeleton && '**:data-[slot=value-skeleton]:invisible',
            )}
            aria-busy={pending || undefined}
            data-testid="stats-body"
          >
            {!online && <OfflineNotice loaded={summary !== undefined} />}
            {pending && (
              <p role="status" className="sr-only">
                <Trans>Завантаження статистики</Trans>
              </p>
            )}

            <section className="space-y-3" data-testid="stats-finance-section">
              <StatsHeading
                trailing={
                  query.isRefetchError && (
                    <RefreshFailed
                      onRetry={() => void query.refetch()}
                      busy={query.isFetching}
                      testId="stats-stale"
                    />
                  )
                }
              >
                <Trans>За весь час</Trans>
              </StatsHeading>
              <KpiGroup
                testId="stats-kpis-all-time"
                items={[
                  {
                    label: t`Загальний дохід`,
                    value: usd(summary?.totalIncome),
                    sub: trendLabel(extra?.incomeTrend, locale, t`проти ${comparedMonth}`),
                    // Stryker disable next-line BooleanLiteral: reserves a line at 1024 px; measured by the E2E «nothing moves».
                    longSub: true,
                  },
                  { label: t`Витрати`, value: usd(summary?.totalExpenses) },
                  { label: t`Зарплати`, value: usd(summary?.totalSalaries) },
                  {
                    label: t`Чистий баланс`,
                    value: usd(summary?.netBalance),
                    negative: summary !== undefined && isNegativeAmount(summary.netBalance),
                  },
                ]}
              />
            </section>

            {/* Two thirds and one third from 1440 px, stacked below. min-w-0: a wide child wraps
                inside its track instead of widening the page. */}
            <div className="grid items-start gap-6 *:min-w-0 min-[90rem]:grid-cols-[2fr_1fr] min-[90rem]:gap-4">
              {isEmpty ? (
                <StatsEmpty />
              ) : (
                <FinanceChart months={months} period={period} onPeriodChange={setPeriod} />
              )}
              {/* Partner accounts: own query + loading state (partner-accounts spec §3). */}
              <PartnerAccountsSection />
            </div>

            {!isEmpty && (
              <section className="space-y-3" data-testid="stats-months-section">
                {/* The period belongs to the average and the best month. */}
                <StatsHeading trailing={months && periodLabel(i18n, period, months.length)}>
                  <Trans>Місяці</Trans>
                </StatsHeading>
                <KpiGroup
                  testId="stats-kpis-months"
                  items={[
                    {
                      label: t`Дохід за останній місяць`,
                      value: usd(extra?.lastMonth.income),
                      sub: extra ? formatMonthLabel(extra.lastMonth.month, locale) : null,
                    },
                    {
                      label: t`Чистий прибуток за останній місяць`,
                      value: usd(extra?.lastMonth.profit, true),
                      sub:
                        typeof extra?.profitMargin === 'number'
                          ? t`Маржа: ${formatPercent(extra.profitMargin, locale, ONE_DECIMAL)}`
                          : null,
                      negative: !!extra && isNegativeAmount(extra.lastMonth.profit),
                    },
                    {
                      label: t`Середній дохід на місяць`,
                      value: usd(extra?.avgMonthlyIncome),
                      sub: months ? monthCountLabel(i18n, months.length) : null,
                    },
                    {
                      label: t`Найкращий місяць`,
                      value: usd(extra?.bestMonth.income),
                      sub: extra ? formatMonthLabel(extra.bestMonth.month, locale) : null,
                    },
                  ]}
                />
              </section>
            )}

            {/* Company-wide tracker of which income receivers have registered a counted income per
                active project this month. Placed after the main financial KPIs so the key P&L
                numbers are seen first. */}
            <IncomeComplianceSection />
          </div>
        )}
      </div>
    </div>
  )
}
