/**
 * `FinanceChart` — exact-text pins for the catalog-driven labels (task-i18n stage 6A).
 *
 * The chart used to key its data by Russian words (`Доход`, `Расходы`, …) and show those keys
 * as the tooltip's series names. The keys are now stable identifiers and the visible names go
 * through the catalog, so this file reads what an admin actually sees: the title, the mode
 * select's options, the swatch colour per mode, and the tooltip's series names.
 */
import { render as rtlRender, screen, within, type RenderOptions } from '@testing-library/react'
import type { ReactElement } from 'react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { ChartTooltip, FinanceChart } from './FinanceChart'

// Recharts measures a 0x0 container under happy-dom and renders nothing, so the data keys and
// the Y-axis domain the component computes would be unobservable. Thin stand-ins expose them.
vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  BarChart: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CartesianGrid: () => null,
  ReferenceLine: () => null,
  Tooltip: () => null,
  XAxis: () => null,
  YAxis: ({
    domain,
    tickFormatter,
  }: {
    domain?: [number, number]
    tickFormatter?: (v: number) => string
  }) => (
    <div data-testid="y-axis" data-domain={JSON.stringify(domain)}>
      {tickFormatter?.(-74686397)}
    </div>
  ),
  Bar: ({ dataKey, fill }: { dataKey: string; fill: string }) => (
    <div data-testid="bar" data-key={dataKey} data-fill={fill} />
  ),
}))

function render(ui: ReactElement, options?: RenderOptions) {
  return rtlRender(ui, { wrapper: I18nTestProvider, ...options })
}

const SUMMARY = {
  monthly: [
    { month: '2026-01', income: 100, expenses: 40, salaries: 30, profit: 30 },
    { month: '2026-02', income: 200, expenses: 50, salaries: 60, profit: 90 },
  ],
}

const profitMonth = (profit: number, i: number) => ({
  month: `2026-0${i + 1}`,
  income: 0,
  expenses: 0,
  salaries: 0,
  profit,
})

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('FinanceChart — labels', () => {
  it('shows the title and the default «Дохід» mode with its swatch colour', () => {
    render(<FinanceChart summary={SUMMARY} />)

    expect(screen.getByText('Динаміка за місяцями')).toBeInTheDocument()
    expect(screen.getByRole('combobox')).toHaveTextContent('Дохід')
    expect(screen.getByTestId('finance-chart-swatch')).toHaveStyle({ background: '#22c55e' })
  })

  it('lists the four modes by their uk labels, each switching the swatch colour', async () => {
    const user = userEvent.setup()
    render(<FinanceChart summary={SUMMARY} />)

    const expected: [string, string][] = [
      ['Прибуток', '#06b6d4'],
      ['Витрати', '#f97316'],
      ['Зарплати', '#a855f7'],
      ['Дохід', '#22c55e'],
    ]
    for (const [label, color] of expected) {
      await user.click(screen.getByRole('combobox'))
      const listbox = await screen.findByRole('listbox')
      expect(within(listbox).getAllByRole('option')).toHaveLength(4)
      await user.click(within(listbox).getByRole('option', { name: label }))
      expect(screen.getByRole('combobox')).toHaveTextContent(label)
      expect(screen.getByTestId('finance-chart-swatch')).toHaveStyle({ background: color })
    }
  })
})

// SO-R7-M-1 / SO-R8-M-1: the header row never wraps, and the title wraps to at most two
// leading-none lines (the title is 12px below sm, 14px from sm: at most 2 x 14px = the h-7
// select), so the card holds its skeleton height while the full title stays readable at 320. Literal classes, not the shared constant (CR-R8-H-1).
describe('FinanceChart — fixed height', () => {
  it('keeps the header on one line and the card at the shared height', () => {
    render(<FinanceChart summary={SUMMARY} className="h-full" />)

    expect(screen.getByTestId('finance-chart')).toHaveClass('min-h-[354px]', 'h-full')
    expect(screen.getByTestId('finance-chart-header')).toHaveClass('flex-nowrap')
    expect(screen.getByTestId('finance-chart-header')).not.toHaveClass('flex-wrap')
    expect(screen.getByTestId('finance-chart-title')).toHaveClass('min-w-0', 'leading-none')
    expect(screen.getByTestId('finance-chart-title')).not.toHaveClass('truncate')
    // eslint-disable-next-line testing-library/no-node-access -- CardTitle has no role or test id
    expect(screen.getByTestId('finance-chart-title').parentElement).toHaveClass(
      'text-xs',
      'sm:text-sm',
    )
    // eslint-disable-next-line testing-library/no-node-access -- CardHeader has no role or test id
    expect(screen.getByTestId('finance-chart-header').parentElement).toHaveClass(
      'px-4',
      'pb-2',
      'sm:px-6',
    )
    // eslint-disable-next-line testing-library/no-node-access -- CardTitle has no role or test id; it is the title span's parent that must shrink
    expect(screen.getByTestId('finance-chart-title').parentElement).toHaveClass('min-w-0')
    expect(screen.getByTestId('finance-chart-swatch')).toHaveClass('shrink-0')
    expect(screen.getByRole('combobox')).toHaveClass('h-7', 'w-28', 'sm:w-32', 'shrink-0')
  })
})

describe('FinanceChart — plotted series', () => {
  it('plots the matching data field and Y domain for each mode', async () => {
    const user = userEvent.setup()
    render(<FinanceChart summary={SUMMARY} />)

    // income [100, 200] → pad 10 → domain [0, 210]
    expect(screen.getAllByTestId('bar').at(-1)).toHaveAttribute('data-key', 'income')
    expect(screen.getAllByTestId('y-axis')[0]).toHaveAttribute('data-domain', '[0,210]')

    const expected: [string, string, string][] = [
      ['Прибуток', 'profit', '[0,96]'], // [30, 90] → pad 6 → ceil(96)
      ['Витрати', 'expenses', '[0,51]'], // [40, 50] → pad 1 → 51
      ['Зарплати', 'salaries', '[0,63]'], // [30, 60] → pad 3 → 63
    ]
    for (const [label, key, domain] of expected) {
      await user.click(screen.getByRole('combobox'))
      await user.click(await screen.findByRole('option', { name: label }))
      expect(screen.getAllByTestId('bar').at(-1)).toHaveAttribute('data-key', key)
      expect(screen.getAllByTestId('y-axis')[0]).toHaveAttribute('data-domain', domain)
    }
  })
})

describe('FinanceChart — loss months', () => {
  it.each([
    ['every month a loss', [-1000000, -1005000, -1010000], '[-1011000,0]'],
    ['a loss and a profit', [-100, 200], '[-130,230]'],
  ])('%s: zero is on the axis', async (_name, profits, domain) => {
    const user = userEvent.setup()
    render(<FinanceChart summary={{ monthly: profits.map(profitMonth) }} />)
    await user.click(screen.getByRole('combobox'))
    await user.click(await screen.findByRole('option', { name: 'Прибуток' }))

    expect(screen.getAllByTestId('y-axis')[0]).toHaveAttribute('data-domain', domain)
  })
})

describe('FinanceChart — amounts', () => {
  it('labels the visible axis with short signed amounts', () => {
    render(<FinanceChart summary={SUMMARY} />)

    expect(screen.getAllByTestId('y-axis')[0]).toHaveTextContent('−$74.7M')
  })

  it('puts the minus before the dollar sign in the tooltip', () => {
    render(
      <ChartTooltip active payload={[{ dataKey: 'profit', value: -67896724, color: '#06b6d4' }]} />,
    )

    expect(screen.getByText('−$67,896,724.00')).toBeInTheDocument()
  })
})

describe('ChartTooltip — series names', () => {
  it('renders the catalog label for a known series, not its data key', () => {
    render(
      <ChartTooltip
        active
        label="2026-02"
        payload={[
          { dataKey: 'income', value: 1234.5, color: '#22c55e' },
          { dataKey: 'salaries', value: 60, color: '#a855f7' },
          { dataKey: 'profit', value: 30, color: '#06b6d4' },
          { dataKey: 'expenses', value: 40, color: '#f97316' },
        ]}
      />,
    )

    expect(screen.getByText('2026-02')).toBeInTheDocument()
    expect(screen.getByText('Дохід')).toBeInTheDocument()
    expect(screen.getByText('Зарплати')).toBeInTheDocument()
    expect(screen.getByText('Прибуток')).toBeInTheDocument()
    expect(screen.getByText('Витрати')).toBeInTheDocument()
    expect(screen.queryByText('income')).not.toBeInTheDocument()
    expect(screen.queryByText('salaries')).not.toBeInTheDocument()
    expect(screen.getByText('$1,234.50')).toBeInTheDocument()
  })

  it('falls back to the raw data key for a series it does not know', () => {
    render(<ChartTooltip active payload={[{ dataKey: 'mystery', value: 1, color: '#000' }]} />)

    expect(screen.getByText('mystery')).toBeInTheDocument()
  })

  it('renders nothing when inactive', () => {
    render(
      <ChartTooltip active={false} payload={[{ dataKey: 'income', value: 1, color: '#000' }]} />,
    )

    expect(screen.queryByText('Дохід')).not.toBeInTheDocument()
  })
})
