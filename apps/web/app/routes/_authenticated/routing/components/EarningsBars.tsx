import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatMoney, type SeniorMonthlyEarningDto } from '@crm/shared'

import { shortMonth } from '@/components/stats/chart-months'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'

// Module-level `msg`, not the `plural()` macro: that one breaks under Stryker (see DropDashboard).
const CHART_NAME = msg`Заробіток за {count, plural, one {останній # місяць} few {останні # місяці} many {останні # місяців} other {останні # місяця}}, від {from} до {to}`

/** The senior's months as labelled bars, oldest first; the newest one is the current month. */
export function EarningsBars({ data }: { data: readonly SeniorMonthlyEarningDto[] }) {
  const { i18n } = useLingui()
  const locale = useLocale()
  const first = data[0]
  if (!first)
    return (
      <p className="text-[13px] text-muted-foreground" data-testid="earnings-chart-empty">
        <Trans>Заробітку за останні місяці ще немає</Trans>
      </p>
    )

  const last = data.at(-1) ?? first
  const max = Math.max(...data.map((d) => d.amount))
  const name = i18n._(CHART_NAME.id, {
    count: data.length,
    from: formatMoney(first.amount, 'USD', locale),
    to: formatMoney(last.amount, 'USD', locale),
  })
  return (
    <div role="img" aria-label={name} className="flex gap-1 sm:gap-2" data-testid="earnings-chart">
      {data.map((d) => (
        <div key={d.month} className="min-w-0 flex-1">
          <div className="flex h-16 items-end">
            <div
              data-slot="earnings-bar"
              // A month without income keeps a hairline, so its place on the axis is not a hole.
              style={{ height: max > 0 ? `${(d.amount / max) * 100}%` : 0 }}
              className={cn(
                // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
                'min-h-0.5 w-full rounded',
                // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
                d === last ? 'bg-chart-1' : 'bg-chart-1/35',
              )}
            />
          </div>
          <p
            className={cn(
              // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
              'mt-1 text-center text-[11px] leading-[14px]',
              d === last ? 'font-semibold text-foreground' : 'text-muted-foreground',
            )}
          >
            {shortMonth(d.month, locale)}
          </p>
        </div>
      ))}
    </div>
  )
}
