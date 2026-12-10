/* eslint-disable testing-library/no-node-access, testing-library/no-container --
   these tests pin classes/SVG icons that have no role or label to query by */
/**
 * Unit tests for the components/utils extracted out of the /stats route
 * (pure move). They pin the rendered contract of each piece in isolation so
 * the extraction stays coverage-neutral under the mutation gate.
 */
import { describe, expect, it, vi, beforeEach, beforeAll } from 'vitest'
import { render as rtlRender, screen, fireEvent, type RenderResult } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactElement } from 'react'
import type { FinanceSummaryDto, IncomeComplianceReceiverDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

beforeAll(async () => {
  await loadCatalog('uk')
})

function render(ui: ReactElement): RenderResult {
  return rtlRender(ui, { wrapper: I18nTestProvider })
}

const useQueryMock = vi.fn()
vi.mock('@tanstack/react-query', () => ({
  useQuery: (opts: unknown) => useQueryMock(opts),
}))
vi.mock('../../finance/api', () => ({
  financeApi: { getSummary: vi.fn(), getIncomeCompliance: vi.fn() },
  companyAccountApi: { getAccount: vi.fn() },
}))

import { StatCard } from '../components/StatCard'
import { CompanyAccountCard, fmtUsdt, shortAddress } from '../components/CompanyAccountCard'
import {
  ComplianceKpi,
  ComplianceReceiverRow,
  IncomeComplianceSection,
  receiverInitials,
} from '../components/IncomeComplianceSection'
import { financeApi } from '../../finance/api'
import { computeExtraStats } from '../utils/computeExtraStats'

beforeEach(() => {
  useQueryMock.mockReset()
})

// ── fmtUsdt / shortAddress ────────────────────────────────────────────────────

describe('fmtUsdt', () => {
  it('always renders exactly two fraction digits with en-US grouping', () => {
    expect(fmtUsdt(4200)).toBe('4,200.00')
    expect(fmtUsdt(1.5)).toBe('1.50')
    expect(fmtUsdt(0.126)).toBe('0.13')
  })
})

describe('shortAddress', () => {
  it('truncates addresses longer than 12 chars to first 6 + … + last 4', () => {
    expect(shortAddress('0x1234567890abcdef')).toBe('0x1234…cdef')
  })
  it('keeps a 13-char address truncated (boundary: > 12)', () => {
    expect(shortAddress('0123456789abc')).toBe('012345…9abc')
  })
  it('returns an address of exactly 12 chars unchanged (boundary)', () => {
    expect(shortAddress('0123456789ab')).toBe('0123456789ab')
  })
  it('returns a short address unchanged', () => {
    expect(shortAddress('abc')).toBe('abc')
  })
})

// ── receiverInitials ──────────────────────────────────────────────────────────

describe('receiverInitials', () => {
  it.each<[string, string]>([
    ['Ivan Petrov', 'IP'],
    ['ivan petrov', 'IP'],
    ['ivan', 'IV'],
    ['a', 'A'],
    ['  Ivan   Petrov  ', 'IP'],
    ['Ivan Petrovych Sidorenko', 'IP'],
    ['', '—'],
    ['   ', '—'],
  ])('%j -> %j', (name, expected) => {
    expect(receiverInitials(name)).toBe(expected)
  })
})

// ── computeExtraStats ─────────────────────────────────────────────────────────

function summaryWith(monthly: FinanceSummaryDto['monthly']): FinanceSummaryDto {
  return {
    totalIncome: 0,
    totalExpenses: 0,
    totalSalaries: 0,
    netBalance: 0,
    adminBalances: [],
    dropBalances: [],
    monthly,
  }
}

describe('computeExtraStats', () => {
  it('returns null for an empty history', () => {
    expect(computeExtraStats(summaryWith([]))).toBeNull()
  })

  it('single month: no previous month, no trend', () => {
    const only = { month: '2026-06', income: 100, expenses: 10, salaries: 10, profit: 50 }
    const r = computeExtraStats(summaryWith([only]))!
    expect(r.lastMonth).toBe(only)
    expect(r.prevMonth).toBeNull()
    expect(r.incomeTrend).toBeNull()
    expect(r.profitMargin).toBe(50)
    expect(r.avgMonthlyIncome).toBe(100)
    expect(r.avgMonthlyProfit).toBe(50)
    expect(r.bestMonth).toBe(only)
  })

  it('computes trend vs the previous month, averages and best month', () => {
    const a = { month: '2026-04', income: 300, expenses: 0, salaries: 0, profit: 30 }
    const b = { month: '2026-05', income: 100, expenses: 0, salaries: 0, profit: 10 }
    const c = { month: '2026-06', income: 200, expenses: 0, salaries: 0, profit: 40 }
    const first = { month: '2026-03', income: 150, expenses: 0, salaries: 0, profit: 15 }
    const r = computeExtraStats(summaryWith([first, a, b, c]))!
    expect(r.lastMonth).toBe(c)
    expect(r.prevMonth).toBe(b)
    expect(r.incomeTrend).toBe(100) // (200-100)/100*100
    expect(r.profitMargin).toBe(20) // 40/200*100
    expect(r.avgMonthlyIncome).toBe(187.5) // 750/4
    expect(r.avgMonthlyProfit).toBe(23.75) // 95/4
    expect(r.bestMonth).toBe(a)
  })

  it('negative trend when income dropped', () => {
    const b = { month: '2026-05', income: 200, expenses: 0, salaries: 0, profit: 0 }
    const c = { month: '2026-06', income: 100, expenses: 0, salaries: 0, profit: 0 }
    expect(computeExtraStats(summaryWith([b, c]))!.incomeTrend).toBe(-50)
  })

  it('no trend when the previous month had zero income; no margin when last income is zero', () => {
    const b = { month: '2026-05', income: 0, expenses: 0, salaries: 0, profit: 0 }
    const c = { month: '2026-06', income: 0, expenses: 5, salaries: 0, profit: -5 }
    const r = computeExtraStats(summaryWith([b, c]))!
    expect(r.incomeTrend).toBeNull()
    expect(r.profitMargin).toBeNull()
  })

  it('does not reorder the input array when picking the best month', () => {
    const a = { month: '2026-04', income: 1, expenses: 0, salaries: 0, profit: 0 }
    const b = { month: '2026-05', income: 9, expenses: 0, salaries: 0, profit: 0 }
    const monthly = [a, b]
    computeExtraStats(summaryWith(monthly))
    expect(monthly).toEqual([a, b])
  })
})

// ── StatCard ──────────────────────────────────────────────────────────────────

describe('StatCard', () => {
  const base = { title: 'Title', hint: 'Hint', value: '$1.00', icon: <i data-testid="ico" /> }

  it('renders title, value, optional sub and testid', () => {
    render(<StatCard {...base} sub="Subtext" testId="kpi-x" />)
    expect(screen.getByTestId('kpi-x')).toBeInTheDocument()
    expect(screen.getByText('Title')).toBeInTheDocument()
    expect(screen.getByText('$1.00')).toBeInTheDocument()
    expect(screen.getByText('Subtext')).toBeInTheDocument()
    expect(screen.getByTestId('ico')).toBeInTheDocument()
  })

  it('omits the testid attribute and sub when not provided', () => {
    const { container } = render(<StatCard {...base} />)
    expect(container.querySelector('[data-testid]')?.getAttribute('data-testid')).toBe('ico')
    expect(screen.queryByText('Subtext')).not.toBeInTheDocument()
  })

  it.each<[NonNullable<Parameters<typeof StatCard>[0]['color']> | undefined, string, string]>([
    [undefined, 'text-foreground', 'bg-muted'],
    ['default', 'text-foreground', 'bg-muted'],
    ['green', 'text-green-500', 'bg-green-500/10'],
    ['red', 'text-red-500', 'bg-red-500/10'],
    ['blue', 'text-blue-500', 'bg-blue-500/10'],
    ['yellow', 'text-yellow-500', 'bg-yellow-500/10'],
    ['purple', 'text-purple-500', 'bg-purple-500/10'],
    ['cyan', 'text-cyan-500', 'bg-cyan-500/10'],
  ])('color %s -> value %s / icon box %s', (color, text, bg) => {
    render(<StatCard {...base} {...(color ? { color } : {})} />)
    const value = screen.getByText('$1.00')
    expect(value).toHaveClass(
      'text-lg',
      'leading-8',
      '@min-[11rem]:text-xl',
      '@min-[13rem]:text-2xl',
      'whitespace-nowrap',
      'font-bold',
      'tabular-nums',
      text,
    )
    const iconBox = screen.getByTestId('ico').parentElement!
    expect(iconBox).toHaveClass('rounded-lg', 'p-2', 'shrink-0', bg, text)
  })

  // SO-R9-M-1: a figure over 15 chars (a stale `≈ ` prefix on a signed 8-digit amount, ~235px at
  // 24px) steps up later than a short one, so it still fits one line on the narrowest cards.
  it('steps a long value up later than a short one', () => {
    render(<StatCard {...base} value={'≈ −$12 345 678,90'} />)
    const value = screen.getByText('≈ −$12 345 678,90')
    expect(value).toHaveClass('@min-[13rem]:text-xl', '@min-[16rem]:text-2xl')
    expect(value).not.toHaveClass('@min-[11rem]:text-xl', '@min-[13rem]:text-2xl')
    // 15 chars is still the short rule.
    render(<StatCard {...base} value={'-$12,345,678.90'} />)
    expect(screen.getByText('-$12,345,678.90')).toHaveClass('@min-[13rem]:text-2xl')
  })

  // QA-R7-HIGH-1: the icon shares the title row, never the value's row, so the value gets the full width.
  it('puts the icon in the title row and the value below it', () => {
    render(<StatCard {...base} />)
    const titleRow = screen.getByTestId('ico').parentElement!.parentElement!
    expect(titleRow).toContainElement(screen.getByText('Title'))
    expect(titleRow).not.toContainElement(screen.getByText('$1.00'))
    expect(screen.getByText('$1.00').closest('.\\@container')).not.toBeNull()
  })

  // QA-R8-LOW-1 / SO-R8-L-5: with no value yet, a bar of the value's 32px line stands in for it,
  // so a loading card is as tall as a loaded one.
  it('shows a value-height placeholder while the value is missing', () => {
    const { value: _value, ...loading } = base
    const { container } = render(<StatCard {...loading} />)
    const bar = container.querySelector('[data-slot="stat-value-skeleton"]')
    expect(bar).toHaveClass('h-8', 'w-32')
    expect(container.querySelector('[data-slot="stat-value"]')).toBeNull()
  })

  it('shows the value, not the placeholder, once it is there', () => {
    const { container } = render(<StatCard {...base} />)
    expect(container.querySelector('[data-slot="stat-value"]')).toHaveTextContent('$1.00')
    expect(container.querySelector('[data-slot="stat-value-skeleton"]')).toBeNull()
  })

  it('hint: a hover tooltip on the help icon', async () => {
    const { container } = render(<StatCard {...base} />)
    await userEvent.hover(container.querySelector('.cursor-help')!)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Hint')
  })

  it('no hint: no help icon, no tooltip', () => {
    const { hint: _hint, ...noHint } = base
    const { container } = render(<StatCard {...noHint} />)
    expect(container.querySelector('.cursor-help')).toBeNull()
  })

  it('positive trend: green, + sign, one decimal', () => {
    render(<StatCard {...base} trend={{ value: 12.345, label: 'vs prev' }} />)
    const t = screen.getByText('+12.3% vs prev')
    expect(t).toHaveClass('text-green-500')
    expect(t).not.toHaveClass('text-red-500')
  })

  it('zero trend counts as non-negative (+0.0%, green)', () => {
    render(<StatCard {...base} trend={{ value: 0, label: 'vs prev' }} />)
    expect(screen.getByText('+0.0% vs prev')).toHaveClass('text-green-500')
  })

  it('negative trend: red, no + sign', () => {
    render(<StatCard {...base} trend={{ value: -5.25, label: 'vs prev' }} />)
    const t = screen.getByText('-5.3% vs prev')
    expect(t).toHaveClass('text-red-500')
    expect(t).not.toHaveClass('text-green-500')
  })

  it('sub renders in a muted <p>; absent sub renders no extra paragraph', () => {
    const withSub = render(<StatCard {...base} sub="Subtext" />)
    expect(screen.getByText('Subtext')).toHaveClass('text-xs', 'text-muted-foreground')
    expect(withSub.container.querySelectorAll('p')).toHaveLength(3)
    withSub.unmount()
    const without = render(<StatCard {...base} />)
    expect(without.container.querySelectorAll('p')).toHaveLength(2)
  })

  it('trend line carries its layout classes', () => {
    render(<StatCard {...base} trend={{ value: 1, label: 'x' }} />)
    expect(screen.getByText('+1.0% x')).toHaveClass(
      'flex',
      'items-center',
      'gap-1',
      'text-xs',
      'font-medium',
    )
  })

  it('zero trend shows the UP arrow (boundary: >= 0)', () => {
    const { container } = render(<StatCard {...base} trend={{ value: 0, label: 'x' }} />)
    expect(container.querySelector('svg.lucide-trending-up')).not.toBeNull()
    expect(container.querySelector('svg.lucide-trending-down')).toBeNull()
  })

  it('shows the trend arrow matching the sign', () => {
    const up = render(<StatCard {...base} trend={{ value: 1, label: 'x' }} />)
    expect(up.container.querySelector('svg.lucide-trending-up')).not.toBeNull()
    expect(up.container.querySelector('svg.lucide-trending-down')).toBeNull()
    up.unmount()
    const down = render(<StatCard {...base} trend={{ value: -1, label: 'x' }} />)
    expect(down.container.querySelector('svg.lucide-trending-down')).not.toBeNull()
    expect(down.container.querySelector('svg.lucide-trending-up')).toBeNull()
  })
})

// ── CompanyAccountCard ────────────────────────────────────────────────────────

type Account = { balance: number; walletAddress: string | null } | undefined

function mockAccount(account: Account, isLoading = false) {
  useQueryMock.mockReturnValue({ data: account, isLoading })
}

describe('CompanyAccountCard', () => {
  it('queries the company-account key', () => {
    mockAccount({ balance: 1, walletAddress: null })
    render(<CompanyAccountCard />)
    expect(useQueryMock).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ['company-account'], queryFn: expect.any(Function) }),
    )
  })

  it('renders the balance and the shortened wallet address', () => {
    mockAccount({ balance: 4200, walletAddress: '0x1234567890abcdef1234567890abcdef12345678' })
    render(<CompanyAccountCard />)
    const section = screen.getByTestId('stats-company-account-balance')
    expect(section).toHaveTextContent('4,200.00 USDT')
    expect(section).toHaveTextContent('0x1234…5678')
    expect(screen.queryByText('Гаманець не налаштовано')).not.toBeInTheDocument()
  })

  it('shows the not-configured note and an em dash when there is no account / wallet', () => {
    mockAccount(undefined)
    render(<CompanyAccountCard />)
    const section = screen.getByTestId('stats-company-account-balance')
    expect(section).toHaveTextContent('—')
    expect(screen.getByText('Гаманець не налаштовано')).toBeInTheDocument()
  })

  it('not-configured note when the account exists but the wallet is null', () => {
    mockAccount({ balance: 0, walletAddress: null })
    render(<CompanyAccountCard />)
    expect(screen.getByTestId('stats-company-account-balance')).toHaveTextContent('0.00 USDT')
    expect(screen.getByText('Гаманець не налаштовано')).toBeInTheDocument()
  })

  it('renders a skeleton (no balance, no note) while loading', () => {
    mockAccount(undefined, true)
    render(<CompanyAccountCard />)
    const section = screen.getByTestId('stats-company-account-balance')
    expect(section).not.toHaveTextContent('USDT —')
    expect(screen.queryByText('Гаманець не налаштовано')).not.toBeInTheDocument()
    expect(section.querySelectorAll('.animate-pulse')).toHaveLength(2)
  })
})

// ── ComplianceReceiverRow ─────────────────────────────────────────────────────

function makeReceiver(
  over: Partial<IncomeComplianceReceiverDto> = {},
): IncomeComplianceReceiverDto {
  return {
    userId: 'r1',
    displayName: 'Ivan Petrov',
    role: 'SENIOR',
    expected: 4,
    submitted: 1,
    pendingCount: 0,
    accruedCount: 0,
    missingProjects: [
      {
        projectId: 'p1',
        name: 'Proj',
        companyName: 'Co',
        submitted: false,
        pendingValidation: false,
        accrued: false,
      },
    ],
    ...over,
  }
}

function rowParts(userId = 'r1') {
  const row = screen.getByTestId(`compliance-row-${userId}`)
  const dot = row.querySelector<HTMLElement>('span.h-2.w-2')!
  const bar = row.querySelector<HTMLElement>('.h-full.rounded-full')!
  return { row, dot, bar }
}

describe('ComplianceReceiverRow — status styling', () => {
  it('complete: green accent / dot / bar', () => {
    render(
      <ComplianceReceiverRow
        receiver={makeReceiver({ expected: 2, submitted: 2, missingProjects: [] })}
      />,
    )
    const { row, dot, bar } = rowParts()
    expect(row).toHaveClass('rounded-lg', 'border', 'border-l-2', 'bg-card', 'border-l-green-500')
    expect(dot).toHaveClass('rounded-full', 'shrink-0', 'bg-green-500')
    expect(bar).toHaveClass('transition-all', 'bg-green-500')
    expect(bar.style.width).toBe('100%')
  })

  it('pending: amber accent / dot / bar', () => {
    render(
      <ComplianceReceiverRow
        receiver={makeReceiver({ expected: 4, submitted: 1, pendingCount: 3 })}
      />,
    )
    const { row, dot, bar } = rowParts()
    expect(row).toHaveClass('border-l-amber-500')
    expect(dot).toHaveClass('bg-amber-500')
    expect(bar).toHaveClass('bg-amber-500')
    expect(bar.style.width).toBe('25%')
  })

  it('lagging: red accent / dot / bar', () => {
    render(<ComplianceReceiverRow receiver={makeReceiver()} />)
    const { row, dot, bar } = rowParts()
    expect(row).toHaveClass('border-l-red-500')
    expect(dot).toHaveClass('bg-red-500')
    expect(bar).toHaveClass('bg-red-500')
    expect(row).not.toHaveClass('border-l-green-500')
  })

  it('bar width is clamped to a minimum of 2%', () => {
    render(<ComplianceReceiverRow receiver={makeReceiver({ expected: 4, submitted: 0 })} />)
    expect(rowParts().bar.style.width).toBe('2%')
  })

  it('rounds the percentage (1 of 3 -> 33%)', () => {
    render(<ComplianceReceiverRow receiver={makeReceiver({ expected: 3, submitted: 1 })} />)
    expect(rowParts().bar.style.width).toBe('33%')
  })

  it('expected = 0 counts as fully covered (100%)', () => {
    render(
      <ComplianceReceiverRow
        receiver={makeReceiver({ expected: 0, submitted: 0, missingProjects: [] })}
      />,
    )
    expect(rowParts().bar.style.width).toBe('100%')
  })

  it('shows initials, name, submitted/expected', () => {
    render(<ComplianceReceiverRow receiver={makeReceiver()} />)
    const { row } = rowParts()
    expect(row).toHaveTextContent('IP')
    expect(screen.getByTitle('Ivan Petrov')).toBeInTheDocument()
    expect(row).toHaveTextContent('1/4')
  })
})

describe('ComplianceReceiverRow — expand toggle', () => {
  it('with missing projects: collapsed by default, toggles aria-expanded and the detail drawer', () => {
    render(<ComplianceReceiverRow receiver={makeReceiver()} />)
    const toggle = screen.getByTestId('compliance-toggle-r1')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveClass('cursor-pointer')
    expect(toggle).not.toHaveClass('cursor-default')
    expect(screen.queryByTestId('compliance-detail-r1')).not.toBeInTheDocument()
    expect(toggle.querySelector('svg.lucide-chevron-down')).not.toHaveClass('rotate-180')

    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('compliance-detail-r1')).toBeInTheDocument()
    expect(toggle.querySelector('svg.lucide-chevron-down')).toHaveClass('rotate-180')

    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
  })

  it('without missing projects: not expandable, no aria-expanded, check icon instead of chevron', () => {
    render(
      <ComplianceReceiverRow
        receiver={makeReceiver({ expected: 1, submitted: 1, missingProjects: [] })}
      />,
    )
    const toggle = screen.getByTestId('compliance-toggle-r1')
    expect(toggle).not.toHaveAttribute('aria-expanded')
    expect(toggle).toHaveClass('cursor-default')
    expect(toggle).not.toHaveClass('cursor-pointer')
    fireEvent.click(toggle)
    expect(screen.queryByTestId('compliance-detail-r1')).not.toBeInTheDocument()
    expect(toggle.querySelector('svg.lucide-chevron-down')).toBeNull()
    expect(
      toggle.querySelector('svg.lucide-circle-check-big, svg.lucide-check-circle-2'),
    ).not.toBeNull()
  })
})

// ── ComplianceKpi ─────────────────────────────────────────────────────────────

describe('ComplianceKpi', () => {
  it.each<['default' | 'green' | 'red' | 'amber', string]>([
    ['default', 'text-foreground'],
    ['green', 'text-green-500'],
    ['red', 'text-red-500'],
    ['amber', 'text-amber-500'],
  ])('colour %s -> value class %s', (color, cls) => {
    render(<ComplianceKpi label="Label" value="7" sub="Sub" color={color} />)
    expect(screen.getByText('7')).toHaveClass('text-2xl', 'font-bold', 'tabular-nums', 'mt-1', cls)
    expect(screen.getByText('Label')).toHaveClass(
      'text-[11px]',
      'uppercase',
      'tracking-wider',
      'text-muted-foreground',
    )
    expect(screen.getByText('Sub')).toHaveClass('text-xs', 'text-muted-foreground', 'mt-0.5')
  })
})

// ── ComplianceReceiverRow — toggle / drawer classes ───────────────────────────

describe('ComplianceReceiverRow — classes', () => {
  it('toggle button layout classes (clickable vs not)', () => {
    const { unmount } = render(<ComplianceReceiverRow receiver={makeReceiver()} />)
    expect(screen.getByTestId('compliance-toggle-r1')).toHaveClass(
      'w-full',
      'flex',
      'items-center',
      'gap-3',
      'px-3',
      'py-2.5',
      'text-left',
      'hover:bg-muted/30',
    )
    unmount()
    render(
      <ComplianceReceiverRow
        receiver={makeReceiver({ expected: 1, submitted: 1, missingProjects: [] })}
      />,
    )
    expect(screen.getByTestId('compliance-toggle-r1')).toHaveClass(
      'w-full',
      'flex',
      'items-center',
      'gap-3',
      'px-3',
      'py-2.5',
      'text-left',
    )
  })

  it('badge pill and chevron classes', () => {
    render(<ComplianceReceiverRow receiver={makeReceiver()} />)
    const toggle = screen.getByTestId('compliance-toggle-r1')
    const badge = screen.getByText('3 без доходу')
    expect(badge).toHaveClass(
      'rounded',
      'px-2',
      'py-0.5',
      'text-[11px]',
      'font-medium',
      'shrink-0',
      'bg-red-500/10',
      'text-red-500',
    )
    expect(toggle.querySelector('svg.lucide-chevron-down')).toHaveClass(
      'h-4',
      'w-4',
      'text-muted-foreground',
      'shrink-0',
      'transition-transform',
    )
  })

  it('drawer dot / status classes for missing vs in-progress projects', () => {
    render(
      <ComplianceReceiverRow
        receiver={makeReceiver({
          missingProjects: [
            {
              projectId: 'pm',
              name: 'Missing',
              companyName: 'Co',
              submitted: false,
              pendingValidation: false,
              accrued: false,
            },
            {
              projectId: 'pp',
              name: 'Pending',
              companyName: 'Co',
              submitted: false,
              pendingValidation: true,
              accrued: false,
            },
          ],
        })}
      />,
    )
    fireEvent.click(screen.getByTestId('compliance-toggle-r1'))
    expect(screen.getByTestId('compliance-project-dot-pm')).toHaveClass(
      'h-1.5',
      'w-1.5',
      'rounded-full',
      'shrink-0',
      'bg-red-500',
    )
    expect(screen.getByTestId('compliance-project-status-pm')).toHaveClass(
      'text-xs',
      'font-medium',
      'text-red-500',
    )
    expect(screen.getByTestId('compliance-project-dot-pp')).toHaveClass('bg-amber-500')
    expect(screen.getByTestId('compliance-project-status-pp')).toHaveClass(
      'text-xs',
      'font-medium',
      'text-amber-500',
    )
  })
})

// ── IncomeComplianceSection ───────────────────────────────────────────────────

function compliance(
  totals: Partial<{ expectedProjects: number; submittedProjects: number }>,
  receivers: IncomeComplianceReceiverDto[] = [],
) {
  return {
    month: '2026-06',
    totals: {
      expectedProjects: 5,
      submittedProjects: 2,
      laggingReceivers: 1,
      completeReceivers: 1,
      pendingProjects: 1,
      accruedProjects: 0,
      ...totals,
    },
    receivers,
  }
}

describe('IncomeComplianceSection', () => {
  it('wires its query: key, volatile staleTime and the finance API call', () => {
    useQueryMock.mockReturnValue({ data: undefined, isLoading: false, isError: false })
    render(<IncomeComplianceSection />)
    const opts = useQueryMock.mock.calls[0]![0] as {
      queryKey: unknown[]
      staleTime: number
      queryFn: () => unknown
    }
    expect(opts.queryKey).toEqual(['income-compliance'])
    expect(opts.staleTime).toBe(60_000)
    vi.mocked(financeApi.getIncomeCompliance).mockResolvedValueOnce(compliance({}))
    void opts.queryFn()
    expect(financeApi.getIncomeCompliance).toHaveBeenCalledTimes(1)
  })

  it('renders nothing but the heading when there is no data and no error', () => {
    useQueryMock.mockReturnValue({ data: undefined, isLoading: false, isError: false })
    render(<IncomeComplianceSection />)
    expect(screen.getByTestId('income-compliance-section')).toBeInTheDocument()
    expect(screen.queryByTestId('compliance-list')).not.toBeInTheDocument()
    expect(screen.queryByTestId('income-compliance-error')).not.toBeInTheDocument()
  })

  it('error state with a working retry button', () => {
    const refetch = vi.fn()
    useQueryMock.mockReturnValue({ isError: true, isLoading: false, refetch, isRefetching: false })
    render(<IncomeComplianceSection />)
    expect(screen.getByTestId('income-compliance-error')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('income-compliance-retry'))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('retry is disabled while refetching', () => {
    useQueryMock.mockReturnValue({
      isError: true,
      isLoading: false,
      refetch: vi.fn(),
      isRefetching: true,
    })
    render(<IncomeComplianceSection />)
    expect(screen.getByTestId('income-compliance-retry')).toBeDisabled()
  })

  it('coverage % and the X / N value in the first KPI (2 of 5 -> 40%)', () => {
    useQueryMock.mockReturnValue({ data: compliance({}), isLoading: false, isError: false })
    render(<IncomeComplianceSection />)
    expect(screen.getByText('2 / 5')).toBeInTheDocument()
    expect(screen.getByText(/покриття 40%/)).toBeInTheDocument()
  })

  it('coverage rounds (1 of 3 -> 33%)', () => {
    useQueryMock.mockReturnValue({
      data: compliance({ expectedProjects: 3, submittedProjects: 1 }),
      isLoading: false,
      isError: false,
    })
    render(<IncomeComplianceSection />)
    expect(screen.getByText(/покриття 33%/)).toBeInTheDocument()
  })

  it('no expected projects -> 100% coverage, not NaN', () => {
    useQueryMock.mockReturnValue({
      data: compliance({ expectedProjects: 0, submittedProjects: 0 }),
      isLoading: false,
      isError: false,
    })
    render(<IncomeComplianceSection />)
    expect(screen.getByText('0 / 0')).toBeInTheDocument()
    expect(screen.getByText(/покриття 100%/)).toBeInTheDocument()
  })
})
