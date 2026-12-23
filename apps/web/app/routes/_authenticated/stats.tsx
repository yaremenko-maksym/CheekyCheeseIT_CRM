import { useRoutePending } from '@/hooks/use-route-pending'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { i18n } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'

import { formatMonthLabel } from '@crm/shared'
import { monthsInPeriod, type ChartPeriod } from '@/components/stats/chart-months'
import { FinanceChart } from '@/components/stats/FinanceChart'
import { formatUsd, isNegativeAmount } from '@/components/stats/format-usd'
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
  StatsEmpty,
  StatsError,
  useOnline,
} from './stats/components/StatsStates'
import { computeExtraStats } from './stats/utils/computeExtraStats'

// Re-exported so existing importers (unit tests) keep resolving from the route module.
export { receiverStatus } from './stats/components/IncomeComplianceSection'

/**
 * task-i18n-stage3d-pr4 (template J-fin). «за {N} мес.» — a KPI `sub` is a plain string (not
 * JSX), so the JSX-only `<Plural>` component cannot be used here (урок #700) — an ICU string +
 * `i18n._(msg, {count})` instead. `satisfies` without `as const` — see the module-level
 * doc comment on `TYPE_LABEL_MESSAGES` in `finance/constants.ts` for why.
 */
const AVG_MONTHS_SUFFIX_MESSAGE: MessageDescriptor = msg`за {count, plural, one {# місяць} few {# місяці} many {# місяців} other {# місяця}}`

export const Route = createFileRoute('/_authenticated/stats')({
  component: StatsPage,
})

/** «+50.0% проти попер. місяця»; null when there is no previous month to compare with. */
function trendLabel(trend: number | null | undefined, suffix: string): string | null {
  if (typeof trend !== 'number') return null
  return `${trend >= 0 ? '+' : '−'}${Math.abs(trend).toFixed(1)}% ${suffix}`
}

// ── Main page ──────────────────────────────────────────────────────────────────

// Exported for the role-split unit test (stats.test.tsx). The route still binds
// it via `Route.component = StatsPage` below.
export function StatsPage() {
  const { t } = useLingui()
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
  const failed = hasFailed(query) || (!online && query.data === undefined)
  // The API returns every month; the period slices them here, so changing it sends no request.
  const months = summary && monthsInPeriod(summary.monthly, period)
  const extra = (months && computeExtraStats({ monthly: months })) ?? undefined
  const isEmpty = months?.length === 0

  return (
    <div className="flex flex-col h-full" data-testid="stats-page-admin">
      <div className="flex-1 min-h-0 overflow-y-auto px-4 pt-4 pb-6 sm:px-6 lg:pt-6">
        {failed ? (
          <StatsError onRetry={() => void query.refetch()} busy={query.isFetching} />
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
            {!online && <OfflineNotice />}
            {pending && (
              <p role="status" className="sr-only">
                <Trans>Завантаження статистики</Trans>
              </p>
            )}

            <section className="space-y-3" data-testid="stats-finance-section">
              <StatsHeading>
                <Trans>За весь час</Trans>
              </StatsHeading>
              <KpiGroup
                testId="stats-kpis-all-time"
                items={[
                  {
                    label: t`Загальний дохід`,
                    value: summary && formatUsd(summary.totalIncome),
                    sub: trendLabel(extra?.incomeTrend, t`проти попер. місяця`),
                    // Stryker disable next-line BooleanLiteral: reserves a line at 1024 px; measured by the E2E «nothing moves».
                    longSub: true,
                  },
                  { label: t`Витрати`, value: summary && formatUsd(summary.totalExpenses) },
                  { label: t`Зарплати`, value: summary && formatUsd(summary.totalSalaries) },
                  {
                    label: t`Чистий баланс`,
                    value: summary && formatUsd(summary.netBalance),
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
                <StatsHeading>
                  <Trans>Місяці</Trans>
                </StatsHeading>
                <KpiGroup
                  testId="stats-kpis-months"
                  items={[
                    {
                      label: t`Дохід за останній місяць`,
                      value: extra && formatUsd(extra.lastMonth.income),
                      sub: extra ? formatMonthLabel(extra.lastMonth.month, locale) : null,
                    },
                    {
                      label: t`Прибуток за останній місяць`,
                      value: extra && formatUsd(extra.lastMonth.profit),
                      sub:
                        typeof extra?.profitMargin === 'number'
                          ? t`Маржа: ${extra.profitMargin.toFixed(1)}%`
                          : null,
                      negative: !!extra && isNegativeAmount(extra.lastMonth.profit),
                    },
                    {
                      label: t`Середній дохід на місяць`,
                      value: extra && formatUsd(extra.avgMonthlyIncome),
                      sub: months
                        ? i18n._(AVG_MONTHS_SUFFIX_MESSAGE.id, { count: months.length })
                        : null,
                    },
                    {
                      label: t`Найкращий місяць`,
                      value: extra && formatUsd(extra.bestMonth.income),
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
