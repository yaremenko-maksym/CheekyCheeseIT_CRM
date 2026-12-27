/** The Users screen on a real router: what is in the address bar after an old link. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import { render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { Route as UsersRoute } from '../index'

vi.mock('@/lib/axios', () => ({ api: { get: () => Promise.resolve({ data: [] }) } }))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'viewer-1', role: 'ADMIN' }, isLoading: false }),
}))

const OLD = '/users?archived=true&role=HR'
afterEach(() => window.history.replaceState(null, '', '/'))

it('an old address of the archive follows, and Back does not come to it', async () => {
  await loadCatalog('uk')
  window.history.replaceState(null, '', OLD)
  const root = createRootRoute({ component: Outlet })
  const shell = createRoute({ getParentRoute: () => root, id: '_authenticated', component: Outlet })
  const users = (UsersRoute as never as { update: (o: unknown) => typeof shell }).update({
    id: '/users/',
    path: '/users/',
    getParentRoute: () => shell,
  })
  const router = createRouter({
    routeTree: root.addChildren([shell.addChildren([users])]),
    history: createMemoryHistory({ initialEntries: [OLD] }),
  })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  const search = () => Object.fromEntries(new URLSearchParams(router.state.location.searchStr))
  await waitFor(() => expect(search()).toEqual({ status: 'archived', role: 'HR' }))
  expect(router.history.length).toBe(1)
})
