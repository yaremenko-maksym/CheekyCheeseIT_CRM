import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { kyivToday } from '@crm/shared'
import { SectionHeader } from '@/components/ui/section-header'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { dayKind, groupByDay } from '../list-view'

export const LIST_CARD =
  // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
  'overflow-hidden rounded-2xl border border-border bg-surface [&>li+li]:border-t [&>li+li]:border-border/60'

/** «Сьогодні», «Вчора», else the date. */
export function useDayLabel(): (day: string) => string {
  const { t } = useLingui()
  const locale = useLocale()
  const today = kyivToday()
  return (day) => {
    const kind = dayKind(day, today)
    if (kind.kind === 'today') return t`Сьогодні`
    if (kind.kind === 'yesterday') return t`Вчора`
    return new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'long',
      ...(kind.withYear ? { year: 'numeric' } : {}),
      timeZone: 'UTC',
    }).format(new Date(`${day}T00:00:00.000Z`))
  }
}

/** Rows in one card per Kyiv business day, each under its day. `children` draws one `<li>`. */
export function DayGroups<Row extends { txDate: string | null; createdAt: string }>({
  rows,
  children,
}: {
  rows: readonly Row[]
  children: (row: Row) => ReactNode
}) {
  const dayLabel = useDayLabel()
  return groupByDay(rows).map((g) => (
    <section key={g.day} aria-label={dayLabel(g.day)}>
      <SectionHeader>{dayLabel(g.day)}</SectionHeader>
      <ul
        className={cn(
          LIST_CARD,
          // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
          'mx-4',
        )}
      >
        {g.rows.map(children)}
      </ul>
    </section>
  ))
}
