/**
 * The FinanceChart card's height (28px header, its title at most two lines, + 280px plot), applied to the card itself and to
 * every skeleton that stands in for it, so nothing below moves when the lazy chunk lands.
 * Its own module, not an export of `FinanceChart.tsx`: a static import from there would pull the
 * lazy chart chunk (Recharts) into the stats route bundle.
 */
export const FINANCE_CHART_HEIGHT = 'min-h-[354px]'
