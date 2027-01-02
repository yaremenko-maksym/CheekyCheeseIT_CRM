/**
 * `FinanceChart` — metric, period total, month selection (press, keyboard, steppers) and the text
 * equivalent. The drawing itself is `MonthlyPlot.test.tsx`.
 */
import { useState } from 'react'
import { act, fireEvent, render as rtlRender, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
  default: ({
    data,
    selectedIndex,
    scale,
    signed,
  }: {
    data: unknown
    selectedIndex: number
    scale: { unit: number }
    signed: boolean
  }) => (
    <div
      data-testid="plot-stub"
      data-selected={selectedIndex}
      data-unit={scale.unit}
      data-signed={signed}
    >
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
/** The text with every no-break space as a plain one. */
const plain = (el: HTMLElement | undefined) => el?.textContent?.replace(/\s/g, ' ')

/** A press at `x` px of a plot 352 px wide: 40 axis, 3 bands of 100, 12 right inset. */
function pressPlot(x: number) {
  plot().getBoundingClientRect = () => ({ left: 100, width: 352 }) as DOMRect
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
    expect(plain(total())).toBe('+10,00 USD')
    expect(screen.getByText('за останні 3 місяці з даними')).toBeInTheDocument()
    expect(await screen.findByTestId('plot-stub')).toHaveTextContent(
      '[{"month":"2026-01","value":30},{"month":"2026-02","value":-110},{"month":"2026-03","value":90}]',
    )
  })

  it.each([
    ['Дохід', '450,00 USD', 100],
    ['Витрати', '300,00 USD', 40],
    ['Зарплати', '140,00 USD', 30],
  ])('%s: its own title, total and bars, one legend item', async (label, sum, first) => {
    render(<Harness />)
    expect(screen.getByText('Збиток')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('radio', { name: label }))
    expect(screen.getByRole('heading', { name: label })).toBeInTheDocument()
    expect(plain(total())).toBe(sum)
    expect(await screen.findByTestId('plot-stub')).toHaveTextContent(
      `{"month":"2026-01","value":${first}}`,
    )
    // Only the profit is labelled with a plus.
    expect(screen.getByTestId('plot-stub')).toHaveAttribute('data-signed', 'false')
    await userEvent.click(screen.getByRole('radio', { name: 'Прибуток' }))
    expect(screen.getByTestId('plot-stub')).toHaveAttribute('data-signed', 'true')
    await userEvent.click(screen.getByRole('radio', { name: label }))
    expect(screen.queryByText('Збиток')).not.toBeInTheDocument()
    const legend = within(screen.getByTestId('finance-chart-legend')).getAllByRole('listitem')
    expect(legend.map((item) => item.textContent)).toEqual(['USD', label])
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
    ['6 міс.', '+31 300,10 USD', 'за останні 6 місяців з даними'],
    ['12 міс.', '+63 600,10 USD', 'за останні 12 місяців з даними'],
    ['Усі', '+79 500,10 USD', 'за 14 місяців з даними'],
  ])('%s: total and caption', async (name, sum, caption) => {
    render(<Harness all={FOURTEEN_MONTHS} />)
    await userEvent.click(screen.getByRole('radio', { name }))
    expect(screen.getByRole('radio', { name })).toBeChecked()
    expect(plain(total())).toBe(sum)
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
    pressPlot(150)
    expect(slot()).toHaveAttribute('role', 'status')
    expect(slot()).toHaveTextContent(/^лютий 2026/)
    const rows = within(slot())
      .getAllByRole('term')
      .map((dt, i) => [dt.textContent, plain(within(slot()).getAllByRole('definition')[i])])
    expect(rows).toEqual([
      ['Чистий', '−110,00 USD'],
      ['Дохід', '200,00 USD'],
      ['Витрати', '250,00 USD'],
      ['Зарплати', '60,00 USD'],
    ])
    expect(await screen.findByTestId('plot-stub')).toHaveAttribute('data-selected', '1')
  })

  it('the month stays when the metric changes', async () => {
    render(<Harness />)
    pressPlot(150)
    await userEvent.click(screen.getByRole('radio', { name: 'Дохід' }))
    expect(slot()).toHaveTextContent(/^лютий 2026/)
  })

  it.each([
    ['a second press on the same month', () => pressPlot(150)],
    ['a press on the axis', () => pressPlot(20)],
    ['a press outside the card', () => fireEvent.click(screen.getByText('outside'))],
    ['Escape', () => fireEvent.keyDown(plot(), { key: 'Escape' })],
  ])('%s clears it', (_name, clear) => {
    render(<Harness />)
    pressPlot(150)
    expect(slot()).toHaveTextContent(/^лютий 2026/)
    clear()
    expect(slot()).toHaveTextContent('Клацніть стовпець, щоб побачити місяць')
    expect(screen.queryByRole('button', { name: 'Наступний місяць' })).not.toBeInTheDocument()
  })

  it('a press whose target is redrawn away still selects its month', () => {
    render(<Harness />)
    pressPlot(150)
    // Recharts replaces the pressed bar while the click is still on its way to the document.
    const bar = document.createElement('i')
    document.body.addEventListener('click', () => bar.remove(), { once: true })
    plot().append(bar)
    fireEvent.click(bar, { clientX: 100 + 50 })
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
    pressPlot(150)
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

describe('FinanceChart — a touch path to a month when the bands are narrow', () => {
  // The observer is driven by the test: happy-dom has no layout.
  let width = 0
  let resized = () => {}
  const disconnect = vi.fn()
  beforeEach(() => {
    disconnect.mockReset()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          resized = cb
        }
        observe() {}
        disconnect = disconnect
      },
    )
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })
  const steppers = () => screen.queryAllByRole('button', { name: /місяць$/ })

  // Three bands: 40 px axis, 12 px inset, 3 x 44 = 132.
  it.each([
    [0, 0],
    [183, 2],
    [184, 0],
  ])('plot %d px wide -> %d steppers at rest', (plotWidth, count) => {
    width = plotWidth
    render(<Harness />)
    expect(steppers()).toHaveLength(count)
  })

  it.each(['Попередній місяць', 'Наступний місяць'])(
    'the first press on «%s» selects the newest month and keeps the button',
    async (name) => {
      width = 183
      render(<Harness />)
      const button = screen.getByRole('button', { name })
      expect(button).not.toHaveAttribute('aria-disabled')
      expect(slot()).toHaveTextContent('Клацніть стовпець, щоб побачити місяць')
      await userEvent.click(button)
      expect(slot()).toHaveTextContent(/^березень 2026/)
      expect(button).toHaveFocus()
      expect(steppers()).toHaveLength(2)
    },
  )

  it('follows the width and stops watching with the card', () => {
    width = 184
    const { unmount } = render(<Harness />)
    expect(steppers()).toHaveLength(0)
    width = 183
    act(() => resized())
    expect(steppers()).toHaveLength(2)
    unmount()
    expect(disconnect).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['6', 315, 316],
    ['12', 579, 580],
    ['all', 579, 580],
  ] as const)(
    'while the months of «%s» load, the steppers hold their place and do nothing',
    async (period, narrow, wide) => {
      width = narrow
      const { unmount } = render(
        <FinanceChart months={undefined} period={period} onPeriodChange={() => {}} />,
      )
      expect(steppers()).toHaveLength(2)
      for (const button of steppers()) {
        expect(button).toHaveAttribute('aria-disabled', 'true')
        await userEvent.click(button)
      }
      expect(slot()).toHaveTextContent('Клацніть стовпець, щоб побачити місяць')
      unmount()
      width = wide
      render(<FinanceChart months={undefined} period={period} onPeriodChange={() => {}} />)
      expect(steppers()).toHaveLength(0)
    },
  )
})

describe('FinanceChart — the unit of the axis', () => {
  it('stands first in the legend and follows the metric; hidden while the months load', async () => {
    const { unmount } = render(<Harness all={FOURTEEN_MONTHS} />)
    const items = () => within(screen.getByTestId('finance-chart-legend')).getAllByRole('listitem')
    expect(items().map((li) => li.textContent)).toEqual(['тис. USD', 'Прибуток', 'Збиток'])
    expect(items()[0]).toHaveClass('text-muted-foreground')
    expect(items()[0]).not.toHaveClass('invisible')
    expect(await screen.findByTestId('plot-stub')).toHaveAttribute('data-unit', '1000')
    unmount()

    render(<Harness all={[{ ...THREE[0]!, income: 2_000_000 }]} />)
    expect(items()[0]).toHaveTextContent(/^USD$/)
    await userEvent.click(screen.getByRole('radio', { name: 'Дохід' }))
    expect(items()[0]).toHaveTextContent('млн USD')
  })

  it('while the months load it holds its place unseen', () => {
    render(<FinanceChart months={undefined} period="12" onPeriodChange={() => {}} />)
    const [unit] = within(screen.getByTestId('finance-chart-legend')).getAllByRole('listitem')
    expect(unit).toHaveTextContent('тис. USD')
    expect(unit).toHaveClass('invisible')
  })
})

describe('FinanceChart — text equivalent', () => {
  it('the plot label names the best and the worst month of the metric', async () => {
    render(<Harness />)
    expect(plot()).toHaveAccessibleName(
      /^Чистий прибуток за останні 3 місяці з даними\. Найбільше: березень 2026.*, \+90,00\sUSD\. Найменше: лютий 2026.*, −110,00\sUSD\.$/,
    )
    await userEvent.click(screen.getByRole('radio', { name: 'Дохід' }))
    expect(plot()).toHaveAccessibleName(
      /^Дохід за останні 3 місяці з даними\. Найбільше: лютий 2026.*, 200,00\sUSD/,
    )
  })

  it('a table holds every figure of the shown months', () => {
    render(<Harness />)
    const table = screen.getByRole('table', { name: 'Показники за місяцями' })
    const cells = within(table)
      .getAllByRole('row')
      .map((row) =>
        [...within(row).queryAllByRole('columnheader'), ...within(row).queryAllByRole('cell')].map(
          (c) => plain(c),
        ),
      )
    expect(cells).toEqual([
      ['Місяць', 'Чистий', 'Дохід', 'Витрати', 'Зарплати'],
      ['+30,00 USD', '100,00 USD', '40,00 USD', '30,00 USD'],
      ['−110,00 USD', '200,00 USD', '250,00 USD', '60,00 USD'],
      ['+90,00 USD', '150,00 USD', '10,00 USD', '50,00 USD'],
    ])
    expect(within(table).getAllByRole('rowheader')[1]).toHaveTextContent('лютий 2026')
  })
})

describe('FinanceChart — loading', () => {
  it('no paragraph holds a placeholder, which is a block', () => {
    const { container } = render(
      <FinanceChart months={undefined} period="12" onPeriodChange={() => {}} />,
    )
    /* eslint-disable testing-library/no-container, testing-library/no-node-access -- a placeholder has no role or text */
    expect(container.querySelector('[data-slot="value-skeleton"]')).toBeInTheDocument()
    expect(container.querySelector('p div')).toBeNull()
    /* eslint-enable testing-library/no-container, testing-library/no-node-access */
  })

  it('keeps the controls and holds the total and the plot empty; keys and presses do nothing', () => {
    render(<FinanceChart months={undefined} period="12" onPeriodChange={() => {}} />)
    expect(screen.getAllByRole('radio')).toHaveLength(7)
    expect(screen.queryByTestId('finance-chart-total')).not.toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(plot()).toBeEmptyDOMElement()
    expect(plot()).toHaveAccessibleName('Чистий прибуток')
    expect(fireEvent.keyDown(plot(), { key: 'ArrowLeft' })).toBe(true)
    pressPlot(150)
    expect(slot()).toHaveTextContent('Клацніть стовпець, щоб побачити місяць')
  })
})
