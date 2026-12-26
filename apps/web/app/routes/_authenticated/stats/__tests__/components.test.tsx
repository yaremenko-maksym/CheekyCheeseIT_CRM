/* eslint-disable testing-library/no-node-access, testing-library/no-container --
   these tests pin classes/SVG icons that have no role or label to query by */
/**
 * Unit tests for the components/utils extracted out of the /stats route
 * (pure move). They pin the rendered contract of each piece in isolation so
 * the extraction stays coverage-neutral under the mutation gate.
 */
import { describe, expect, it, beforeAll } from 'vitest'
import { CloudAlert } from 'lucide-react'
import { render as rtlRender, screen, waitFor, type RenderResult } from '@testing-library/react'
import type { ReactElement } from 'react'
import type { FinanceSummaryDto } from '@crm/shared'
import { SHELL_CONTENT_ID } from '@/components/shell/shell-ids'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

beforeAll(async () => {
  await loadCatalog('uk')
})

function render(ui: ReactElement): RenderResult {
  return rtlRender(ui, { wrapper: I18nTestProvider })
}

import { KpiGroup, StatsHeading } from '../components/KpiGroup'
import { NoteLine, RetryButton, StateCard } from '../components/StatsStates'
import { StatCard } from '../components/StatCard'
import { receiverInitials } from '../components/IncomeComplianceSection'
import { computeExtraStats } from '../utils/computeExtraStats'

// ── receiverInitials ──────────────────────────────────────────────────────────

describe('receiverInitials', () => {
  it.each<[string, string]>([
    ['Ivan Petrov', 'IP'],
    ['ivan petrov', 'IP'],
    ['ivan', 'IV'],
    ['a', 'A'],
    ['  Ivan   Petrov  ', 'IP'],
    ['Ivan Petrovych Sidorenko', 'IP'],
    ['', '?'],
    ['   ', '?'],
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
    expect(r.bestMonth).toBe(a)
  })

  // The float sums are 0.8049999999999999 and 0.30000000000000004.
  it('averages money exactly', () => {
    const b = { month: '2026-05', income: 0.7, expenses: 0, salaries: 0, profit: 0.1 }
    const c = { month: '2026-06', income: 0.105, expenses: 0, salaries: 0, profit: 0.2 }
    const r = computeExtraStats(summaryWith([b, c]))!
    expect(r.avgMonthlyIncome).toBe(0.4025)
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

// ── StatCard (the MANAGER balance card) ───────────────────────────────────────

describe('StatCard', () => {
  const base = { title: 'Title', value: '1.00 USD', icon: <i data-testid="ico" /> }

  it('renders the title, the value and the testid', () => {
    render(<StatCard {...base} color="blue" testId="kpi-x" />)
    expect(screen.getByTestId('kpi-x')).toHaveTextContent('Title1.00 USD')
  })

  it('omits the testid attribute when not provided', () => {
    const { container } = render(<StatCard {...base} color="blue" />)
    expect(container.querySelector('[data-testid]')?.getAttribute('data-testid')).toBe('ico')
  })

  it.each([
    ['red', 'text-red-500', 'bg-red-500/10'],
    ['blue', 'text-blue-500', 'bg-blue-500/10'],
  ] as const)('color %s -> value %s / icon box %s', (color, text, bg) => {
    render(<StatCard {...base} color={color} />)
    expect(screen.getByText('1.00 USD')).toHaveClass(
      'text-lg',
      'leading-8',
      '@min-[11rem]:text-xl',
      '@min-[13rem]:text-2xl',
      'whitespace-nowrap',
      'font-bold',
      'tabular-nums',
      text,
    )
    expect(screen.getByTestId('ico').parentElement!).toHaveClass(
      'rounded-lg',
      'p-2',
      'shrink-0',
      bg,
      text,
    )
  })

  // SO-R9-M-1: a figure over 15 chars (a stale `≈ ` prefix on a signed 8-digit amount, ~277px at
  // 24px) steps up later than a short one, so it still fits one line on the narrowest cards.
  it('steps a long value up later than a short one', () => {
    render(<StatCard {...base} color="blue" value={'≈ −12 345 678,90 USD'} />)
    const value = screen.getByText('≈ −12 345 678,90 USD')
    expect(value).toHaveClass('@min-[15rem]:text-xl', '@min-[18rem]:text-2xl')
    expect(value).not.toHaveClass('@min-[11rem]:text-xl', '@min-[13rem]:text-2xl')
    // 15 chars is still the short rule.
    render(<StatCard {...base} color="blue" value={'−234 567,90 USD'} />)
    expect(screen.getByText('−234 567,90 USD')).toHaveClass('@min-[13rem]:text-2xl')
  })

  // QA-R7-HIGH-1: the icon shares the title row, never the value's row, so the value gets the full width.
  it('puts the icon in the title row and the value below it', () => {
    render(<StatCard {...base} color="blue" />)
    const titleRow = screen.getByTestId('ico').parentElement!.parentElement!
    expect(titleRow).toContainElement(screen.getByText('Title'))
    expect(titleRow).not.toContainElement(screen.getByText('1.00 USD'))
    expect(screen.getByText('1.00 USD').closest('.\\@container')).not.toBeNull()
  })

  // QA-R8-LOW-1 / SO-R8-L-5: with no value yet, a bar of the value's 32px line stands in for it,
  // so a loading card is as tall as a loaded one.
  it('shows a value-height placeholder while the value is missing, the value once it is there', () => {
    const { container, rerender } = render(<StatCard title="Title" icon={base.icon} color="blue" />)
    expect(container.querySelector('[data-slot="stat-value-skeleton"]')).toHaveClass('h-8', 'w-32')
    expect(container.querySelector('[data-slot="stat-value"]')).toBeNull()
    rerender(<StatCard {...base} color="blue" />)
    expect(container.querySelector('[data-slot="stat-value"]')).toHaveTextContent('1.00 USD')
    expect(container.querySelector('[data-slot="stat-value-skeleton"]')).toBeNull()
  })
})

// ── KpiGroup ──────────────────────────────────────────────────────────────────

describe('KpiGroup and StatsHeading', () => {
  it.each([
    [3, 'sm:grid-cols-3', 'lg:grid-cols-4'],
    [4, 'lg:grid-cols-4', 'sm:grid-cols-3'],
  ])('%d tiles fill their row', (count, own, other) => {
    const items = Array.from({ length: count }, (_, i) => ({ label: `kpi ${i}`, value: '1' }))
    render(<KpiGroup testId="k" items={items} />)
    expect(screen.getByTestId('k')).toHaveClass(own)
    expect(screen.getByTestId('k')).not.toHaveClass(other)
  })

  it('a KPI without a caption yet holds its line with a no-break space', () => {
    render(<KpiGroup testId="k" items={[{ label: 'Дохід', value: '1.00 USD', sub: null }]} />)
    const [value, caption] = screen.getAllByRole('definition')
    expect(value).toHaveTextContent('1.00 USD')
    expect(caption!.textContent).toBe('\u00a0')
  })

  // 15 characters still fit at the larger steps; one longer figure sizes the whole group.
  it.each([
    ['a missing value', [undefined], 'text-base'],
    ['15 characters', ['−234 567,90 USD'], 'text-base'],
    ['16 characters beside a short one', ['1,00 USD', '1 234 567,90 USD'], 'text-sm'],
  ])('%s sets the size of every figure', (_name, values, size) => {
    render(<KpiGroup testId="k" items={values.map((value, i) => ({ label: `kpi ${i}`, value }))} />)
    for (const figure of screen.getAllByRole('definition')) expect(figure).toHaveClass(size)
  })

  it('the trailing value stands beside the heading, not in it', () => {
    render(<StatsHeading trailing="листопад 2026 р.">Контроль</StatsHeading>)
    expect(screen.getByRole('heading')).toHaveTextContent(/^Контроль$/)
    expect(screen.getByText('листопад 2026 р.').tagName).toBe('SPAN')
  })
})

// ── StatsStates ───────────────────────────────────────────────────────────────

describe('RetryButton: the focus after a retry that worked', () => {
  const page = (retry: boolean) => (
    <main id={SHELL_CONTENT_ID} tabIndex={-1}>
      <input aria-label="search" />
      {retry && <RetryButton onRetry={() => {}} busy={false} testId="retry" />}
    </main>
  )

  it('goes to the content of the page', async () => {
    const { rerender } = render(page(true))
    screen.getByTestId('retry').focus()
    rerender(page(false))
    await waitFor(() => expect(screen.getByRole('main')).toHaveFocus())
  })

  it('stays where the viewer has it', async () => {
    const { rerender } = render(page(true))
    screen.getByRole('textbox').focus()
    rerender(page(false))
    await Promise.resolve()
    expect(screen.getByRole('textbox')).toHaveFocus()
  })

  it('is not taken when nothing had it', async () => {
    const { rerender } = render(page(true))
    rerender(page(false))
    await Promise.resolve()
    expect(document.body).toHaveFocus()
  })
})

describe('RetryButton and NoteLine', () => {
  it('the retry is a 44 px secondary button; a link only when asked', () => {
    const { rerender } = render(<RetryButton onRetry={() => {}} busy={false} testId="r" />)
    expect(screen.getByRole('button')).toHaveClass('h-11', 'bg-secondary')
    rerender(<RetryButton onRetry={() => {}} busy={false} testId="r" variant="link" />)
    expect(screen.getByRole('button')).not.toHaveClass('bg-secondary')
  })

  it('a warning hides the note but leaves its lines', () => {
    const { rerender } = render(<NoteLine warning={null}>note</NoteLine>)
    expect(screen.getByText('note')).toHaveClass('leading-[18px]')
    expect(screen.getByText('note')).not.toHaveClass('invisible')
    rerender(<NoteLine warning={<b>warning</b>}>note</NoteLine>)
    expect(screen.getByText('note')).toHaveClass('leading-[18px]', 'invisible')
    expect(screen.getByText('warning')).toBeInTheDocument()
  })
})

describe('StateCard', () => {
  it.each([
    [true, 'centred'],
    [false, 'at the left edge'],
  ])('centred=%s: the text and the icon stand %s', (centred, _where) => {
    const { container } = rtlRender(
      <StateCard
        icon={CloudAlert}
        iconClass="size-5"
        title="Збій"
        text="Пізніше"
        {...(centred && { centred })}
      />,
    )
    expect(container.querySelectorAll('.text-center')).toHaveLength(centred ? 1 : 0)
    expect(container.querySelectorAll('.mx-auto')).toHaveLength(centred ? 1 : 0)
  })
})
