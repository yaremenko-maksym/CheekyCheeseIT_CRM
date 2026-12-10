import type { ReactNode } from 'react'
import { Archive, Clock, HelpCircle, TrendingDown } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import type { PartnerAccountDto } from '@crm/shared'

import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { partnerStatus } from './partner-format'

function Marker({
  icon,
  className,
  testId,
  children,
}: {
  icon: ReactNode
  className: string
  testId: string
  children: ReactNode
}) {
  return (
    // Stryker disable next-line StringLiteral: pure layout (icon-to-text gap); happy-dom computes no layout, so no test can tell this class from none.
    <Badge variant="outline" className={cn('gap-1', className)} data-testid={testId}>
      {icon}
      {children}
    </Badge>
  )
}

/** «Приблизний курс»: also used by the owner block, which has no other marker. */
export function StaleBadge({ testId }: { testId: string }) {
  return (
    <Marker
      icon={<Clock className="h-3 w-3" aria-hidden="true" />}
      className="border-yellow-muted bg-yellow-subtle text-primary"
      testId={testId}
    >
      <Trans>Приблизний курс</Trans>
    </Marker>
  )
}

/** The four markers of §3.2; unknown replaces negative, never both. */
export function PartnerAccountMarkers({
  account,
  className,
}: {
  account: PartnerAccountDto
  className?: string
}) {
  const s = partnerStatus(account)
  const id = account.userId
  if (!s.negative && !s.stale && !s.unknown && !account.archived) return null
  return (
    // Stryker disable next-line StringLiteral: pure layout (wrapping row of badges); happy-dom computes no layout, so no test can tell these classes from none.
    <div className={cn('flex flex-wrap gap-1.5', className)}>
      {s.negative && (
        <Marker
          icon={<TrendingDown className="h-3 w-3" aria-hidden="true" />}
          className="border-destructive/50 text-destructive"
          testId={`partner-account-negative-${id}`}
        >
          <Trans>Борг перед компанією</Trans>
        </Marker>
      )}
      {s.unknown && (
        <Marker
          icon={<HelpCircle className="h-3 w-3" aria-hidden="true" />}
          className="border-input-border text-foreground"
          testId={`partner-account-unknown-${id}`}
        >
          <Trans>Баланс невідомий</Trans>
        </Marker>
      )}
      {s.stale && <StaleBadge testId={`partner-account-stale-${id}`} />}
      {account.archived && (
        <Marker
          icon={<Archive className="h-3 w-3" aria-hidden="true" />}
          className="border-border text-muted-foreground"
          testId={`partner-account-archived-${id}`}
        >
          <Trans>В архіві</Trans>
        </Marker>
      )}
    </div>
  )
}
