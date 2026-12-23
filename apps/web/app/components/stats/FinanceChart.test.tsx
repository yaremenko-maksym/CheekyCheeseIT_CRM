/**
 * `FinanceChart` — metric, period total, month selection (press, keyboard, steppers) and the text
 * equivalent. The drawing itself is `MonthlyPlot.test.tsx`.
 */
import { useState } from 'react'
import { fireEvent, render as rtlRender, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { monthsInPeriod, type ChartPeriod, type SummaryMonth } from './chart-months'
import { FOURTEEN_MONTHS } from '@/test/fixtures/fourteen-months'
import { FinanceChart } from './FinanceChart'

const env = vi.hoisted(() => ({ fine: true }))
vi.mock('@/hooks/use-device-class', () => ({
  FINE_POINTER_QUERY: 'fine',
  useMediaQuery: (query: string) => query === 'fine' && env.fine,
}))
vi.mock('./MonthlyPlot', () => ({
  default: ({ data, selectedIndex }: { data: unknown; selectedIndex: number }) => (
    <div data-testid="plot-stub" data-selected={selectedIndex}>
      {JSON.stringify(data)}
    </div>
  ),
}))

const THREE: SummaryMonth[] = [
  { month: '2026-01', income: 100, expenses: 40, salaries: 30, profit: 30 },
  { month: '2026-02', income: 200, expenses: 250, salaries: 60, profit: -110 },
  { month: '2026-03', income: 150, expenses: 10, salaries: 50, profit: 90 },
]

function Harness({ all = THREE }: { all?: SummaryMonth[] | undefined }) {
  const [period, setPeriod] = useState<ChartPeriod>('12')
  return (
    <>
      <FinanceChart
        months={monthsInPeriod(all, period)}
        period={period}
        onPeriodChange={setPeriod}
      />
      <button type="button">outside</button>
    </>
  )
}

const render = (ui: React.ReactElement) => rtlRender(ui, { wrapper: I18nTestProvider })
const slot = () => screen.getByTestId('finance-chart-slot')
const plot = () => screen.getByTestId('finance-chart-plot')
const total = () => screen.getByTestId('finance-chart-total')

/** A press at `x` px of a plot 368 px wide: 56 axis, 3 bands of 100, 12 right inset. */
function pressPlot(x: number) {
  plot().getBoundingClientRect = () => ({ left: 100, width: 368 }) as DOMRect
  fireEvent.click(plot(), { clientX: 100 + x })
}

beforeEach(async () => {
  env.fine = true
  await loadCatalog('uk')
})

describe('FinanceChart — metric and total', () => {
  it('opens on net profit with the period total', async () => {
    render(<Harness />)
    expect(screen.getByRole('heading', { name: 'Чистий прибуток' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Прибуток' })).toBeChecked()
    expect(total()).toHaveTextContent('$10.00')
    expect(screen.getByText('за 3 місяці')).toBeInTheDocument()
    expect(await screen.findByTestId('plot-stub')).toHaveTextContent(
      '[{"month":"2026-01","value":30},{"month":"2026-02","value":-110},{"month":"2026-03","value":90}]',
    )
  })

  it.each([
    ['Дохід', '$450.00', 100],
    ['Витрати', '$300.00', 40],
    ['Зарплати', '$140.00', 30],
  ])('%s: its own title, total and bars, one legend item', async (label, sum, first) => {
    render(<Harness />)
    expect(screen.getByText('Збиток')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('radio', { name: label }))
    expect(screen.getByRole('heading', { name: label })).toBeInTheDocument()
    expect(total()).toHaveTextContent(sum)
    expect(await screen.findByTestId('plot-stub')).toHaveTextContent(
      `{"month":"2026-01","value":${first}}`,
    )
    expect(screen.queryByText('Збиток')).not.toBeInTheDocument()
    const legend = within(screen.getByTestId('finance-chart-legend')).getAllByRole('listitem')
    expect(legend.map((item) => item.textContent)).toEqual([label])
  })

  it('names both controls for assistive tech', () => {
    render(<Harness />)
    expect(screen.getByRole('radiogroup', { name: 'Показник графіка' })).toBeInTheDocument()
    expect(screen.getByRole('radiogroup', { name: 'Період графіка' })).toBeInTheDocument()
  })
})

describe('FinanceChart — period', () => {
  // Sums of `FOURTEEN_MONTHS` counted by hand: the last 6, the last 12, all 14.
  it.each([
    ['6 міс.', '$31,300.10', 'за 6 місяців'],
    ['12 міс.', '$63,600.10', 'за 12 місяців'],
    ['Усі', '$79,500.10', 'за 14 місяців'],
  ])('%s: total and caption', async (name, sum, caption) => {
    render(<Harness all={FOURTEEN_MONTHS} />)
    await userEvent.click(screen.getByRole('radio', { name }))
    expect(screen.getByRole('radio', { name })).toBeChecked()
    expect(total()).toHaveTextContent(sum)
    expect(screen.getByText(caption)).toBeInTheDocument()
  })

  it('offers the three periods', () => {
    render(<Harness />)
    expect(screen.getByTestId('finance-chart-period-6')).toHaveTextContent('6 міс.')
    expect(screen.getByTestId('finance-chart-period-12')).toHaveTextContent('12 міс.')
    expect(screen.getByTestId('finance-chart-period-all')).toHaveTextContent('Усі')
  })

  it('a selected month that leaves the period is no longer selected', async () => {
    render(<Harness all={FOURTEEN_MONTHS} />)
    fireEvent.keyDown(plot(), { key: 'Home' })
    expect(slot()).toHaveTextContent('грудень 2025')
    await userEvent.click(screen.getByRole('radio', { name: '6 міс.' }))
    expect(slot()).toHaveTextContent('Клацніть стовпець, щоб побачити місяць')
    expect(await screen.findByTestId('plot-stub')).toHaveAttribute('data-selected', '-1')
  })
})

describe('FinanceChart — selected month', () => {
  it('a press on a band shows the four figures of that month', async () => {
    render(<Harness />)
    pressPlot(160)
    expect(slot()).toHaveAttribute('role', 'status')
    expect(slot()).toHaveTextContent(/^лютий 2026/)
    const rows = within(slot())
      .getAllByRole('term')
      .map((dt, i) => [dt.textContent, within(slot()).getAllByRole('definition')[i]?.textContent])
    expect(rows).toEqual([
      ['Чистий', '−$110.00'],
      ['Дохід', '$200.00'],
      ['Витрати', '$250.00'],
      ['Зарплати', '$60.00'],
    ])
    expect(await screen.findByTestId('plot-stub')).toHaveAttribute('data-selected', '1')
  })

  it('the month stays when the metric changes', async () => {
    render(<Harness />)
    pressPlot(160)
    await userEvent.click(screen.getByRole('radio', { name: 'Дохід' }))
    expect(slot()).toHaveTextContent(/^лютий 2026/)
  })

  it.each([
    ['a second press on the same month', () => pressPlot(160)],
    ['a press on the axis', () => pressPlot(20)],
    ['a press outside the card', () => fireEvent.click(screen.getByText('outside'))],
    ['Escape', () => fireEvent.keyDown(plot(), { key: 'Escape' })],
  ])('%s clears it', (_name, clear) => {
    render(<Harness />)
    pressPlot(160)
    expect(slot()).toHaveTextContent(/^лютий 2026/)
    clear()
    expect(slot()).toHaveTextContent('Клацніть стовпець, щоб побачити місяць')
    expect(screen.queryByRole('button', { name: 'Наступний місяць' })).not.toBeInTheDocument()
  })

  it('a press whose target is redrawn away still selects its month', () => {
    render(<Harness />)
    pressPlot(160)
    // Recharts replaces the pressed bar while the click is still on its way to the document.
    const bar = document.createElement('i')
    document.body.addEventListener('click', () => bar.remove(), { once: true })
    plot().append(bar)
    fireEvent.click(bar, { clientX: 100 + 60 })
    expect(bar.isConnected).toBe(false)
    expect(slot()).toHaveTextContent(/^січень 2026/)
  })

  it('arrow keys move it and stop at the edges; other keys and shortcuts are left alone', () => {
    render(<Harness />)
    expect(plot()).toHaveAttribute('tabindex', '0')
    expect(fireEvent.keyDown(plot(), { key: 'ArrowLeft' })).toBe(false)
    expect(slot()).toHaveTextContent(/^березень 2026/)
    fireEvent.keyDown(plot(), { key: 'ArrowLeft' })
    expect(slot()).toHaveTextContent(/^лютий 2026/)
    for (const modifier of ['altKey', 'ctrlKey', 'metaKey'])
      expect(fireEvent.keyDown(plot(), { key: 'ArrowLeft', [modifier]: true })).toBe(true)
    expect(fireEvent.keyDown(plot(), { key: 'Tab' })).toBe(true)
    expect(slot()).toHaveTextContent(/^лютий 2026/)
  })

  it('the steppers move by one month and stop, focusable, at the edge', async () => {
    render(<Harness />)
    pressPlot(160)
    const next = screen.getByRole('button', { name: 'Наступний місяць' })
    const prev = screen.getByRole('button', { name: 'Попередній місяць' })
    expect(next).not.toHaveAttribute('aria-disabled')
    expect(prev).not.toHaveAttribute('aria-disabled')
    await userEvent.click(next)
    expect(slot()).toHaveTextContent(/^березень 2026/)
    expect(next).toHaveAttribute('aria-disabled', 'true')
    expect(next).toHaveFocus()
    await userEvent.click(next)
    expect(slot()).toHaveTextContent(/^березень 2026/)
    await userEvent.click(prev)
    await userEvent.click(prev)
    expect(slot()).toHaveTextContent(/^січень 2026/)
    expect(prev).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(prev)
    expect(slot()).toHaveTextContent(/^січень 2026/)
  })

  it('stops listening for outside presses with the card', () => {
    const add = vi.spyOn(document, 'addEventListener')
    const remove = vi.spyOn(document, 'removeEventListener')
    const { unmount } = render(
      <FinanceChart months={THREE} period="12" onPeriodChange={() => {}} />,
    )
    const added = add.mock.calls.filter(([type, , capture]) => type === 'click' && capture === true)
    expect(added).toHaveLength(1)
    unmount()
    expect(remove).toHaveBeenCalledWith('click', added[0]![1], true)
    vi.restoreAllMocks()
  })

  it('the hint follows the pointer', () => {
    env.fine = false
    render(<Harness />)
    expect(slot()).toHaveTextContent('Торкніться стовпця, щоб побачити місяць')
  })
})

describe('FinanceChart — text equivalent', () => {
  it('the plot label names the best and the worst month of the metric', async () => {
    render(<Harness />)
    expect(plot()).toHaveAccessibleName(
      /^Чистий прибуток за 3 місяці\. Найбільше: березень 2026.*, \$90\.00\. Найменше: лютий 2026.*, −\$110\.00\.$/,
    )
    await userEvent.click(screen.getByRole('radio', { name: 'Дохід' }))
    expect(plot()).toHaveAccessibleName(/^Дохід за 3 місяці\. Найбільше: лютий 2026.*, \$200\.00/)
  })

  it('a table holds every figure of the shown months', () => {
    render(<Harness />)
    const table = screen.getByRole('table', { name: 'Показники за місяцями' })
    const cells = within(table)
      .getAllByRole('row')
      .map((row) =>
        [...within(row).queryAllByRole('columnheader'), ...within(row).queryAllByRole('cell')].map(
          (c) => c.textContent,
        ),
      )
    expect(cells).toEqual([
      ['Місяць', 'Чистий', 'Дохід', 'Витрати', 'Зарплати'],
      ['$30.00', '$100.00', '$40.00', '$30.00'],
      ['−$110.00', '$200.00', '$250.00', '$60.00'],
      ['$90.00', '$150.00', '$10.00', '$50.00'],
    ])
    expect(within(table).getAllByRole('rowheader')[1]).toHaveTextContent('лютий 2026')
  })
})

describe('FinanceChart — loading', () => {
  it('keeps the controls and holds the total and the plot empty; keys and presses do nothing', () => {
    render(<FinanceChart months={undefined} period="12" onPeriodChange={() => {}} />)
    expect(screen.getAllByRole('radio')).toHaveLength(7)
    expect(screen.queryByTestId('finance-chart-total')).not.toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(plot()).toBeEmptyDOMElement()
    expect(plot()).toHaveAccessibleName('Чистий прибуток')
    expect(fireEvent.keyDown(plot(), { key: 'ArrowLeft' })).toBe(true)
    pressPlot(160)
    expect(slot()).toHaveTextContent('Клацніть стовпець, щоб побачити місяць')
  })
})
