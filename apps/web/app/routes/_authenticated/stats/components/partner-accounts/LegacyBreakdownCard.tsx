import type { ReactNode } from 'react'
import { History } from 'lucide-react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { PartnerAccountDto } from '@crm/shared'

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { DirectionSentence } from './PartnerAccountDetail'
import { StaleBadge } from './PartnerAccountMarkers'
import { PartnerBalanceFigure } from './PartnerBalanceFigure'

// A module-level `msg` plural, not the `plural()` macro (breaks under Stryker, see LateLegacyRows).
const LATE_NOTE = msg`{count, plural, one {Враховано # запис, внесений з 1 грудня} few {Враховано # записи, внесені з 1 грудня} many {Враховано # записів, внесених з 1 грудня} other {Враховано # запису, внесеного з 1 грудня}}`

function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      {/* ml-auto: once the row wraps (320) the value sits under its label, right-aligned. */}
      <dd className="ml-auto">{children}</dd>
    </div>
  )
}

/**
 * Former partner history §5.2 (`docs/design/former-partner-history.md` §1): the MANAGER's
 * earlier-period block. It reads `legacyBreakdown` and `legacy` from the DTO and never recomputes
 * the figure. No breakdown (hired after the cutoff, or an unknown legacy) = nothing rendered.
 */
export function LegacyBreakdownCard({ account }: { account: PartnerAccountDto }) {
  const { i18n } = useLingui()
  const b = account.legacyBreakdown
  if (!b) return null
  return (
    <Card data-testid="manager-legacy-breakdown">
      <CardHeader className="px-4 pt-4 pb-2">
        <CardTitle className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
          <History className="h-4 w-4" aria-hidden="true" />
          <Trans>Попередній період (по 30.11)</Trans>
        </CardTitle>
      </CardHeader>
      <CardContent className="px-4 pb-4">
        <dl className="divide-y divide-border">
          <Row label={<Trans>На руках у власника</Trans>}>
            <PartnerBalanceFigure value={b.ownerHoldingUsd} testId="manager-legacy-owner-holding" />
          </Row>
          <Row label={<Trans>На руках у вас</Trans>}>
            <PartnerBalanceFigure
              value={b.partnerHoldingUsd}
              testId="manager-legacy-partner-holding"
            />
          </Row>
          <Row label={<Trans>Попередній баланс (половина різниці)</Trans>}>
            <PartnerBalanceFigure
              value={account.legacy}
              approximate={account.stale}
              emphasis="strong"
              testId="manager-legacy-figure"
            />
          </Row>
        </dl>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-2">
          {/* The balance wording, fed the legacy figure; `stale` is account-wide. */}
          <DirectionSentence account={{ ...account, balance: account.legacy }} viewer="MANAGER" />
          {account.stale && <StaleBadge testId="manager-legacy-stale" />}
        </div>
        {b.lateRowCount > 0 && (
          <p className="mt-2 text-xs text-muted-foreground" data-testid="manager-legacy-late-note">
            {i18n._(LATE_NOTE.id, { count: b.lateRowCount })}
          </p>
        )}
      </CardContent>
    </Card>
  )
}
