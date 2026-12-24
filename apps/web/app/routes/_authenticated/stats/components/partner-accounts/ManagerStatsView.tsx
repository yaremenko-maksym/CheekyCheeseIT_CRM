import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, HelpCircle, Wallet } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'

import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { partnerAccountsApi } from '../../../finance/api'
import { StatCard } from '../StatCard'
import { LegacyBreakdownCard } from './LegacyBreakdownCard'
import { DirectionSentence } from './PartnerAccountDetail'
import { StaleBadge } from './PartnerAccountMarkers'
import { formatPartnerAmount, partnerStatus } from './partner-format'

/** The MANAGER-shaped `GET /finance/summary`; a sub-key of `['finance-summary']` so a payout invalidates it. */
export const MANAGER_SUMMARY_QUERY_KEY = ['finance-summary', 'manager'] as const

/**
 * MANAGER `/stats` (§5): the manager's own partner account only — nothing company-wide is fetched
 * or rendered. Owner 2026-12-12: only who owes whom relative to CheekyCheeseIT — one balance card
 * and one sentence. The breakdown figures stay in the API response. A former partner also gets
 * the earlier-period block (`LegacyBreakdownCard`, former partner history §5.2).
 */
export function ManagerStatsView() {
  const { t } = useLingui()
  const { data, isError, refetch } = useQuery({
    queryKey: MANAGER_SUMMARY_QUERY_KEY,
    queryFn: partnerAccountsApi.managerSummary,
  })

  let body
  // A response without the account is an error, not a load in progress: the skeleton would never end.
  if (isError || (data && !data.partnerAccount))
    body = (
      <Alert variant="destructive">
        <AlertTriangle className="h-4 w-4" aria-hidden="true" />
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          <Trans>Не вдалося завантажити ваш рахунок</Trans>
          <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
            <Trans>Спробувати ще раз</Trans>
          </Button>
        </AlertDescription>
      </Alert>
    )
  else {
    // While it loads, the same card renders with a placeholder in place of the figure, so the
    // layout keeps its loaded height.
    const a = data?.partnerAccount
    const s = a && partnerStatus(a)
    const balance =
      // Stryker disable next-line LogicalOperator: s is `a && partnerStatus(a)` and partnerStatus always returns an object, so `a || s` is truthy exactly when `a && s` is
      a && s
        ? formatPartnerAmount(s.unknown ? null : a.balance, { approximate: s.stale })
        : undefined
    const stale = s?.stale
    body = (
      <div
        className="space-y-4"
        {...(a ? {} : { 'aria-hidden': true, 'data-testid': 'manager-stats-skeleton' })}
      >
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <StatCard
            title={t`Баланс`}
            value={balance}
            icon={<Wallet className="h-5 w-5" />}
            color={s?.negative ? 'red' : 'blue'}
            // Only on the loaded figure: the placeholder card is not the balance.
            {...(a ? { testId: 'manager-partner-balance' } : {})}
          />
        </div>
        {a ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <DirectionSentence account={a} viewer="MANAGER" />
            {stale && <StaleBadge testId={`partner-account-stale-${a.userId}`} />}
          </div>
        ) : (
          <Skeleton className="h-5 w-64 max-w-full" data-testid="manager-direction-skeleton" />
        )}
        {s?.unknown && (
          <Alert role="status">
            <HelpCircle className="h-4 w-4" aria-hidden="true" />
            <AlertDescription>
              <Trans>Ваш баланс тимчасово невідомий. Зверніться до адміністратора.</Trans>
            </AlertDescription>
          </Alert>
        )}
        {a?.legacyBreakdown && (
          // Same grid as the balance card: at lg+ it sits in column 1, under the balance.
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <LegacyBreakdownCard account={a} />
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full" data-testid="stats-page-manager">
      <div className="flex-1 min-h-0 overflow-y-auto px-4 pt-4 pb-6 sm:px-6">
        <h1 className="sr-only">
          <Trans>Статистика</Trans>
        </h1>
        <section className="space-y-4">
          <div className="flex items-center gap-2">
            <Wallet className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">
              <Trans>Мій партнерський рахунок</Trans>
            </h2>
          </div>
          {body}
        </section>
      </div>
    </div>
  )
}
