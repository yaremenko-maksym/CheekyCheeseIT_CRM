import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

/**
 * task-drop-profile-rbac-r2 (Finding B2) + task-drop-profile-lockdown: a DROP
 * viewer hitting a 403 must be redirected to / (consolidated dashboard root)
 * instead of seeing the "Нет доступа" screen. Other roles keep the access-denied
 * message.
 *
 * Scope note (lockdown): the backend now returns 403 for DROP→ANY other profile
 * (the #202 own-team open card was removed), so this redirect is the safety-net
 * for every foreign-profile URL a DROP might reach directly. Behaviour of this
 * shell is unchanged — only the set of profiles that yield 403 grew to "all".
 *
 * Strategy: mock the data hooks + useAuth + useActiveTeam + react-router's
 * useNavigate so the UserProfileShell renders its error branch deterministically.
 */

const navigateMock = vi.fn()

// ── Mutable mock state, set per-test ─────────────────────────────────────────
let viewerRole: string | null = 'DROP'
let queryError: unknown = null
let isErrorFlag = false

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
  useNavigate: () => navigateMock,
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: viewerRole ? { id: 'viewer-1', role: viewerRole } : null }),
}))

// QA-1343-A: the shell reads the onboarding gate (it only gates the self profile); no QueryClient here
vi.mock('@/context/onboarding', () => ({
  useOnboardingGate: () => ({
    isComplete: true,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
}))

vi.mock('@/hooks/use-active-team', () => ({
  useActiveTeam: () => ({ isTeamless: false }),
}))

vi.mock('@/hooks/use-user-profile', () => ({
  useMe: () => ({ data: undefined, isLoading: false, isError: isErrorFlag, error: queryError }),
  useUser: () => ({ data: undefined, isLoading: false, isError: isErrorFlag, error: queryError }),
}))

// Import AFTER mocks are registered.
import { UserProfileShell } from '../UserProfileShell'

function make403(): unknown {
  return { response: { status: 403 } }
}
function make404(): unknown {
  return { response: { status: 404 } }
}

function renderShell() {
  return render(
    <UserProfileShell mode="view" userId="target-1" tab="overview" onTabChange={() => {}} />,
    { wrapper: I18nTestProvider },
  )
}

describe('UserProfileShell — DROP 403 redirect (Finding B2)', () => {
  beforeEach(async () => {
    navigateMock.mockReset()
    viewerRole = 'DROP'
    queryError = null
    isErrorFlag = false
    await loadCatalog('uk')
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('DROP + 403 → navigates to / and does NOT render "Нет доступа"', () => {
    viewerRole = 'DROP'
    isErrorFlag = true
    queryError = make403()

    renderShell()

    expect(navigateMock).toHaveBeenCalledWith({ to: '/', replace: true })
    expect(screen.queryByText('Немає доступу до профілю')).toBeNull()
  })

  it('SENIOR + 403 → shows "Нет доступа", does NOT redirect', () => {
    viewerRole = 'SENIOR'
    isErrorFlag = true
    queryError = make403()

    renderShell()

    expect(navigateMock).not.toHaveBeenCalled()
    expect(screen.getByText('Немає доступу до профілю')).toBeInTheDocument()
  })

  it('HR + 403 → shows "Нет доступа", does NOT redirect', () => {
    viewerRole = 'HR'
    isErrorFlag = true
    queryError = make403()

    renderShell()

    expect(navigateMock).not.toHaveBeenCalled()
    expect(screen.getByText('Немає доступу до профілю')).toBeInTheDocument()
  })

  it('DROP + 404 (not 403) → does NOT redirect, shows "Профиль не найден"', () => {
    viewerRole = 'DROP'
    isErrorFlag = true
    queryError = make404()

    renderShell()

    expect(navigateMock).not.toHaveBeenCalled()
    expect(screen.getByText('Профіль не знайдено')).toBeInTheDocument()
  })

  it('HR + 403 → shows "Нет доступа", does NOT redirect', () => {
    viewerRole = 'HR'
    isErrorFlag = true
    queryError = make403()

    renderShell()

    expect(navigateMock).not.toHaveBeenCalled()
    expect(screen.getByText('Немає доступу до профілю')).toBeInTheDocument()
  })
})
