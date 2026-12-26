import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import { MarketingNav } from '@/components/marketing/nav'
import { en } from '@/i18n/dictionaries/en'

afterEach(() => cleanup())

describe('MarketingNav mobile menu', () => {
  it('closes when one vacancy page opens another (same nav, same active link)', async () => {
    const rootRoute = createRootRoute({
      component: () => <MarketingNav active="careers" dict={en} />,
      notFoundComponent: () => null,
    })
    const history = createMemoryHistory({ initialEntries: ['/careers/first/'] })
    const router = createRouter({ routeTree: rootRoute, history })
    render(<RouterProvider router={router} />)
    const burger = await screen.findByRole('button', { name: en.nav.toggleMenu })
    await userEvent.setup().click(burger)
    expect(burger).toHaveAttribute('aria-expanded', 'true')

    act(() => history.push('/careers/second/'))

    expect(await screen.findByRole('button', { name: en.nav.toggleMenu, expanded: false })).toBe(
      burger,
    )
  })
})
