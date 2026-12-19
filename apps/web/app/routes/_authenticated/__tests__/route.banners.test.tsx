/**
 * The banner stack CrmLayout hands to AppShell (shell-v2 §2 «Shell states»): impersonation first,
 * then the ToS-update banner, which shows only for an update that does not block (requiresTos
 * sends the user to onboarding instead).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { OnboardingStatusDto, SessionUser } from '@crm/shared'

const navigate = vi.hoisted(() => vi.fn())
const state = vi.hoisted(() => ({
  impersonating: false,
  status: { tosUpdateAvailable: false, requiresTos: false } as Record<string, unknown>,
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: {
      id: 'admin-uuid',
      email: 'admin@test.com',
      displayName: 'Admin',
      role: 'ADMIN',
      avatarUrl: null,
      seniorSharePercent: 0,
      locale: 'uk',
      impersonating: state.impersonating,
    } satisfies Partial<SessionUser>,
    isLoading: false,
  }),
  AuthProvider: ({ children }: { children: ReactNode }) => children,
  createSessionRevalidator: () => Object.assign(vi.fn(), { settled: vi.fn() }),
}))
vi.mock('@/context/notifications', () => ({
  NotificationsProvider: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('@/context/onboarding', async (importActual) => ({
  ...(await importActual<typeof import('@/context/onboarding')>()),
  useOnboardingGate: () => ({ isComplete: true }),
  fetchOnboardingStatus: async () =>
    ({
      requiresContract: false,
      contractReady: false,
      contractTemplate: null,
      tosVersion: null,
      latestTosVersion: null,
      ...state.status,
    }) as unknown as OnboardingStatusDto,
}))
vi.mock('@tanstack/react-router', async () => ({
  ...(await vi.importActual<typeof import('@tanstack/react-router')>('@tanstack/react-router')),
  useNavigate: () => navigate,
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) =>
    select({ status: 'idle', location: { pathname: '/', href: '/' }, matches: [] }),
  Outlet: () => <div data-testid="mock-outlet" />,
}))
vi.mock('@/components/shell/AppShell', () => ({
  AppShell: ({ banners, children }: { banners: ReactNode; children: ReactNode }) => (
    <div data-testid="mock-app-shell">
      <div data-testid="banners">{banners}</div>
      {children}
    </div>
  ),
}))
vi.mock('@/components/layout/ImpersonationBanner', () => ({
  ImpersonationBanner: () => <div data-testid="impersonation-banner" />,
}))
vi.mock('@/components/onboarding/TosUpdateBanner', () => ({
  TosUpdateBanner: () => <div data-testid="tos-update-banner" />,
}))

import { Route } from '../route'

const CrmRoot = Route.options.component!

function renderLayout() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <CrmRoot />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  navigate.mockClear()
  state.impersonating = false
  state.status = { tosUpdateAvailable: false, requiresTos: false }
})

describe('CrmLayout banner stack', () => {
  it('no banner in the ordinary case', async () => {
    renderLayout()
    await screen.findByTestId('mock-app-shell')
    expect(screen.getByTestId('banners')).toBeEmptyDOMElement()
  })

  it('impersonation pins its banner first, before the ToS update', async () => {
    state.impersonating = true
    state.status = { tosUpdateAvailable: true, requiresTos: false }
    renderLayout()
    await screen.findByTestId('tos-update-banner')
    const ids = within(screen.getByTestId('banners'))
      .getAllByTestId(/-banner$/)
      .map((el) => el.dataset['testid'])
    expect(ids).toEqual(['impersonation-banner', 'tos-update-banner'])
  })

  it('a non-blocking ToS update shows its banner', async () => {
    state.status = { tosUpdateAvailable: true, requiresTos: false }
    renderLayout()
    expect(await screen.findByTestId('tos-update-banner')).toBeInTheDocument()
    expect(screen.queryByTestId('impersonation-banner')).toBeNull()
  })

  it('a blocking ToS update shows no banner (onboarding takes over)', async () => {
    state.status = { tosUpdateAvailable: true, requiresTos: true }
    renderLayout()
    await screen.findByTestId('mock-app-shell')
    // The status has loaded: the blocking update sends the user to onboarding.
    await waitFor(() => expect(navigate).toHaveBeenCalled())
    expect(screen.queryByTestId('tos-update-banner')).toBeNull()
  })
})
