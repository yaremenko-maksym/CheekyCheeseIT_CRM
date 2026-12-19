/**
 * routes/_authenticated/route.tsx — unit tests for `CrmLayout` (the shell mount, the
 * session-revalidation wiring). The header itself moved into `components/shell` (Task 0.9).
 *
 * task-i18n-stage3a (Task 1), fix-round 2 (MUT-1/MUT-2). This file had ZERO
 * tests before this round — flagged in "Remaining gap, itemized" (0 survived
 * / 6 no-coverage on a scoped `mutation:changed` run). Covers only what this
 * round's diff touches: the four migrated i18n strings in the header. Heavy
 * dependencies (sidebar, notifications bell, onboarding banner, avatar) are
 * stubbed so this isolates `CrmLayout`'s OWN render logic — each has its own
 * dedicated test file already.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, render as rtlRender, screen, type RenderOptions } from '@testing-library/react'
import type { ReactElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { SessionUser } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

function render(ui: ReactElement, options?: RenderOptions) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return rtlRender(ui, {
    wrapper: ({ children }) => (
      <I18nTestProvider>
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      </I18nTestProvider>
    ),
    ...options,
  })
}

beforeEach(async () => {
  await loadCatalog('uk')
})

const MOCK_USER: SessionUser = {
  id: 'admin-uuid',
  email: 'admin@test.com',
  displayName: 'Admin Testovych',
  role: 'ADMIN',
  avatarUrl: null,
  avatarDocumentId: null,
  legalFullName: null,
  seniorSharePercent: 0,
  locale: 'uk',
  impersonating: false,
}

// The real `useRouterState` is a store subscription: a state change re-renders the subscriber
// itself, whatever its parent does. Mutating a plain object and re-rendering from the top is not
// equivalent — under the React Compiler a prop-less parent returns its cached element and the
// subscriber never re-reads it. `setStatus` replaces the state and notifies, like the store.
const { revalidateSession, routerStore } = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  const store = {
    state: { status: 'idle', location: { pathname: '/', href: '/' }, matches: [] },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    setStatus(status: string) {
      store.state = { ...store.state, status }
      listeners.forEach((listener) => listener())
    },
  }
  return {
    revalidateSession: Object.assign(vi.fn(), { settled: vi.fn() }),
    routerStore: store,
  }
})
const authState = vi.hoisted(() => ({ isLoading: false }))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: MOCK_USER, isLoading: authState.isLoading }),
  AuthProvider: ({ children }: React.PropsWithChildren) => children,
  createSessionRevalidator: () => revalidateSession,
}))

vi.mock('@/context/notifications', () => ({
  NotificationsProvider: ({ children }: React.PropsWithChildren) => children,
}))

vi.mock('@tanstack/react-router', async () => {
  const actual =
    await vi.importActual<typeof import('@tanstack/react-router')>('@tanstack/react-router')
  const { useSyncExternalStore } = await import('react')
  return {
    ...actual,
    useNavigate: () => vi.fn(),
    useRouterState: ({ select }: { select: (s: typeof routerStore.state) => unknown }) =>
      useSyncExternalStore(routerStore.subscribe, () => select(routerStore.state)),
    Outlet: () => <div data-testid="mock-outlet" />,
    Link: ({
      children,
      to,
      ...props
    }: React.PropsWithChildren<{ to: string } & Record<string, unknown>>) => (
      <a href={to} {...props}>
        {children}
      </a>
    ),
  }
})

vi.mock('@/lib/use-logout', () => ({
  useLogout: () => vi.fn(),
}))

vi.mock('@/context/onboarding', async (importActual) => ({
  ...(await importActual<typeof import('@/context/onboarding')>()),
  useOnboardingGate: () => ({ isComplete: true }),
}))

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn().mockResolvedValue({
      data: {
        requiresContract: false,
        requiresTos: false,
        contractReady: false,
        contractTemplate: null,
        tosVersion: null,
        tosUpdateAvailable: false,
        latestTosVersion: null,
      },
    }),
  },
}))

// Heavy siblings — each has its own dedicated test file; stub so this file
// exercises only CrmLayout's own header markup.
vi.mock('@/components/shell/AppShell', () => ({
  AppShell: ({ children }: React.PropsWithChildren) => (
    <div data-testid="mock-app-shell">{children}</div>
  ),
}))
vi.mock('@/components/shell/ShellLoading', () => ({
  ShellLoading: () => <div data-testid="mock-shell-loading" />,
}))
vi.mock('@/components/layout/notifications-bell', () => ({
  NotificationsBell: () => <div data-testid="mock-notifications-bell" />,
}))
vi.mock('@/components/onboarding/TosUpdateBanner', () => ({
  TosUpdateBanner: () => null,
}))
vi.mock('@/components/layout/ImpersonationBanner', () => ({
  ImpersonationBanner: () => null,
}))
vi.mock('@/components/users/UserAvatar', () => ({
  UserAvatar: () => <div data-testid="mock-user-avatar" />,
}))
vi.mock('@/components/brand-mark', () => ({
  BrandMark: () => <div data-testid="mock-brand-mark" />,
}))

import { Route } from '../route'

const CrmRoot = Route.options.component!

describe('CrmLayout shell (routes/_authenticated/route.tsx)', () => {
  // Task 0.9: the chrome (tab bar, rail, sidebar, top bar, account menus) lives in AppShell and
  // is tested there; the layout hands it the route Outlet as its one content child.
  it('renders the route Outlet inside the app shell', () => {
    render(<CrmRoot />)
    const shell = screen.getByTestId('mock-app-shell')
    expect(shell).toContainElement(screen.getByTestId('mock-outlet'))
  })

  // SPEC-L-3 / OD-4: while the session loads, the v2 placeholder chrome stands in for the shell.
  it('draws the v2 loading chrome while the session loads', () => {
    authState.isLoading = true
    try {
      render(<CrmRoot />)
      expect(screen.getByTestId('mock-shell-loading')).toBeInTheDocument()
      expect(screen.queryByTestId('mock-app-shell')).toBeNull()
    } finally {
      authState.isLoading = false
    }
  })
})

describe('refetch after an account switch (backlog 433)', () => {
  it('lets the purged queries refetch only once the router is idle again', () => {
    revalidateSession.settled.mockClear()
    routerStore.setStatus('pending')
    render(<CrmRoot />)
    expect(revalidateSession.settled).not.toHaveBeenCalled()

    act(() => routerStore.setStatus('idle'))
    expect(revalidateSession.settled).toHaveBeenCalledTimes(1)
  })
})

describe('_authenticated beforeLoad (Task 7.6c)', () => {
  // The router's own preload/navigation lanes: route.preload.test.ts (CR-M-2).
  const beforeLoad = Route.options.beforeLoad as unknown as (ctx: {
    location: { pathname: string }
    context: { isNavigation: (location: unknown) => boolean }
  }) => unknown
  const loading = (isNavigation: boolean) => ({ isNavigation: () => isNavigation })

  it('awaits the session revalidation for the pathname being entered', async () => {
    const check = Promise.withResolvers<void>()
    revalidateSession.mockReturnValue(check.promise)
    const entered = vi.fn()
    const entering = Promise.resolve(
      beforeLoad({ location: { pathname: '/job-queue' }, context: loading(true) }),
    ).then(entered)
    expect(revalidateSession).toHaveBeenCalledWith('/job-queue')
    await new Promise((tick) => setTimeout(tick))
    expect(entered).not.toHaveBeenCalled()

    check.resolve()
    await entering
    expect(entered).toHaveBeenCalled()
  })

  it('skips the revalidation for a hover preload (not a navigation)', () => {
    revalidateSession.mockClear()

    expect(
      beforeLoad({ location: { pathname: '/projects' }, context: loading(false) }),
    ).toBeUndefined()
    expect(revalidateSession).not.toHaveBeenCalled()
  })
})
