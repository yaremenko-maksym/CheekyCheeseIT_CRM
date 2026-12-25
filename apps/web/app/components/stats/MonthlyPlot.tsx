// Lazy: recharts is only bundled when the chart is drawn. Load it through React.lazy
// (`FinanceChart.tsx`), never with a static import.
import { useId } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from 'recharts'
import type { BarShapeProps } from 'recharts'

import { useLocale } from '@/lib/i18n'
import { PLOT_LEFT, PLOT_RIGHT, shortMonth } from './chart-months'
import { formatBarValue, formatTick, type ChartScale } from './chart-scale'
import { CHART_THEME } from './chart-theme'
import { MonthBar } from './MonthBar'

/** The share of a month's band that stays free at each side of its bar. */
const BAND_GAP = 0.2
/** The band a value label needs per character, so that it stays clear of its neighbours. */
const LABEL_CHAR = 7

const TICK = { fontSize: 11, fill: CHART_THEME.axis }

export interface MonthlyPlotProps {
  data: { month: string; value: number }[]
  /** -1: no month is selected. */
  selectedIndex: number
  scale: ChartScale
  /** A gain is labelled with a plus. */
  signed: boolean
}

/** The drawing only: selection, keyboard and the readable values live in `FinanceChart`. */
export function MonthlyPlot({ data, selectedIndex, scale, signed }: MonthlyPlotProps) {
  const locale = useLocale()
  const hatchId = useId()
  const labels = data.map((d) => formatBarValue(d.value, scale.unit, locale, signed))
  const longest = Math.max(...labels.map((label) => label.length))
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart
        data={data}
        accessibilityLayer={false}
        margin={{ top: 20, right: PLOT_RIGHT, bottom: 0, left: 0 }}
        barCategoryGap={`${BAND_GAP * 100}%`}
      >
        <defs>
          <pattern
            id={hatchId}
            width={6}
            height={6}
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <rect width={2} height={6} fill={CHART_THEME.palette[0]} />
          </pattern>
        </defs>
        <CartesianGrid strokeDasharray="2 4" stroke={CHART_THEME.grid} vertical={false} />
        <XAxis
          dataKey="month"
          tick={TICK}
          tickFormatter={(month: string) => shortMonth(month, locale)}
          tickLine={false}
          axisLine={false}
          interval="equidistantPreserveStart"
          height={28}
        />
        <YAxis
          tick={TICK}
          ticks={scale.ticks}
          interval={0}
          tickFormatter={(value: number) => formatTick(value, scale.unit, locale)}
          tickLine={false}
          axisLine={false}
          width={PLOT_LEFT}
          domain={scale.domain}
        />
        <ReferenceLine y={0} stroke={CHART_THEME.grid} strokeWidth={1.5} />
        <Bar
          dataKey="value"
          // Stryker disable next-line BooleanLiteral: the animation needs real frames, which happy-dom does not run.
          isAnimationActive={false}
          shape={({ x, y, width, height, index }: BarShapeProps) => {
            // After a switch to a shorter period recharts draws the old bars once more: no month there.
            const value = data[index]?.value ?? 0
            return (
              <MonthBar
                x={x}
                y={y}
                width={width}
                height={height}
                value={value}
                label={labels[index] ?? ''}
                labelled={width / (1 - 2 * BAND_GAP) >= longest * LABEL_CHAR}
                lossFill={`url(#${hatchId})`}
                state={
                  selectedIndex < 0 ? undefined : index === selectedIndex ? 'selected' : 'dimmed'
                }
              />
            )
          }}
        />
      </BarChart>
    </ResponsiveContainer>
  )
}

export default MonthlyPlot
