import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, HelpCircle, Wallet } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatMonthLabel } from '@crm/shared'

import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { partnerAccountsApi } from '../../../finance/api'
import { StatCard } from '../StatCard'
import { DirectionSentence, EarnedBreakdown } from './PartnerAccountDetail'
import { PartnerAccountMarkers } from './PartnerAccountMarkers'
import {
  PARTNER_CUTOFF_MONTH,
  activeLocale,
  formatPartnerAmount,
  partnerStatus,
} from './partner-format'

/** The MANAGER-shaped `GET /finance/summary`; a sub-key of `['finance-summary']` so a payout invalidates it. */
export const MANAGER_SUMMARY_QUERY_KEY = ['finance-summary', 'manager'] as const

/** MANAGER `/stats` (§5): his own partner account only — nothing company-wide is fetched or rendered. */
export function ManagerStatsView() {
  const { t } = useLingui()
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: MANAGER_SUMMARY_QUERY_KEY,
    queryFn: partnerAccountsApi.managerSummary,
  })
  const month = formatMonthLabel(PARTNER_CUTOFF_MONTH, activeLocale())

  let body
  if (isPending)
    body = (
      <div className="space-y-4" aria-hidden="true">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-[118px] rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-56 w-full rounded-xl" />
      </div>
    )
  else if (isError)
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
    const a = data.partnerAccount
    const s = partnerStatus(a)
    body = (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <StatCard
            title={t`Попередній баланс`}
            hint={t`Частка менеджера в спільних грошах адмінів до ${month}.`}
            value={formatPartnerAmount(s.unknown ? null : a.legacy)}
            icon={<Wallet className="h-5 w-5" />}
            color="blue"
          />
          <StatCard
            title={t`Зароблено`}
            hint={t`Його частка прибутку з проєктів від ${month}, мінус розрахунки менеджера.`}
            value={formatPartnerAmount(a.earned)}
            icon={<Wallet className="h-5 w-5" />}
            color="blue"
          />
          <StatCard
            title={t`На руках`}
            hint={t`Гроші, які менеджер отримав і ще не передав або не витратив.`}
            value={formatPartnerAmount(a.inHand)}
            icon={<Wallet className="h-5 w-5" />}
            color="blue"
          />
          <StatCard
            title={t`Баланс`}
            hint={t`Баланс = попередній баланс + зароблено − на руках. Додатний: компанія винна менеджеру. Від’ємний: менеджер винен компанії.`}
            value={formatPartnerAmount(s.unknown ? null : a.balance, { approximate: s.stale })}
            icon={<Wallet className="h-5 w-5" />}
            color={s.negative ? 'red' : 'blue'}
            testId="manager-partner-balance"
          />
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <DirectionSentence account={a} viewer="MANAGER" />
          <PartnerAccountMarkers account={a} />
        </div>
        {s.unknown && (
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
            <EarnedBreakdown account={a} />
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
