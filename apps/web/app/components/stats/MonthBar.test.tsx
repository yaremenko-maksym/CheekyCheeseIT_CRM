/* eslint-disable testing-library/no-container --
   the bar is an SVG shape with no role or label to query by */
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { MonthBar } from './MonthBar'

type Props = React.ComponentProps<typeof MonthBar>
function draw(over: Partial<Props> = {}) {
  const { container } = render(
    <svg>
      <MonthBar
        x={10}
        y={40}
        width={30}
        height={60}
        value={1500}
        label="+1,5"
        lossFill="url(#h)"
        state={undefined}
        {...over}
      />
    </svg>,
  )
  return container.querySelector('rect')!
}

describe('MonthBar', () => {
  it('a gain: solid, no ring, its label above the centre', () => {
    const rect = draw()
    expect(rect).toHaveAttribute('y', '40')
    expect(rect).toHaveAttribute('height', '60')
    expect(rect).toHaveAttribute('fill', 'var(--chart-1)')
    expect(rect).toHaveAttribute('stroke', 'none')
    expect(rect).toHaveAttribute('stroke-width', '1')
    expect(rect).toHaveAttribute('opacity', '1')
    const label = screen.getByText('+1,5')
    expect(label).toHaveAttribute('x', '25')
    expect(label).toHaveAttribute('y', '34')
  })

  it.each([
    ['a negative height from the zero line', { y: 100, height: -40 }],
    ['a positive one', { y: 60, height: 40 }],
  ])('a loss (%s): hatched, outlined, its label below', (_name, box) => {
    const rect = draw({ value: -1500, label: '−1,5', ...box })
    expect(rect).toHaveAttribute('y', '60')
    expect(rect).toHaveAttribute('height', '40')
    expect(rect).toHaveAttribute('fill', 'url(#h)')
    expect(rect).toHaveAttribute('stroke', 'var(--chart-1)')
    expect(screen.getByText('−1,5')).toHaveAttribute('y', '114')
  })

  it('zero is not a loss', () => {
    expect(draw({ value: 0, height: 0 })).toHaveAttribute('fill', 'var(--chart-1)')
  })

  it('selected: a 2 px ring; dimmed: 45 %', () => {
    const selected = draw({ state: 'selected' })
    expect(selected).toHaveAttribute('stroke', 'var(--foreground)')
    expect(selected).toHaveAttribute('stroke-width', '2')
    expect(selected).toHaveAttribute('opacity', '1')
    expect(draw({ state: 'dimmed' })).toHaveAttribute('opacity', '0.45')
  })

  it('a narrow bar has a label only while it is selected', () => {
    draw({ width: 23 })
    expect(screen.queryByText('+1,5')).not.toBeInTheDocument()
    draw({ width: 23, state: 'selected' })
    expect(screen.getByText('+1,5')).toBeInTheDocument()
  })

  it('a bar needs 6 px per character of its label', () => {
    draw({ width: 24 })
    expect(screen.getByText('+1,5')).toBeInTheDocument()
    draw({ width: 29, label: '+12,5' })
    expect(screen.queryByText('+12,5')).not.toBeInTheDocument()
    draw({ width: 30, label: '+12,5' })
    expect(screen.getByText('+12,5')).toBeInTheDocument()
  })
})
