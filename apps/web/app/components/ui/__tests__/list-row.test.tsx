import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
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
  it('ListRow min height is 44px', async () => {
    renderWithRouter(<ListRow title="Оренда офісу" href="/transactions/1" />)

    const link = await screen.findByRole('link', { name: 'Оренда офісу' })
    expect(link.className).toContain('min-h-11')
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

  it('shows the subtitle under the title and the meta as the trailing value', () => {
    render(
      <ListRow
        title="Оренда офісу"
        subtitle="Очікує · 14:20"
        meta="−1 200,00 USD"
        leading={<span>АК</span>}
      />,
    )

    expect(screen.getByText('Очікує · 14:20')).toBeTruthy()
    expect(screen.getByText('−1 200,00 USD').className).toContain('tabular-nums')
    expect(screen.getByText('АК')).toBeTruthy()
  })

  it('omits the subtitle, meta and leading slots when they are not given', () => {
    render(<ListRow title="Оренда офісу" />)

    expect(screen.queryByText('АК')).toBeNull()
    expect(screen.queryByText('Очікує · 14:20')).toBeNull()
    expect(screen.queryByText('−1 200,00 USD')).toBeNull()
  })
})
