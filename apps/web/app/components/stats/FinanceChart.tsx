import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { MessageDescriptor } from '@lingui/core'
import { formatMonthLabel, type Locale } from '@crm/shared'

import { Card } from '@/components/ui/card'
import { SegmentedToggle } from '@/components/ui/segmented-toggle'
import { Skeleton } from '@/components/ui/skeleton'
import { FINE_POINTER_QUERY, useMediaQuery } from '@/hooks/use-device-class'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import {
  bandWidth,
  indexForKey,
  metricTotal,
  monthIndexAt,
  strongestMonths,
  type ChartMetric,
  type ChartPeriod,
  type SummaryMonth,
} from './chart-months'
import { chartScale, type ChartUnit } from './chart-scale'
import { CHART_THEME } from './chart-theme'
import { formatUsd } from './format-usd'
import { periodLabel } from './period-label'

const MonthlyPlot = lazy(() => import('./MonthlyPlot'))

const METRICS: { value: ChartMetric; label: MessageDescriptor; title: MessageDescriptor }[] = [
  { value: 'income', label: msg`Дохід`, title: msg`Дохід` },
  { value: 'profit', label: msg`Прибуток`, title: msg`Чистий прибуток` },
  { value: 'expenses', label: msg`Витрати`, title: msg`Витрати` },
  { value: 'salaries', label: msg`Зарплати`, title: msg`Зарплати` },
]

/** Net first in the month grid: it is the question the chart answers. */
const MONTH_ROWS: { metric: ChartMetric; label: MessageDescriptor }[] = [
  { metric: 'profit', label: msg`Чистий` },
  { metric: 'income', label: msg`Дохід` },
  { metric: 'expenses', label: msg`Витрати` },
  { metric: 'salaries', label: msg`Зарплати` },
]

const UNIT_LABELS: Record<ChartUnit, MessageDescriptor> = {
  1: msg`USD`,
  1_000: msg`тис. USD`,
  1_000_000: msg`млн USD`,
}

/** The narrowest band a finger can hit; below it the steppers are the touch path to a month. */
const TOUCH_TARGET = 44

/** Below 360 px the month (or the hint) stands in one 44 px band between the steppers. */
// Stryker disable next-line StringLiteral: layout only, the E2E measures it.
const MONTH_BAND = 'max-[359px]:flex max-[359px]:h-11 max-[359px]:items-center max-[359px]:px-12'

/** A profit carries its sign, a turnover does not. */
const isSigned = (metric: ChartMetric) => metric === 'profit'
const formatMetric = (value: number, metric: ChartMetric, locale: Locale) =>
  formatUsd(value, locale, { signed: isSigned(metric) })

function Stepper({
  label,
  disabled,
  onClick,
  className,
  children,
}: {
  label: string
  disabled: boolean
  onClick: () => void
  className: string
  children: ReactNode
}) {
  return (
    // aria-disabled, not disabled: at the edge of the period the button keeps focus.
    <button
      type="button"
      aria-label={label}
      aria-disabled={disabled || undefined}
      onClick={onClick}
      className={cn(
        // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
        'flex size-11 shrink-0 items-center justify-center rounded-md bg-muted text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-default aria-disabled:opacity-40 lg:pointer-fine:size-8 max-[359px]:absolute max-[359px]:top-0',
        className,
      )}
    >
      {children}
    </button>
  )
}

function Legend({
  unit,
  label,
  withLoss,
}: {
  /** Undefined while the months load: the item holds its place unseen. */
  unit: ChartUnit | undefined
  label: string
  withLoss: boolean
}) {
  const { i18n } = useLingui()
  const yellow = CHART_THEME.palette[0]
  return (
    <ul
      className="flex h-5 items-center gap-4 text-[13px] text-foreground"
      data-testid="finance-chart-legend"
    >
      <li className={cn('text-muted-foreground', !unit && 'invisible')}>
        {i18n._(UNIT_LABELS[unit ?? 1_000])}
      </li>
      <li className="flex items-center gap-1.5">
        <span
          className="size-2.5 rounded-xs"
          // Stryker disable next-line ObjectLiteral: the colour of a decorative swatch.
          style={{ background: yellow }}
          aria-hidden="true"
        />
        {label}
      </li>
      {withLoss && (
        <li className="flex items-center gap-1.5">
          <span
            className="size-2.5 rounded-xs border"
            // Stryker disable next-line ObjectLiteral: the colour of a decorative swatch.
            style={{
              borderColor: yellow,
              // Stryker disable next-line StringLiteral: the hatch of a decorative swatch.
              background: `repeating-linear-gradient(45deg, ${yellow} 0 1px, transparent 1px 3px)`,
            }}
            aria-hidden="true"
          />
          <Trans>Збиток</Trans>
        </li>
      )}
    </ul>
  )
}

/** Every value of the plot as text, for a screen reader on any device. */
function MonthsTable({ months }: { months: SummaryMonth[] }) {
  const { i18n } = useLingui()
  const locale = useLocale()
  return (
    <div className="sr-only">
      <table data-testid="finance-chart-table">
        <caption>
          <Trans>Показники за місяцями</Trans>
        </caption>
        <thead>
          <tr>
            <th scope="col">
              <Trans>Місяць</Trans>
            </th>
            {MONTH_ROWS.map((row) => (
              <th key={row.metric} scope="col">
                {i18n._(row.label)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {months.map((m) => (
            <tr key={m.month}>
              <th scope="row">{formatMonthLabel(m.month, locale)}</th>
              {MONTH_ROWS.map((row) => (
                <td key={row.metric}>{formatMetric(m[row.metric], row.metric, locale)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/**
 * The monthly chart of /stats: metric and period, the period total, the selected month, the plot.
 * Without `months` the same card renders with a placeholder for the total and an empty plot, so
 * nothing moves when the data or the lazy plot arrives.
 */
export function FinanceChart({
  months,
  period,
  onPeriodChange,
}: {
  /** The months of the period, oldest first; undefined while they load. */
  months: SummaryMonth[] | undefined
  period: ChartPeriod
  onPeriodChange: (period: ChartPeriod) => void
}) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const finePointer = useMediaQuery(FINE_POINTER_QUERY)
  const cardRef = useRef<HTMLDivElement>(null)
  const plotRef = useRef<HTMLDivElement>(null)
  const [plotWidth, setPlotWidth] = useState(0)
  const [metric, setMetric] = useState<ChartMetric>('profit')
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null)

  useLayoutEffect(
    () => {
      const plot = plotRef.current!
      const measure = () => setPlotWidth(plot.clientWidth)
      measure()
      const observer = new ResizeObserver(measure)
      observer.observe(plot)
      return () => observer.disconnect()
    },
    // Stryker disable next-line ArrayDeclaration: a constant dependency list also runs the effect once per mount.
    [],
  )

  // A press anywhere outside the card clears the month; the controls inside keep it.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      // Stryker disable next-line OptionalChaining: the ref is set while the listener is on; `?.` only guards the moment between unmount and cleanup.
      if (!cardRef.current?.contains(e.target as Node)) setSelectedMonth(null)
    }
    // Capture: the press that selects a bar also redraws it, so on the way up its target is gone
    // from the card and would count as outside.
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [])

  const shown = months ?? []
  // A month outside a shorter period is simply not selected.
  const selectedIndex = shown.findIndex((m) => m.month === selectedMonth)
  const selected = shown[selectedIndex]
  const select = (index: number | null | undefined) =>
    setSelectedMonth(shown[index ?? -1]?.month ?? null)
  const step = (key: 'ArrowLeft' | 'ArrowRight') =>
    select(indexForKey(key, selectedIndex, shown.length))

  // While the months load the period tells how many bands to expect, so the steppers do not pop in.
  const bands = months?.length ?? (period === '6' ? 6 : 12)
  // 0 = not laid out yet.
  const narrowBands = plotWidth > 0 && bandWidth(plotWidth, bands) < TOUCH_TARGET
  const withSteppers = selected !== undefined || narrowBands

  const series = METRICS.find((m) => m.value === metric) ?? METRICS[0]!
  const title = i18n._(series.title)
  const caption = periodLabel(i18n, period, shown.length)
  const scale = chartScale(shown.map((m) => m[metric]))

  let plotLabel = title
  if (shown.length > 0) {
    const { best, worst } = strongestMonths(shown, metric)
    const bestMonth = formatMonthLabel(best.month, locale)
    const bestValue = formatMetric(best[metric], metric, locale)
    const worstMonth = formatMonthLabel(worst.month, locale)
    const worstValue = formatMetric(worst[metric], metric, locale)
    plotLabel = t`${title} ${caption}. Найбільше: ${bestMonth}, ${bestValue}. Найменше: ${worstMonth}, ${worstValue}.`
  }

  return (
    <Card ref={cardRef} className="relative min-w-0 p-4" data-testid="finance-chart">
      <div className="flex flex-col items-start gap-2 lg:gap-3">
        <SegmentedToggle
          value={metric}
          onChange={setMetric}
          size="sm"
          ariaLabel={t`Показник графіка`}
          testId="finance-chart-metric"
          className="w-full max-sm:grid-cols-2! lg:w-auto"
          // A touch screen of desktop width still needs 44 px, which the shared toggle drops at `lg`.
          itemClassName="text-sm lg:px-3 lg:py-1.5 lg:pointer-coarse:min-h-11"
          options={METRICS.map((m) => ({ value: m.value, label: i18n._(m.label) }))}
        />
        <div className="flex w-full flex-col items-start gap-3 lg:flex-row-reverse lg:justify-between">
          <SegmentedToggle
            value={period}
            onChange={onPeriodChange}
            size="sm"
            ariaLabel={t`Період графіка`}
            testId="finance-chart-period"
            className="shrink-0"
            itemClassName="text-[13px] px-3 lg:py-1.5 lg:pointer-coarse:min-h-11"
            options={[
              { value: '6', label: t`6 міс.` },
              { value: '12', label: t`12 міс.` },
              { value: 'all', label: t`Усі` },
            ]}
          />
          <div className="min-w-0">
            <h2 className="text-[13px] leading-[18px] font-medium text-muted-foreground">
              {title}
            </h2>
            {/* The caption drops under the total on a phone; the row is two lines there. */}
            <div className="flex min-h-[52px] flex-wrap content-start items-baseline gap-x-2 sm:min-h-[30px]">
              {months ? (
                <>
                  <span
                    className="text-2xl leading-[30px] font-bold tracking-tight whitespace-nowrap tabular-nums"
                    data-testid="finance-chart-total"
                  >
                    {formatMetric(metricTotal(shown, metric), metric, locale)}
                  </span>
                  <span className="text-[13px] text-muted-foreground">{caption}</span>
                </>
              ) : (
                <Skeleton className="h-[30px] w-44" data-slot="value-skeleton" />
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Fixed height (five 20 px lines): the plot below never moves. Below 360 px an 8-digit loss and
          its label do not fit between the steppers: these stand beside the month alone (44 px), and the
          four figures get the whole width under them. */}
      <div className="relative mt-2 flex h-[100px] items-center gap-2 max-[359px]:h-[124px]">
        {withSteppers && (
          <Stepper
            label={t`Попередній місяць`}
            className="max-[359px]:left-0"
            disabled={!months || selectedIndex === 0}
            onClick={() => step('ArrowLeft')}
          >
            <ChevronLeft className="size-4" aria-hidden="true" />
          </Stepper>
        )}
        <div
          role="status"
          className="min-w-0 flex-1 self-start text-xs leading-5 text-muted-foreground min-[360px]:text-[13px]"
          data-testid="finance-chart-slot"
        >
          {selected ? (
            <>
              <p
                // Stryker disable next-line StringLiteral: weight and colour only, no test can tell these classes from none.
                className={cn('font-semibold text-foreground', MONTH_BAND)}
              >
                {formatMonthLabel(selected.month, locale)}
              </p>
              <dl>
                {MONTH_ROWS.map((row) => (
                  <div
                    key={row.metric}
                    className="flex justify-between gap-2 first:[&>dd]:font-semibold"
                  >
                    <dt>{i18n._(row.label)}</dt>
                    <dd className="whitespace-nowrap text-foreground tabular-nums">
                      {formatMetric(selected[row.metric], row.metric, locale)}
                    </dd>
                  </div>
                ))}
              </dl>
            </>
          ) : (
            <p className={MONTH_BAND}>
              {finePointer ? (
                <Trans>Клацніть стовпець, щоб побачити місяць</Trans>
              ) : (
                <Trans>Торкніться стовпця, щоб побачити місяць</Trans>
              )}
            </p>
          )}
        </div>
        {withSteppers && (
          <Stepper
            label={t`Наступний місяць`}
            className="max-[359px]:right-0"
            disabled={!months || selectedIndex === shown.length - 1}
            onClick={() => step('ArrowRight')}
          >
            <ChevronRight className="size-4" aria-hidden="true" />
          </Stepper>
        )}
      </div>

      <div
        ref={plotRef}
        role="img"
        aria-label={plotLabel}
        tabIndex={0}
        data-testid="finance-chart-plot"
        className="mt-1 h-[240px] cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={(e) => {
          const box = e.currentTarget.getBoundingClientRect()
          const index = monthIndexAt(e.clientX - box.left, box.width, shown.length)
          // The second press on the selected month, or a press beside the bars, clears it.
          select(index === selectedIndex ? null : index)
        }}
        onKeyDown={(e) => {
          if (shown.length === 0 || e.altKey || e.ctrlKey || e.metaKey) return
          const index = indexForKey(e.key, selectedIndex, shown.length)
          if (index === undefined) return
          e.preventDefault()
          select(index)
        }}
      >
        {months && (
          <Suspense fallback={null}>
            <MonthlyPlot
              data={shown.map((m) => ({ month: m.month, value: m[metric] }))}
              selectedIndex={selectedIndex}
              scale={scale}
              signed={isSigned(metric)}
            />
          </Suspense>
        )}
      </div>
      <div className="mt-2">
        <Legend
          unit={months && scale.unit}
          label={i18n._(series.label)}
          withLoss={metric === 'profit'}
        />
      </div>
      {months && <MonthsTable months={shown} />}
    </Card>
  )
}
