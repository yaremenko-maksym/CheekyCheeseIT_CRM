/** A step that breaks and an unknown address below the wizard: the message stands in its card. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter as createTanStackRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/use-logout', () => ({ useLogout: () => vi.fn() }))
vi.mock('@/lib/telemetry/errors', () => ({
  reportCaughtError: vi.fn(),
  reportClientError: vi.fn(),
}))
vi.mock('@/context/auth', async (original) => ({
  ...(await original<object>()),
  useAuth: () => ({ user: { id: 'anna', email: 'anna@test.com' }, isLoading: false }),
}))
vi.mock('@/context/onboarding', async (original) => ({
  ...(await original<object>()),
  fetchOnboardingStatus: () => Promise.resolve({ requiresContract: true, requiresTos: true }),
}))

import { createRouter } from '@/router'
import { Route as LayoutRoute } from '../route'

function open(path: string) {
  const { defaultErrorComponent, defaultOnCatch, defaultNotFoundComponent } = createRouter().options
  const root = createRootRoute({ component: Outlet })
  const Layout = LayoutRoute.options.component!
  const layout = createRoute({
    getParentRoute: () => root,
    path: '/onboarding',
    component: () => <Layout />,
  })
  const step = createRoute({
    getParentRoute: () => layout,
    path: '/',
    component: () => {
      throw new Error('a broken step')
    },
  })
  const router = createTanStackRouter({
    routeTree: root.addChildren([layout.addChildren([step])]),
    history: createMemoryHistory({ initialEntries: [path] }),
    ...({ defaultErrorComponent, defaultOnCatch, defaultNotFoundComponent } as object),
  })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nTestProvider>
        <RouterProvider router={router as never} />
      </I18nTestProvider>
    </QueryClientProvider>,
  )
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

describe('a system state inside the onboarding wizard', () => {
  it.each([
    ['a broken step', '/onboarding', 'Не вдалося відкрити сторінку'],
    ['an unknown address', '/onboarding/nope', 'Сторінку не знайдено'],
  ])('%s: one main landmark, the brand once', async (_, path, title) => {
    open(path)
    expect(await screen.findByRole('heading', { level: 1, name: title })).toHaveFocus()
    expect(screen.getAllByRole('main')).toHaveLength(1)
    expect(screen.getAllByText('CheekyCheeseIT CRM')).toHaveLength(1)
    // The card has its own padding: the shell's inset is not added to it.
    expect(screen.getByRole('main').innerHTML).not.toContain('lg:pt-16')
  })

  it('a broken step offers a repeat, not a way home that leads back to it', async () => {
    open('/onboarding')
    expect(await screen.findByRole('button', { name: 'Повторити' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'На головну' })).not.toBeInTheDocument()
  })
})
