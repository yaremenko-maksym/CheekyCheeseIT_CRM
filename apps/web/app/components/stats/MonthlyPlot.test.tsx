/* eslint-disable testing-library/no-node-access, testing-library/no-container --
   bars and labels are SVG shapes with no role or label to query by */
/** The real recharts drawing: only the container that measures the page is replaced (happy-dom has no layout). */
import { cloneElement, type ReactElement } from 'react'
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { chartScale } from './chart-scale'
import { MonthlyPlot } from './MonthlyPlot'

vi.mock('recharts', async (original) => ({
  ...(await original<typeof import('recharts')>()),
  ResponsiveContainer: ({
    children,
  }: {
    children: ReactElement<{ width: number; height: number }>
  }) => cloneElement(children, { width: 652, height: 240 }),
}))

const months = (values: number[]) =>
  values.map((value, i) => ({ month: `2026-${String(i + 1).padStart(2, '0')}`, value }))
const plot = (values: number[], selectedIndex = -1, signed = true) => (
  <MonthlyPlot
    data={months(values)}
    selectedIndex={selectedIndex}
    scale={chartScale(values)}
    signed={signed}
  />
)
const draw = (values: number[], selectedIndex = -1) =>
  render(plot(values, selectedIndex), { wrapper: I18nTestProvider })
const axis = (root: HTMLElement) =>
  // `tspan` skips the hidden span recharts measures text with.
  [...root.querySelectorAll('.recharts-yAxis-tick-labels tspan')].map((t) => t.textContent)
const bars = (root: HTMLElement) => [...root.querySelectorAll('.recharts-bar-rectangle rect')]

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('MonthlyPlot', () => {
  it('gives every tick its own label when all months are a loss of nearly the same size', () => {
    const { container } = draw([-1000000, -1005000, -1010000])
    expect(axis(container)).toEqual(['−0,8', '−0,4', '0'])
  })

  it('round ticks from zero, in the unit of the legend, with the decimal sign of the language', async () => {
    const { container, unmount } = draw([7800, -1100])
    expect(axis(container)).toEqual(['−4', '0', '4', '8'])
    unmount()
    await loadCatalog('en')
    expect(axis(draw([-1000000]).container)).toEqual(['−0.8', '−0.4', '0'])
  })

  it('names the months in the locale, short', () => {
    draw([100, 200, 300])
    expect(screen.getByText('січ', { selector: 'tspan' })).toBeInTheDocument()
    expect(screen.getByText('бер', { selector: 'tspan' })).toBeInTheDocument()
  })

  it('a gain is solid, a loss is the hatch of this chart, both from the chart tokens', () => {
    const { container } = draw([100, -50])
    const [gain, loss] = bars(container)
    expect(gain).toHaveAttribute('fill', 'var(--chart-1)')
    const hatch = container.querySelector('pattern')!
    expect(hatch.querySelector('rect')).toHaveAttribute('fill', 'var(--chart-1)')
    expect(loss).toHaveAttribute('fill', `url(#${hatch.id})`)
  })

  it('labels every bar when there is room', () => {
    draw([7800, -1100])
    expect(screen.getByText('+7,8', { selector: 'text' })).toBeInTheDocument()
    expect(screen.getByText('−1,1', { selector: 'text' })).toBeInTheDocument()
  })

  // 600 px for all bands. The longest label, "+13,7", needs 35 of them: 17 months have 35.3, 18 have 33.3.
  it.each([
    [17, 17],
    [18, 0],
  ])(
    '%i months, one of them with a longer value: %i labels, never all but the best',
    (count, shown) => {
      const data = Array.from({ length: count }, (_, i) => ({
        month: new Date(Date.UTC(2025, i, 1)).toISOString().slice(0, 7),
        value: i === 3 ? 13_700 : 2_000,
      }))
      const { container } = render(
        <MonthlyPlot data={data} selectedIndex={-1} scale={chartScale([13_700])} signed />,
        { wrapper: I18nTestProvider },
      )
      expect(container.querySelectorAll('.recharts-bar-rectangle text')).toHaveLength(shown)
    },
  )

  it('the selected month keeps full ink with a ring, the others dim; none dims at rest', () => {
    const { container, rerender } = draw([100, 200, 300], 1)
    expect(bars(container).map((b) => b.getAttribute('opacity'))).toEqual(['0.45', '1', '0.45'])
    expect(bars(container)[1]).toHaveAttribute('stroke', 'var(--foreground)')
    rerender(plot([100, 200, 300]))
    expect(bars(container).map((b) => b.getAttribute('opacity'))).toEqual(['1', '1', '1'])
    expect(bars(container)[1]).toHaveAttribute('stroke', 'none')
    rerender(plot([100, 200, 300], 0))
    expect(bars(container).map((b) => b.getAttribute('opacity'))).toEqual(['1', '0.45', '0.45'])
  })

  it('draws small labels and horizontal grid lines only: no axis lines, ticks or tab stop', () => {
    const { container } = draw([100, 200, 300])
    expect(screen.getByText('січ', { selector: 'tspan' }).closest('text')).toHaveAttribute(
      'font-size',
      '11',
    )
    expect(container.querySelector('.recharts-cartesian-grid-horizontal line')).not.toBeNull()
    for (const part of ['grid-vertical', 'axis-line', 'axis-tick-line'])
      expect(container.querySelector(`.recharts-cartesian-${part}`)).toBeNull()
    // The focus belongs to the wrapper in `FinanceChart`.
    expect(container.querySelector('[tabindex="0"]')).toBeNull()
  })

  it('a shorter period does not break on the bars recharts still draws from the longer one', () => {
    const { container, rerender } = draw(Array.from({ length: 12 }, (_, i) => (i + 1) * 100))
    expect(bars(container)).toHaveLength(12)
    rerender(plot([100, 200, 300, 400, 500, 600]))
    expect(bars(container)).toHaveLength(6)
  })

  it('a turnover has no plus at its bar', () => {
    render(plot([7800, 1100], -1, false), { wrapper: I18nTestProvider })
    expect(screen.getByText('7,8', { selector: 'text' })).toBeInTheDocument()
    expect(screen.queryByText('+7,8')).not.toBeInTheDocument()
  })

  it('each band is where the press handler looks for it', () => {
    const { container } = draw([100, 200, 300])
    // 652 px: 40 px axis, 12 px right inset, three bands of 200 px, bars centred in them.
    const centres = bars(container).map(
      (b) => Number(b.getAttribute('x')) + Number(b.getAttribute('width')) / 2,
    )
    expect(centres).toEqual([140, 340, 540])
  })
})
