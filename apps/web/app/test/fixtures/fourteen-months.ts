import type { SummaryMonth } from '@/components/stats/chart-months'

/**
 * Fourteen months with cents, a loss month and an income drop at the end. Shared by the tests that
 * pin the redesigned /stats figures to the ones the previous screen printed for the same input.
 */
export const FOURTEEN_MONTHS: SummaryMonth[] = [
  { month: '2025-10', income: 24123.45, expenses: 5100.1, salaries: 7000.05, profit: 12023.3 },
  { month: '2025-11', income: 15876.55, expenses: 5199.9, salaries: 6799.95, profit: 3876.7 },
  { month: '2025-12', income: 14000, expenses: 4800, salaries: 6000, profit: 3200 },
  { month: '2026-01', income: 16500.25, expenses: 5200.25, salaries: 6500, profit: 4800 },
  { month: '2026-02', income: 17200, expenses: 4900, salaries: 6600, profit: 5700 },
  { month: '2026-03', income: 18900.99, expenses: 5100.99, salaries: 6700, profit: 7100 },
  { month: '2026-04', income: 16300, expenses: 5100, salaries: 6700, profit: 4500 },
  { month: '2026-05', income: 19500, expenses: 5700, salaries: 6800, profit: 7000 },
  { month: '2026-06', income: 12900, expenses: 7100, salaries: 6900, profit: -1100 },
  { month: '2026-07', income: 17700, expenses: 5500, salaries: 6900, profit: 5300 },
  { month: '2026-08', income: 20200, expenses: 6000, salaries: 7100, profit: 7100 },
  { month: '2026-09', income: 18500, expenses: 5700, salaries: 7100, profit: 5700 },
  { month: '2026-10', income: 21300, expenses: 6100, salaries: 7400, profit: 7800 },
  { month: '2026-11', income: 19600.4, expenses: 5700.1, salaries: 7400.2, profit: 6500.1 },
]

export const FOURTEEN_MONTHS_SUMMARY = {
  totalIncome: 252601.64,
  totalExpenses: 77201.34,
  totalSalaries: 95900.2,
  netBalance: 79500.1,
  adminBalances: [],
  dropBalances: [],
  monthly: FOURTEEN_MONTHS,
}
