import { Trans } from '@lingui/react/macro'
import type { PartnerAccountsListDto } from '@crm/shared'

import { PartnerBalanceFigure } from './PartnerBalanceFigure'
import { cutoffMonthLabel } from './partner-format'
import { StaleBadge } from './PartnerAccountMarkers'

/** §3.3: what the owner holds from the cutoff on — for reference, never a debt, no drill-down. */
export function OwnerHoldings({ owners }: { owners: PartnerAccountsListDto['owners'] }) {
  if (owners.length === 0) return null
  const month = cutoffMonthLabel()
  return (
    <div className="space-y-2 border-t border-border pt-4" data-testid="stats-owner-holdings">
      <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        <Trans>На руках у власника з {month}</Trans>
      </h4>
      <p className="text-xs text-muted-foreground">
        <Trans>
          Це не партнерський рахунок: гроші, що залишаються в руках власника, показано для довідки.
        </Trans>
      </p>
      <dl className="space-y-1.5">
        {owners.map((o) => (
          <div
            key={o.userId}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm"
            data-testid={`owner-holding-${o.userId}`}
          >
            <dt className="font-medium text-foreground">{o.displayName}</dt>
            <dd className="flex items-center gap-2">
              {o.stale && <StaleBadge testId={`partner-account-stale-${o.userId}`} />}
              <PartnerBalanceFigure value={o.holdingAfterCutoff} approximate={o.stale} />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
