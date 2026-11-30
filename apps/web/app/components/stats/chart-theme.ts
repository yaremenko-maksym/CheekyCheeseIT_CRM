/**
 * Chart colours from the foundation v2 tokens (foundation §7, `--chart-*`). Values are CSS
 * variables, so Recharts `fill` / `stroke` follow `globals.css`; never a raw hex here.
 * `palette[0]` is the series the chart's question is about (`--chart-1` = brand yellow).
 */
export const CHART_THEME = {
  palette: [
    'var(--chart-1)',
    'var(--chart-2)',
    'var(--chart-3)',
    'var(--chart-4)',
    'var(--chart-5)',
  ],
  grid: 'var(--chart-grid)',
  axis: 'var(--muted-foreground)',
  tooltip: 'var(--popover)',
} as const satisfies {
  palette: readonly string[]
  grid: string
  axis: string
  tooltip: string
}
