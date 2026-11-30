/* eslint-disable testing-library/no-node-access -- the row's geometry lives on its grid and slot wrappers, which carry no role */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Badge } from '../badge'
import { ListRow } from '../list-row'

/** Renders a row inside a minimal in-memory router, so `Link` has the context it needs. */
function renderWithRouter(ui: ReactNode) {
  const rootRoute = createRootRoute({ component: () => ui })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return router
}

describe('ListRow', () => {
  it('a single-line row is 56px minimum, so the hit area stays above 44px', async () => {
    renderWithRouter(<ListRow title="Оренда офісу" href="/transactions/1" />)

    const link = await screen.findByRole('link', { name: 'Оренда офісу' })
    expect(grid(link).className).toContain('min-h-14')
    expect(grid(link).className).not.toContain('min-h-16')
  })

  it('renders a router link for an internal href', async () => {
    renderWithRouter(<ListRow title="Оренда офісу" href="/transactions/1" />)

    const link = await screen.findByRole('link', { name: 'Оренда офісу' })
    expect(link.getAttribute('href')).toBe('/transactions/1')
  })

  it('navigates in the router on activation without a document load', async () => {
    const router = renderWithRouter(<ListRow title="Оренда офісу" href="/transactions/1" />)

    const link = await screen.findByRole('link', { name: 'Оренда офісу' })
    // The router prevents the browser's default (a document load) and navigates itself.
    expect(fireEvent.click(link)).toBe(false)
    await waitFor(() => expect(router.state.location.pathname).toBe('/transactions/1'))
  })

  it('keeps a plain anchor for an external href', async () => {
    renderWithRouter(<ListRow title="Оренда офісу" href="https://example.com/receipt" />)

    const link = await screen.findByRole('link', { name: 'Оренда офісу' })
    expect(link.getAttribute('href')).toBe('https://example.com/receipt')
    expect(fireEvent.click(link)).toBe(true)
  })

  it('keeps a plain anchor for a relative href that is not an in-app path', async () => {
    renderWithRouter(<ListRow title="Оренда офісу" href="receipts/42.pdf" />)

    const link = await screen.findByRole('link', { name: 'Оренда офісу' })
    expect(link.getAttribute('href')).toBe('receipts/42.pdf')
    expect(fireEvent.click(link)).toBe(true)
  })

  it('shows a visible inset focus ring on a link row', async () => {
    renderWithRouter(<ListRow title="Оренда офісу" href="/transactions/1" />)

    const link = await screen.findByRole('link', { name: 'Оренда офісу' })
    expect(link.className).toContain('focus-visible:ring-2')
    expect(link.className).toContain('focus-visible:ring-ring')
    expect(link.className).toContain('focus-visible:ring-inset')
  })

  it('shows the same focus ring on a button row', () => {
    render(<ListRow title="Оренда офісу" onPress={vi.fn()} />)

    expect(screen.getByRole('button', { name: 'Оренда офісу' }).className).toContain(
      'focus-visible:ring-inset',
    )
  })

  it('renders a button that runs onPress when given onPress', () => {
    const onPress = vi.fn()
    render(<ListRow title="Оренда офісу" onPress={onPress} />)

    fireEvent.click(screen.getByRole('button', { name: 'Оренда офісу' }))

    expect(onPress).toHaveBeenCalledTimes(1)
  })

  it('renders a plain row with neither a link nor a button', () => {
    render(<ListRow title="Оренда офісу" />)

    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText('Оренда офісу')).toBeTruthy()
  })

  it('shows the subtitle on line 2 and the meta as the trailing value', () => {
    render(
      <ListRow
        title="Оренда офісу"
        subtitle="Очікує"
        meta="−1 200,00 USD"
        leading={<span>АК</span>}
      />,
    )

    expect(screen.getByText('Очікує').className).toContain('[grid-area:line2]')
    expect(screen.getByText('−1 200,00 USD').className).toContain('tabular-nums')
    expect(screen.getByText('АК')).toBeTruthy()
  })

  it('omits the subtitle, meta and leading slots when they are not given', () => {
    render(<ListRow title="Оренда офісу" />)

    expect(screen.queryByText('АК')).toBeNull()
    expect(screen.queryByText('Очікує')).toBeNull()
    expect(screen.queryByText('−1 200,00 USD')).toBeNull()
  })

  // L1 (OD-7): a data title wraps with no line limit; the row grows.
  it('wraps the title and the subtitle with no line clamp', () => {
    render(<ListRow title={LONG} subtitle="Очікує" />)

    for (const text of [LONG, 'Очікує']) {
      const className = screen.getByText(text).className
      expect(className).not.toContain('line-clamp')
      expect(className).not.toContain('truncate')
      expect(className).toContain('[overflow-wrap:anywhere]')
    }
  })

  // L2: under 552 px the title and the amount are both 15 px on a 20 px line.
  it('sets the title and the amount to 15px on a 20px line under 552px', () => {
    render(<ListRow title="Оренда офісу" meta="−1 200,00 USD" />)

    for (const text of ['Оренда офісу', '−1 200,00 USD']) {
      const className = screen.getByText(text).className
      expect(className).toContain('text-[15px]')
      expect(className).toContain('leading-5')
      expect(className).toContain('@min-[552px]:text-base')
    }
  })

  // L3 (R7-05): the amount sits on line 1, never centred over both lines.
  it('puts the amount on line 1 and line-2 parts as separate elements', () => {
    render(
      <ListRow
        title={LONG}
        meta="−1 200,00 USD"
        type="Витрата"
        project="Проєкт «Альфа»"
        trailing={<span>14:20</span>}
      />,
    )

    const amount = screen.getByText('−1 200,00 USD')
    expect(amount.className).toContain('[grid-area:amount]')
    expect(amount.className).toContain('self-start')
    expect(amount.className).toContain('whitespace-nowrap')
    expect(screen.getByText(LONG).className).toContain('[grid-area:title]')
    expect(grid(amount).className).not.toContain('items-center')

    const type = screen.getByText('Витрата')
    const project = screen.getByText('Проєкт «Альфа»')
    expect(type).not.toBe(project)
    expect(type.parentElement).toBe(project.parentElement)
    expect(type.parentElement?.className).toContain('[grid-area:line2]')
    expect(screen.getByText('14:20').parentElement?.className).toContain('[grid-area:trail]')
    expect(screen.getByText('14:20').parentElement?.className).toContain('justify-self-end')
    expect(type.parentElement?.textContent).not.toMatch(/[·—]/)
  })

  // L4: 12 + 20 + 20 + 12 = 64 on the spacing scale; no off-scale padding.
  it('uses 12px vertical padding and a 64px two-line row', () => {
    render(<ListRow title="Оренда офісу" type="Витрата" />)

    const className = grid(screen.getByText('Оренда офісу')).className
    expect(className).toContain('py-3')
    expect(className).toContain('px-4')
    expect(className).toContain('min-h-16')
    expect(className).not.toMatch(/py-\[/)
  })

  it('reserves line 2 when only the trailing line-2 slot is given', () => {
    render(<ListRow title="Оренда офісу" trailing="14:20" />)

    expect(grid(screen.getByText('Оренда офісу')).className).toContain('min-h-16')
  })

  // L7: the one selection cue (--raised fill, 2 px --primary leading bar, aria-current).
  it('marks a selected row with aria-current, the raised fill and the leading bar', () => {
    render(<ListRow title="Оренда офісу" onPress={vi.fn()} selected />)

    const row = screen.getByRole('button', { name: 'Оренда офісу' })
    expect(row.getAttribute('aria-current')).toBe('true')
    expect(row.className).toContain('bg-raised')
    // Pressed keeps its own token, so pressing a selected row still reads as a press.
    expect(row.className).toContain('active:bg-accent')
    expect(row.className).not.toMatch(/(^| )bg-accent( |$)/)
    expect(row.className).toContain('shadow-[inset_2px_0_0_var(--primary)]')
  })

  it('leaves an unselected row without aria-current or the selection cue', () => {
    render(<ListRow title="Оренда офісу" onPress={vi.fn()} />)

    const row = screen.getByRole('button', { name: 'Оренда офісу' })
    expect(row.hasAttribute('aria-current')).toBe(false)
    expect(row.className).not.toContain('shadow-[inset')
    expect(row.className).not.toContain('bg-raised')
  })

  it('marks a selected link row with aria-current', async () => {
    renderWithRouter(<ListRow title="Оренда офісу" href="/transactions/1" selected />)

    const link = await screen.findByRole('link', { name: 'Оренда офісу' })
    expect(link.getAttribute('aria-current')).toBe('true')
  })

  // L7: the list ≥ 552 px variant is a container query on the row's own width.
  it('is a size container with the 36px lead track and the 72px type slot from 552px', () => {
    render(<ListRow title="Оренда офісу" type="Витрата" leading={<span>ic</span>} />)

    const root = screen.getByText('Оренда офісу').closest('[data-slot="list-row"]')
    expect(root?.className).toContain('@container')
    const className = grid(screen.getByText('Оренда офісу')).className
    expect(className).toContain('@min-[552px]:grid-cols-[36px_minmax(0,1fr)_max-content]')
    expect(screen.getByText('Витрата').className).toContain('@min-[552px]:w-18')
    // Under 552 px the type label names the kind, so the lead tile is dropped.
    const lead = screen.getByText('ic').parentElement
    expect(lead?.className).toContain('hidden')
    expect(lead?.className).toContain('@min-[552px]:flex')
  })

  it('keeps a generic leading icon at every width when the row has no type', () => {
    render(<ListRow title="Мова" leading={<span>ic</span>} />)

    const lead = screen.getByText('ic').parentElement
    expect(lead?.className).not.toContain('hidden')
    expect(lead?.className).toContain('[grid-area:lead]')
    expect(grid(screen.getByText('Мова')).className).toContain(
      'grid-cols-[auto_minmax(0,1fr)_max-content]',
    )
  })

  it('lays a row without a lead tile on the two-track title and line-2 areas', () => {
    render(<ListRow title="Оренда офісу" />)

    const className = grid(screen.getByText('Оренда офісу')).className
    expect(className).toContain("[grid-template-areas:'title_amount'_'line2_trail']")
    expect(className).toContain('grid-cols-[minmax(0,1fr)_max-content]')
    expect(className).not.toContain('lead')
  })

  it('renders only the grid slots the row has', () => {
    render(<ListRow title="Оренда офісу" type="Витрата" />)

    const row = grid(screen.getByText('Оренда офісу'))
    expect(areasOf(row)).toEqual(['title', 'line2'])
    // A type without a project is one line-2 element.
    expect(screen.getByText('Витрата').parentElement?.children).toHaveLength(1)
  })

  it('renders the amount and the trailing slot when given', () => {
    render(<ListRow title="Оренда офісу" meta="−1,00 USD" trailing="14:20" />)

    expect(areasOf(grid(screen.getByText('Оренда офісу')))).toEqual(['title', 'amount', 'trail'])
  })

  it('shows a generic leading icon as a flex cell', () => {
    render(<ListRow title="Мова" leading={<span>ic</span>} />)

    expect(screen.getByText('ic').parentElement?.className).toMatch(/(^| )flex( |$)/)
  })

  it('gives a plain selected row the selection cue and a plain unselected row none', () => {
    const { rerender } = render(<ListRow title="Оренда офісу" selected />)
    const root = () => screen.getByText('Оренда офісу').closest('[data-slot="list-row"]')

    expect(root()?.className).toContain('shadow-[inset_2px_0_0_var(--primary)]')
    expect(root()?.getAttribute('aria-current')).toBe('true')
    rerender(<ListRow title="Оренда офісу" />)
    expect(root()?.className).not.toContain('shadow-[inset')
    expect(root()?.hasAttribute('aria-current')).toBe(false)
  })

  // D1 (OD-4): line 2 is 20 px whatever the trailing slot holds, so the row stays at the skeleton's 64.
  it('fixes the trailing slot at the 20px line height and centres its content', () => {
    render(
      <ListRow
        title="Хмарний хостинг"
        meta="−86,40 USD"
        type="Витрата"
        trailing={
          <>
            <Badge size="compact">Очікує</Badge>
            <span>09:12</span>
          </>
        }
      />,
    )

    const trail = screen.getByText('09:12').parentElement as HTMLElement
    expect(trail.className).toMatch(/(^| )h-5( |$)/)
    expect(trail.className).not.toContain('min-h-5')
    expect(trail.className).toContain('items-center')
  })

  it('draws the compact status badge 18px tall: a 16px line and a 1px border', () => {
    render(<Badge size="compact">Очікує</Badge>)

    const className = screen.getByText('Очікує').className
    expect(className).toContain('h-[18px]')
    expect(className).toContain('leading-4')
    expect(className).toContain('py-0')
    expect(className).not.toContain('py-0.5')
  })

  it('keeps the default badge size unchanged', () => {
    render(<Badge>Очікує</Badge>)

    expect(screen.getByText('Очікує').className).toContain('py-0.5')
    expect(screen.getByText('Очікує').className).not.toContain('h-[18px]')
    expect(screen.getByText('Очікує').className).toContain('bg-primary')
    expect(screen.getByText('Очікує').className).toContain('px-2.5')
  })

  // C1: a <button> or <a> allows phrasing content only.
  it('renders the grid as a span, so it is valid inside a button', () => {
    render(<ListRow title="Оренда офісу" onPress={vi.fn()} />)

    const row = screen.getByRole('button', { name: 'Оренда офісу' })
    expect(row.querySelector('div')).toBeNull()
    expect(grid(screen.getByText('Оренда офісу')).tagName).toBe('SPAN')
  })

  // D2: the selected fill is its own surface step, not the pressed colour.
  it('defines the --raised token from foundation 7.1 and maps it to bg-raised', () => {
    const css = readFileSync(resolve(__dirname, '../../../styles/globals.css'), 'utf8')

    expect(css).toContain('--color-raised: var(--raised);')
    const dark = css.slice(css.indexOf('.dark {'))
    expect(dark).toMatch(/--raised: oklch\(0\.19 0\.012 85\);/)
  })
})

const LONG = 'Підписка на дизайн-інструмент для команди продукту на рік'

/** The row's grid, the element that carries its geometry. */
function grid(el: HTMLElement): HTMLElement {
  const found =
    el.closest<HTMLElement>('[data-slot="list-row-grid"]') ??
    el.querySelector<HTMLElement>('[data-slot="list-row-grid"]')
  if (!found) throw new Error('no list-row grid')
  return found
}

/** The grid-area names of a row's rendered slots, in DOM order. */
function areasOf(row: HTMLElement): string[] {
  return Array.from(row.children, (el) => /\[grid-area:(\w+)\]/.exec(el.className)?.[1] ?? '?')
}
