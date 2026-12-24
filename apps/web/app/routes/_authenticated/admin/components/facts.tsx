import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { Badge, type BadgeProps } from '@/components/ui/badge'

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

/** One row of a card: every value starts on the same line of the grid. */
export function Fact({ name, children }: { name: ReactNode; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-4 py-3 text-[15px] leading-5">
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="tabular-nums [overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}
