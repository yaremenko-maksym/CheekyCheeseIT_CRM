import { CHART_THEME } from './chart-theme'

interface MonthBarProps {
  x: number
  y: number
  width: number
  /** Recharts gives a loss a negative height, measured from the zero line. */
  height: number
  value: number
  /** The value as shown at the bar. */
  label: string
  /** The labels of all bars fit, or none is shown but that of the selected bar. */
  labelled: boolean
  /** Fill of a loss: the hatch pattern's `url(#id)`. */
  lossFill: string
  /** Undefined while no month is selected. */
  state: 'selected' | 'dimmed' | undefined
}

/** One month: solid for a gain, hatched for a loss; the selected one keeps full ink and a ring. */
export function MonthBar({
  x,
  y,
  width,
  height,
  value,
  label,
  labelled,
  lossFill,
  state,
}: MonthBarProps) {
  const top = Math.min(y, y + height)
  const size = Math.abs(height)
  const loss = value < 0
  const selected = state === 'selected'
  return (
    <g>
      <rect
        x={x}
        y={top}
        width={width}
        height={size}
        rx={2}
        fill={loss ? lossFill : CHART_THEME.palette[0]}
        stroke={selected ? 'var(--foreground)' : loss ? CHART_THEME.palette[0] : 'none'}
        strokeWidth={selected ? 2 : 1}
        opacity={state === 'dimmed' ? 0.45 : 1}
      />
      {(selected || labelled) && (
        <text
          x={x + width / 2}
          y={loss ? top + size + 14 : top - 6}
          textAnchor="middle"
          fontSize={12}
          fontWeight={600}
          fill="var(--foreground)"
        >
          {label}
        </text>
      )}
    </g>
  )
}
