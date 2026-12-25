/* eslint-disable testing-library/no-node-access, testing-library/no-container -- skeletons carry no role or text; their shape is the contract */
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ListRow } from '../list-row'
import { CardSkeleton, ChartSkeleton, FormSkeleton, ListSkeleton, RowSkeleton } from '../skeletons'

/** Every pulse block under a skeleton root, in DOM order. */
function bars(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('.animate-pulse'), (el) => el.className)
}

/** The skeleton row's grid. */
function skeletonGrid(container: HTMLElement): HTMLElement {
  const found = container.querySelector<HTMLElement>('[data-slot="list-row-grid"]')
  if (!found) throw new Error('no row grid')
  return found
}

describe('skeletons', () => {
  // L5 (OD-4): the skeleton is the loaded row's frame with placeholder bars.
  it('RowSkeleton has exactly the loaded two-line row geometry', () => {
    const { container } = render(<RowSkeleton />)
    const root = container.firstElementChild as HTMLElement
    const loaded = render(<ListRow title="Оренда офісу" meta="−1 200,00 USD" type="Витрата" />)

    expect(root.getAttribute('aria-hidden')).toBe('true')
    expect(skeletonGrid(container).className).toBe(
      loaded.container.querySelector('[data-slot="list-row-grid"]')?.className,
    )
    expect(root.className).toBe(loaded.container.querySelector('[data-slot="list-row"]')?.className)
  })

  it('RowSkeleton draws title and amount on line 1, type, project and time on line 2, and no lead circle', () => {
    const { container } = render(<RowSkeleton />)

    expect(container.querySelector('.rounded-full')).toBeNull()
    const areas = Array.from(skeletonGrid(container).children, (el) => el.className)
    expect(areas).toHaveLength(4)
    expect(areas[0]).toContain('[grid-area:title]')
    expect(areas[1]).toContain('[grid-area:amount]')
    expect(areas[2]).toContain('[grid-area:line2]')
    expect(areas[3]).toContain('[grid-area:trail]')
    expect(skeletonGrid(container)).toHaveClass(
      "[grid-template-areas:'title_amount'_'line2_trail']",
    )
    // Only a row with an action column has the amount in semibold.
    expect(areas[1]).not.toContain('font-semibold')
    // Each line box is the loaded 20 px line, so the bars cannot change the row height.
    for (const className of areas.slice(0, 3)) expect(className).toContain('min-h-5')
    expect(areas[3]).toMatch(/(^| )h-5( |$)/)
    expect(bars(container)).toHaveLength(5)
  })

  it('RowSkeleton with lead matches a loaded row that has a lead tile from 552px', () => {
    const { container } = render(<RowSkeleton lead />)
    const loaded = render(
      <ListRow title="Оренда офісу" type="Витрата" leading={<span className="size-9" />} />,
    )

    expect(skeletonGrid(container).className).toBe(
      loaded.container.querySelector('[data-slot="list-row-grid"]')?.className,
    )
    // Without `besideAction`: 552 px, for the areas and for the tile.
    expect(skeletonGrid(container)).toHaveClass(
      "@min-[552px]:[grid-template-areas:'lead_title_amount'_'lead_line2_trail']",
      '@min-[552px]:grid-cols-[36px_minmax(0,1fr)_max-content]',
    )
    const tile = skeletonGrid(container).firstElementChild as HTMLElement
    expect(tile.className).toContain('[grid-area:lead]')
    expect(tile.className).toContain('hidden')
    expect(tile.className).toContain('@min-[552px]:flex')
    expect(tile.firstElementChild?.className).toContain('size-9')
    expect(bars(container)).toHaveLength(6)
  })

  it('every pulse block turns its shimmer off under reduced motion', () => {
    const { container } = render(<RowSkeleton />)

    for (const className of bars(container)) {
      expect(className).toContain('motion-reduce:animate-none')
    }
  })

  it('CardSkeleton draws a bordered card with a title and two body lines', () => {
    const { container } = render(<CardSkeleton />)
    const root = container.firstElementChild as HTMLElement

    expect(root.getAttribute('aria-hidden')).toBe('true')
    expect(root.className).toContain('rounded-xl')
    expect(root.className).toContain('border-border')
    expect(root.className).toContain('p-4')
    const [heading, first, second] = bars(container)
    expect(heading).toContain('h-5')
    expect(heading).toContain('w-1/2')
    expect(first).toContain('h-4')
    expect(first).toContain('w-full')
    expect(second).toContain('h-4')
    expect(second).toContain('w-4/5')
  })

  it('ChartSkeleton draws a value line above a rounded plot area', () => {
    const { container } = render(<ChartSkeleton />)
    const root = container.firstElementChild as HTMLElement

    expect(root.getAttribute('aria-hidden')).toBe('true')
    expect(root.className).toContain('p-4')
    const [value, plot] = bars(container)
    expect(value).toContain('h-8')
    expect(value).toContain('w-24')
    expect(plot).toContain('h-40')
    expect(plot).toContain('w-full')
    expect(plot).toContain('rounded-lg')
  })

  it('FormSkeleton draws one label and one input block per field', () => {
    const { container } = render(<FormSkeleton fields={2} />)
    const root = container.firstElementChild as HTMLElement

    expect(root.getAttribute('aria-hidden')).toBe('true')
    expect(root.className).toContain('gap-5')
    const blocks = bars(container)
    expect(blocks).toHaveLength(4)
    expect(blocks[0]).toContain('h-3.5')
    expect(blocks[0]).toContain('w-1/3')
    expect(blocks[1]).toContain('h-12')
    expect(blocks[1]).toContain('w-full')
  })

  it('FormSkeleton defaults to three fields', () => {
    const { container } = render(<FormSkeleton />)

    expect(bars(container)).toHaveLength(6)
  })

  it('ListSkeleton renders the requested number of row placeholders', () => {
    const { container } = render(<ListSkeleton rows={4} />)

    expect(container.querySelectorAll('[data-slot="skeleton-row"]')).toHaveLength(4)
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true')
  })

  it('ListSkeleton defaults to three rows', () => {
    const { container } = render(<ListSkeleton />)

    expect(container.querySelectorAll('[data-slot="skeleton-row"]')).toHaveLength(3)
  })
})
