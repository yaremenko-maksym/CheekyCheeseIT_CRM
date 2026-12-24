import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { Badge, type BadgeProps } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

export type Format = (iso: string) => string

export function useDateTime(): Format {
  const { i18n } = useLingui()
  return (iso) =>
    new Intl.DateTimeFormat(i18n.locale, { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(iso),
    )
}

export function Pill(props: BadgeProps) {
  return <Badge {...props} className="h-[22px] rounded-full px-2 font-medium" />
}

/** One row of a card: every value starts on the same line of the grid; a `wide` one is under its name on a phone. */
export function Fact({
  name,
  wide = false,
  children,
}: {
  name: ReactNode
  wide?: boolean
  children: ReactNode
}) {
  return (
    <div
      className={cn(
        // Stryker disable next-line StringLiteral: happy-dom computes no layout, so no unit test can see a class
        'grid gap-x-4 gap-y-1.5 py-3 text-[15px] leading-5 sm:grid-cols-[112px_minmax(0,1fr)]',
        // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator,BooleanLiteral: happy-dom computes no layout; the E2E measures it
        !wide && 'grid-cols-[112px_minmax(0,1fr)]',
      )}
    >
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="tabular-nums [overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}
