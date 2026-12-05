/**
 * `/` role dispatch (manager-role plan PR 2, AC 6): ADMIN alone gets the admin dashboard; every role
 * without a dashboard here (JUNIOR, MANAGER, a stale retired role) is redirected to its role home.
 * The dashboards are stubbed; only the dispatch decision is exercised.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { SessionUser } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const mockNavigate = vi.fn()
vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<typeof import('@tanstack/react-router')>()),
  useNavigate: () => mockNavigate,
}))
const auth = vi.hoisted(() => ({ user: null as { role: string } | null }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: auth.user }) }))
const gate = vi.hoisted(() => ({ isComplete: true, isError: false }))
vi.mock('@/context/onboarding', () => ({ useOnboardingGate: () => gate }))
const adminSummary = vi.hoisted(() =>
  vi.fn(() => ({ data: undefined, isLoading: true, isError: false })),
)
vi.mock('@/hooks/use-admin-summary', () => ({
  ADMIN_SUMMARY_QUERY_KEY: ['admin-summary'],
  useAdminSummary: () => adminSummary(),
}))
vi.mock('../routing/components/HRDashboard', () => ({
  HRDashboard: () => <div data-testid="stub-hr" />,
}))
vi.mock('../routing/components/SeniorDashboard', () => ({
  SeniorDashboard: () => <div data-testid="stub-senior" />,
}))
vi.mock('../routing/components/DropDashboard', () => ({
  DropDashboard: () => <div data-testid="stub-drop" />,
}))

import { Route } from '../index'

const CrmDashboard = Route.options.component!

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>
    <I18nTestProvider>{children}</I18nTestProvider>
  </QueryClientProvider>
)

beforeEach(async () => {
  await loadCatalog('uk')
  auth.user = null
  gate.isComplete = true
  gate.isError = false
  mockNavigate.mockReset()
  adminSummary.mockClear()
})

// `Record<Role, …>`: a new role fails typecheck here until its dispatch is decided.
const EXPECTED: Record<SessionUser['role'], { testId: string; redirect: string | null }> = {
  ADMIN: { testId: 'admin-kpi-loading', redirect: null },
  SENIOR: { testId: 'stub-senior', redirect: null },
  HR: { testId: 'stub-hr', redirect: null },
  DROP: { testId: 'stub-drop', redirect: null },
  JUNIOR: { testId: 'junior-hub-pending', redirect: '/project' },
  MANAGER: { testId: 'role-home-pending', redirect: '/profile' },
}

describe('/ — role dispatch', () => {
  it.each(Object.entries(EXPECTED))('%s', async (role, { testId, redirect }) => {
    auth.user = { role }
    render(<CrmDashboard />, { wrapper })
    // The loading skeleton appears only after the 180 ms route-pending delay (useRoutePending).
    expect(await screen.findByTestId(testId)).toBeInTheDocument()
    expect(mockNavigate.mock.calls).toEqual(
      redirect === null ? [] : [[{ to: redirect, replace: true }]],
    )
    // Only the ADMIN asks for the admin summary.
    expect(adminSummary.mock.calls.length > 0).toBe(role === 'ADMIN')
  })

  it('a role the file does not know is redirected to /profile and never sees the admin view', () => {
    auth.user = { role: 'ACCOUNTANT' }
    render(<CrmDashboard />, { wrapper })
    expect(screen.getByTestId('role-home-pending')).toBeInTheDocument()
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/profile', replace: true })
    expect(adminSummary).not.toHaveBeenCalled()
  })

  it('no session yet: nothing renders and nothing navigates', () => {
    const { container } = render(<CrmDashboard />, { wrapper })
    expect(container).toBeEmptyDOMElement()
    expect(mockNavigate).not.toHaveBeenCalled()
    expect(adminSummary).not.toHaveBeenCalled()
  })

  it('a MANAGER waits for the onboarding status before leaving', () => {
    gate.isComplete = false
    auth.user = { role: 'MANAGER' }
    render(<CrmDashboard />, { wrapper })
    expect(screen.getByTestId('role-home-pending')).toBeInTheDocument()
    expect(mockNavigate).not.toHaveBeenCalled()
  })

  it('a failed onboarding status still lets a MANAGER leave', () => {
    gate.isComplete = false
    gate.isError = true
    auth.user = { role: 'MANAGER' }
    render(<CrmDashboard />, { wrapper })
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/profile', replace: true })
  })
})
