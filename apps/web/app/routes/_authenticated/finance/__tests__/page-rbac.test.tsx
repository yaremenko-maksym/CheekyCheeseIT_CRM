/**
 * PR #1526 (ACCOUNTANT removal) — /finance page RBAC through the REAL page:
 *   - the route guard admits ADMIN, SENIOR, HR, DROP and JUNIOR, and bounces the
 *     retired ACCOUNTANT role;
 *   - «Нова транзакція» is offered to ADMIN and SENIOR only on the shared table
 *     (HR and DROP get their own views, JUNIOR has no create action).
 *
 * Mocked at the boundaries only (auth, router, axios), same as
 * `salary-part-prefill.test.tsx`; `useRoleGuard` is the real hook.
 */
import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { SessionUser } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const { navigateMock, viewer } = vi.hoisted(() => ({
  navigateMock: vi.fn(),
  viewer: { role: 'ADMIN' as string | null },
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: viewer.role ? { id: 'viewer-1', role: viewer.role, displayName: 'Viewer' } : null,
    isLoading: false,
  }),
}))

vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  return {
    ...real,
    useNavigate: () => navigateMock,
    Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
    createFileRoute: () => (options: unknown) => ({
      options,
      useSearch: () => ({}),
    }),
  }
})

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn().mockResolvedValue({ data: [] }),
    post: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

import { Route } from '../index'

function renderPage(role: SessionUser['role'] | null) {
  viewer.role = role
  const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
    .component
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <Page />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

const CREATE = 'finance-create-transaction-button'

describe('/finance — route guard', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    navigateMock.mockReset()
  })

  it.each<SessionUser['role']>(['ADMIN', 'SENIOR', 'HR', 'DROP', 'JUNIOR'])(
    '%s is admitted (no redirect)',
    (role) => {
      renderPage(role)
      expect(navigateMock).not.toHaveBeenCalled()
    },
  )

  it('the retired ACCOUNTANT role is redirected away', () => {
    renderPage('ACCOUNTANT')
    expect(navigateMock).toHaveBeenCalledWith(expect.objectContaining({ replace: true }))
  })
})

describe('/finance — «Нова транзакція» visibility', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    navigateMock.mockReset()
  })

  it.each<SessionUser['role']>(['ADMIN', 'SENIOR'])('%s sees the create button', async (role) => {
    renderPage(role)
    expect(await screen.findByTestId(CREATE)).toBeInTheDocument()
  })

  it('JUNIOR does not see the create button', async () => {
    renderPage('JUNIOR')
    await waitFor(() => expect(screen.getByTestId('finance-page')).toBeInTheDocument())
    expect(screen.queryByTestId(CREATE)).not.toBeInTheDocument()
  })

  // No user yet: the guard does not deny (nothing to check), so the shared
  // table renders, and it must not offer a create action to nobody.
  it('a viewer with no session does not see the create button', async () => {
    renderPage(null)
    await waitFor(() => expect(screen.getByTestId('finance-page')).toBeInTheDocument())
    expect(screen.queryByTestId(CREATE)).not.toBeInTheDocument()
  })
})
