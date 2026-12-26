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
  return (
    <Badge
      {...props}
      className={cn(
        'h-[22px] rounded-full px-2 font-medium',
        // Orange, as in the frames: the amber of the badge is close to the accent.
        props.variant === 'warning' && 'border-orange-500/30 bg-orange-500/15 text-orange-400',
      )}
    />
  )
}

/**
 * A placeholder made of the loaded rows: their words take the room and stay unseen, a grey bar
 * stands in each cell. Its lines break where the real ones do, whatever the font and the width.
 */
export const GHOST_FACTS =
  // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
  'animate-pulse motion-reduce:animate-none [&_:is(dt,dd)]:invisible [&_:is(dt,dd)]:relative [&_:is(dt,dd)]:after:visible [&_:is(dt,dd)]:after:absolute [&_:is(dt,dd)]:after:top-0.5 [&_:is(dt,dd)]:after:left-0 [&_:is(dt,dd)]:after:h-4 [&_:is(dt,dd)]:after:max-w-full [&_:is(dt,dd)]:after:rounded-md [&_:is(dt,dd)]:after:bg-muted [&_dt]:after:w-20 [&_dd]:after:w-36'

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
        // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
        'grid gap-x-4 gap-y-1.5 py-3 text-[15px] leading-5 sm:grid-cols-[112px_minmax(0,1fr)]',
        !wide && 'grid-cols-[112px_minmax(0,1fr)]',
      )}
    >
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="tabular-nums [overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}
