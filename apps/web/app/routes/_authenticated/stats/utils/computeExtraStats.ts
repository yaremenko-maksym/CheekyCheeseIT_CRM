import type { FinanceSummaryDto } from '@crm/shared'
import { averageMoney } from '@/components/stats/sum-money'

// ── Computed stats helpers ─────────────────────────────────────────────────────

export function computeExtraStats(summary: Pick<FinanceSummaryDto, 'monthly'>) {
  const months = summary.monthly
  if (!months.length) return null

  const lastMonth = months[months.length - 1]!
  const prevMonth = months.length >= 2 ? months[months.length - 2] : null

  const incomeTrend =
    prevMonth && prevMonth.income > 0
      ? ((lastMonth.income - prevMonth.income) / prevMonth.income) * 100
      : null

  const profitMargin = lastMonth.income > 0 ? (lastMonth.profit / lastMonth.income) * 100 : null

  const avgMonthlyIncome = averageMoney(months.map((m) => m.income))
  const avgMonthlyProfit = averageMoney(months.map((m) => m.profit))

  const bestMonth = [...months].sort((a, b) => b.income - a.income)[0]!

  return {
    lastMonth,
    prevMonth,
    incomeTrend,
    profitMargin,
    avgMonthlyIncome,
    avgMonthlyProfit,
    bestMonth,
  }
}
