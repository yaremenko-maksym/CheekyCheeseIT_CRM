import { HelpCircle } from 'lucide-react'

import { cn } from '@/lib/utils'
import { formatPartnerAmount, isNegativeAmount } from './partner-format'

interface PartnerBalanceFigureProps {
  /** USD; null = unknown. */
  value: number | null
  /** Prefix "≈ " (stale NBU rate). */
  approximate?: boolean
  /** Overrides the default «Невідомо» / "Unknown". */
  unknownLabel?: string
  /** strong: the Balance figure (semibold, destructive when negative). */
  emphasis?: 'normal' | 'strong'
  className?: string
  testId?: string
}

/** The one money component of the partner-account feature (`docs/design/partner-accounts.md` §3.4). */
export function PartnerBalanceFigure({
  value,
  approximate = false,
  unknownLabel,
  emphasis = 'normal',
  className,
  testId,
}: PartnerBalanceFigureProps) {
  if (value === null) {
    return (
      <span
        className={cn(
          'inline-flex items-center gap-1 whitespace-nowrap text-muted-foreground',
          className,
        )}
        data-testid={testId}
      >
        <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
        {unknownLabel ?? formatPartnerAmount(null)}
      </span>
    )
  }
  const strong = emphasis === 'strong'
  return (
    <span
      className={cn(
        'tabular-nums whitespace-nowrap',
        strong ? 'font-semibold' : '',
        strong && isNegativeAmount(value) ? 'text-destructive' : 'text-foreground',
        className,
      )}
      data-testid={testId}
    >
      {formatPartnerAmount(value, { approximate })}
    </span>
  )
}
