/**
 * Who may open `/admin/*`. Written against the layout as it was before the redesign, so a change of
 * the navigation cannot quietly change the access.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import { roleSchema } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
const auth = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))
vi.mock('@/context/auth', () => ({ useAuth: () => auth.value }))

import { toast } from 'sonner'
import { Route } from '../route'

const SECTIONS = ['contracts', 'company', 'tos', 'login-as', 'integrations', 'sources']
const NOT_ADMIN = roleSchema.options.filter((role) => role !== 'ADMIN')

async function open(path: string, value: Record<string, unknown>) {
  auth.value = value
  const root = createRootRoute({ component: Outlet })
  const admin = createRoute({
    getParentRoute: () => root,
    path: '/admin',
    component: Route.options.component!,
  })
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: '/', component: () => 'home' }),
      createRoute({ getParentRoute: () => root, path: '/login', component: () => 'login' }),
      admin.addChildren([
        createRoute({ getParentRoute: () => admin, path: '$', component: () => 'section body' }),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  await router.load()
  render(<RouterProvider router={router as never} />, { wrapper: I18nTestProvider })
  return router
}

const as = (role: string) => ({ user: { id: `${role}-1`, role }, isLoading: false })

beforeEach(async () => {
  vi.clearAllMocks()
  await loadCatalog('uk')
})

describe('admin layout access', () => {
  it('checks every role there is, a manager among them', () => {
    expect(NOT_ADMIN).toHaveLength(roleSchema.options.length - 1)
    expect(NOT_ADMIN).toContain('MANAGER')
  })

  it.each(NOT_ADMIN)('%s is sent home with a message and sees no section', async (role) => {
    const router = await open('/admin/contracts', as(role))

    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      'Розділ доступний лише для ролі «Адміністратор»',
    )
    expect(screen.queryByText('section body')).not.toBeInTheDocument()
    expect(screen.queryByTestId('admin-tabs-nav')).not.toBeInTheDocument()
  })

  it('nobody signed in: to the login page, without the role message', async () => {
    const router = await open('/admin/contracts', { user: null, isLoading: false })

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'))
    expect(toast.error).not.toHaveBeenCalled()
  })

  it.each([null, { id: 'SENIOR-1', role: 'SENIOR' }])(
    'an unfinished session check shows no section and sends nobody away (%o)',
    async (user) => {
      const router = await open('/admin/contracts', { user, isLoading: true })

      expect(screen.queryByText('section body')).not.toBeInTheDocument()
      expect(screen.queryByTestId('admin-tabs-nav')).not.toBeInTheDocument()
      expect(router.state.location.pathname).toBe('/admin/contracts')
      expect(toast.error).not.toHaveBeenCalled()
    },
  )

  it.each(SECTIONS)('ADMIN opens /admin/%s', async (section) => {
    const router = await open(`/admin/${section}`, as('ADMIN'))

    expect(await screen.findByText('section body')).toBeInTheDocument()
    expect(screen.getByTestId('admin-tabs-nav')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe(`/admin/${section}`)
    expect(toast.error).not.toHaveBeenCalled()
  })
})
