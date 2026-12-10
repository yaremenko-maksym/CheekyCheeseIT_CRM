import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, HelpCircle, Wallet } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { PartnerAccountDto } from '@crm/shared'

import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { partnerAccountsApi } from '../../../finance/api'
import { StatCard } from '../StatCard'
import { DirectionSentence, EarnedBreakdown } from './PartnerAccountDetail'
import { PartnerAccountMarkers } from './PartnerAccountMarkers'
import { cutoffMonthLabel, formatPartnerAmount, partnerStatus } from './partner-format'

/** The MANAGER-shaped `GET /finance/summary`; a sub-key of `['finance-summary']` so a payout invalidates it. */
export const MANAGER_SUMMARY_QUERY_KEY = ['finance-summary', 'manager'] as const

/** The status and the four formatted figures of a loaded account. */
function accountView(a: PartnerAccountDto) {
  const status = partnerStatus(a)
  return {
    status,
    figures: {
      legacy: formatPartnerAmount(status.unknown ? null : a.legacy),
      earned: formatPartnerAmount(a.earned),
      inHand: formatPartnerAmount(a.inHand),
      balance: formatPartnerAmount(status.unknown ? null : a.balance, {
        approximate: status.stale,
      }),
    },
  }
}

/** MANAGER `/stats` (§5): the manager's own partner account only — nothing company-wide is fetched or rendered. */
export function ManagerStatsView() {
  const { t } = useLingui()
  const { data, isError, refetch } = useQuery({
    queryKey: MANAGER_SUMMARY_QUERY_KEY,
    queryFn: partnerAccountsApi.managerSummary,
  })
  const month = cutoffMonthLabel()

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
    // While it loads, the same tiles and card render with placeholders in place of the figures, so
    // the layout keeps its loaded height at every width and locale (the tile hints set it).
    const a = data?.partnerAccount
    const view = a && accountView(a)
    const s = view?.status
    const figures = view?.figures
    body = (
      <div
        className="space-y-4"
        {...(a ? {} : { 'aria-hidden': true, 'data-testid': 'manager-stats-skeleton' })}
      >
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <StatCard
            title={t`Попередній баланс`}
            sub={t`Частка менеджера в спільних грошах адмінів до ${month}.`}
            value={figures?.legacy}
            icon={<Wallet className="h-5 w-5" />}
            color="blue"
          />
          <StatCard
            title={t`Зароблено`}
            sub={t`Ваша частка прибутку з проєктів від ${month}, мінус ваші розрахунки.`}
            value={figures?.earned}
            icon={<Wallet className="h-5 w-5" />}
            color="blue"
          />
          <StatCard
            title={t`На руках`}
            sub={t`Гроші, які менеджер отримав і ще не передав або не витратив.`}
            value={figures?.inHand}
            icon={<Wallet className="h-5 w-5" />}
            color="blue"
          />
          <StatCard
            title={t`Баланс`}
            sub={t`Баланс = попередній баланс + зароблено − на руках. Додатний: компанія винна менеджеру. Від’ємний: менеджер винен компанії.`}
            value={figures?.balance}
            icon={<Wallet className="h-5 w-5" />}
            color={s?.negative ? 'red' : 'blue'}
            // Only on the loaded figure: the placeholder card is not the balance.
            {...(a ? { testId: 'manager-partner-balance' } : {})}
          />
        </div>
        {a ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <DirectionSentence account={a} viewer="MANAGER" />
            <PartnerAccountMarkers account={a} />
          </div>
        ) : (
          // shortcut: one 20px line. The loaded row wraps to two when the sentence and the badges
          // do not share a line (320, uk), and that depends on the data, so it is not known before
          // it arrives. Reserve a second line only if that jump proves visible.
          <Skeleton className="h-5 w-64 max-w-full" data-testid="manager-direction-skeleton" />
        )}
        {s?.unknown && (
          <Alert role="status">
            <HelpCircle className="h-4 w-4" aria-hidden="true" />
            <AlertDescription>
              <Trans>
                Ваш попередній баланс тимчасово недоступний. Зверніться до адміністратора.
              </Trans>
            </AlertDescription>
          </Alert>
        )}
        <Card>
          <CardContent className="space-y-3 p-4">
            <h3 className="text-sm font-semibold text-foreground">
              <Trans>Зароблено</Trans>
            </h3>
            {a ? (
              <EarnedBreakdown account={a} />
            ) : (
              // shortcut: the toggle plus a two-row breakdown and its total; each further row
              // grows the loaded card by one table row, below the tiles. Re-measure if the
              // breakdown's layout changes.
              <Skeleton className="h-[158px] w-full" data-testid="manager-breakdown-skeleton" />
            )}
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full" data-testid="stats-page-manager">
      <div className="flex-1 min-h-0 overflow-y-auto px-4 pt-4 pb-6 sm:px-6">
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
