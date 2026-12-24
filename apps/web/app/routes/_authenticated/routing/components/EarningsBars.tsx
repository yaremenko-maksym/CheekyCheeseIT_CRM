import { Trans, useLingui } from '@lingui/react/macro'
import { formatMoney, formatMonthLabel, type SeniorMonthlyEarningDto } from '@crm/shared'

import { shortMonth } from '@/components/stats/chart-months'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/** The senior's months as labelled bars, oldest first; the newest one is the current month. */
export function EarningsBars({ data }: { data: readonly SeniorMonthlyEarningDto[] }) {
  const { t } = useLingui()
  const locale = useLocale()
  // The API sends every month, also those without income: with no income at all there is no picture.
  if (data.every((d) => d.amount === 0))
    return (
      <p className="text-[13px] text-muted-foreground" data-testid="earnings-chart-empty">
        <Trans>Заробітку за останні місяці ще немає</Trans>
      </p>
    )

  const last = data.at(-1)
  const max = Math.max(...data.map((d) => d.amount))
  const months = data
    .map((d) => `${formatMonthLabel(d.month, locale)} ${formatMoney(d.amount, 'USD', locale)}`)
    .join(', ')
  return (
    <div
      role="img"
      aria-label={t`Заробіток за місяцями: ${months}`}
      className="flex gap-1 sm:gap-2"
      data-testid="earnings-chart"
    >
      {data.map((d) => (
        <div key={d.month} className="min-w-0 flex-1">
          <div className="flex h-16 items-end">
            <div
              data-slot="earnings-bar"
              // A month without income keeps a hairline, so its place on the axis is not a hole.
              style={{ height: `${(d.amount / max) * 100}%` }}
              className={cn(
                // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
                'min-h-0.5 w-full rounded',
                // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
                d === last ? 'bg-chart-1' : 'bg-chart-1/50',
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
