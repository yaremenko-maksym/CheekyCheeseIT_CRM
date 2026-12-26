/**
 * `/profile/$userId` — which viewer roles are bounced from a FOREIGN profile back to their own.
 * JUNIOR (existing rule) is self-only; every other role sees the shell. MANAGER was self-only in
 * manager-role plan PR 2; PR 3 opens foreign profiles to him and the API scopes them (403 state). Exhaustive over Role: a new role fails to compile until it is placed.
 */
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'

type Role = SessionUser['role']

const { navigateMock, state } = vi.hoisted(() => ({
  navigateMock: vi.fn(),
  state: { role: 'ADMIN' as string, userId: 'other-1', signedIn: true },
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: state.signedIn ? { id: 'viewer-1', role: state.role, displayName: 'Viewer' } : undefined,
  }),
}))

vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  return {
    ...real,
    createFileRoute: () => (options: unknown) => ({
      options,
      useParams: () => ({ userId: state.userId }),
      useSearch: () => ({ tab: 'overview' }),
      useNavigate: () => navigateMock,
    }),
  }
})

vi.mock('@/components/user-profile/UserProfileShell', () => ({
  UserProfileShell: ({ userId }: { userId: string }) => (
    <div data-testid="profile-shell">{userId}</div>
  ),
}))

import { Route } from '../$userId'
import { Route as OwnRoute } from '../index'

const SELF_ONLY: Record<Role, boolean> = {
  ADMIN: false,
  SENIOR: false,
  HR: false,
  DROP: false,
  JUNIOR: true,
  MANAGER: false,
}

describe('the tab in the address', () => {
  type Search = { options: { validateSearch: { parse: (search: unknown) => { tab: string } } } }

  it.each([
    ['/profile/$userId', Route],
    ['/profile', OwnRoute],
  ])('%s: an unknown or missing tab opens the overview, a known one is kept', (_path, route) => {
    // catches: the general error page for `?tab=nope`
    const { validateSearch } = (route as unknown as Search).options
    expect(validateSearch.parse({ tab: 'nope' })).toEqual({ tab: 'overview' })
    expect(validateSearch.parse({})).toEqual({ tab: 'overview' })
    expect(validateSearch.parse({ tab: 'documents' })).toEqual({ tab: 'documents' })
  })
})

function renderPage(role: Role, userId: string) {
  state.role = role
  state.userId = userId
  const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
    .component
  return render(<Page />)
}

describe('/profile/$userId — self-only viewers', () => {
  beforeEach(() => {
    navigateMock.mockClear()
    state.signedIn = true
  })

  it.each(Object.entries(SELF_ONLY) as [Role, boolean][])(
    '%s on a foreign profile: bounced = %s',
    (role, bounced) => {
      renderPage(role, 'other-1')
      expect(screen.queryByTestId('profile-shell')?.textContent ?? null).toBe(
        bounced ? null : 'other-1',
      )
      expect(navigateMock.mock.calls).toEqual(bounced ? [[{ to: '/profile', replace: true }]] : [])
    },
  )

  it.each(Object.keys(SELF_ONLY) as Role[])('%s on his own profile sees the shell', (role) => {
    renderPage(role, 'viewer-1')
    expect(screen.getByTestId('profile-shell').textContent).toBe('viewer-1')
    expect(navigateMock).not.toHaveBeenCalled()
  })

  it('no session yet: renders the shell and does not redirect', () => {
    state.signedIn = false
    renderPage('JUNIOR', 'other-1')
    expect(screen.getByTestId('profile-shell').textContent).toBe('other-1')
    expect(navigateMock).not.toHaveBeenCalled()
  })

  it('JUNIOR moved from his own profile to a foreign one is bounced on that change', () => {
    const { rerender } = renderPage('JUNIOR', 'viewer-1')
    expect(navigateMock).not.toHaveBeenCalled()
    state.userId = 'other-1'
    const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
      .component
    rerender(<Page />)
    expect(navigateMock.mock.calls).toEqual([[{ to: '/profile', replace: true }]])
  })
})
