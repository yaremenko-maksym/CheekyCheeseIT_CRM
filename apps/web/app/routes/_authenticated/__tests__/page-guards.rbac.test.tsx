/**
 * PR #1526 (ACCOUNTANT removal) — per-page role guards through the REAL pages
 * and the REAL `useRoleGuard`. Each page admits exactly its role list and
 * bounces any other role (the retired ACCOUNTANT is the denied case until the
 * role type itself loses it in PR 1d).
 *
 * Data never arrives (`api.get` stays pending), so each page renders its
 * loading state; only the guard decision is under test here.
 */
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { SessionUser } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { expectRoutePendingPhases, firstSkeletonBlock } from '@/test/route-pending'
import { fadingOpacities, firstPaintOpacity } from '@/test/motion'

const { navigateMock, viewer } = vi.hoisted(() => ({
  navigateMock: vi.fn(),
  viewer: { role: 'ADMIN' as string },
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: { id: 'viewer-1', role: viewer.role, displayName: 'Viewer' },
    isLoading: false,
  }),
}))

vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  return {
    ...real,
    useNavigate: () => navigateMock,
    useParams: () => ({}),
    Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
    createFileRoute: () => (options: unknown) => ({
      options,
      useSearch: () => ({}),
      useParams: () => ({ projectId: 'project-1', teamId: 'team-1' }),
      useNavigate: () => navigateMock,
    }),
  }
})

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn(() => new Promise(() => {})),
    post: vi.fn(() => new Promise(() => {})),
    patch: vi.fn(() => new Promise(() => {})),
    delete: vi.fn(() => new Promise(() => {})),
  },
}))

import { Route as DocumentsRoute } from '../documents'
import { Route as ProjectDetailRoute } from '../projects/$projectId'
import { Route as ProjectsRoute } from '../projects/index'
import { Route as TeamDetailRoute } from '../team/$teamId'
import { Route as TeamsRoute } from '../team/route'
import { Route as UsersRoute } from '../users/index'

type Role = SessionUser['role']

function renderPage(route: unknown, role: Role) {
  viewer.role = role
  const Page = (route as { options: { component: React.ComponentType } }).options.component
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <Page />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

const PAGES: { name: string; route: unknown; allowed: Role[] }[] = [
  {
    name: '/documents',
    route: DocumentsRoute,
    // MANAGER: manager-role plan PR 3b part 4 (the documents API grant is #1581)
    allowed: ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER'],
  },
  {
    name: '/projects/$projectId',
    route: ProjectDetailRoute,
    allowed: ['ADMIN', 'SENIOR', 'HR', 'JUNIOR'],
  },
  { name: '/projects', route: ProjectsRoute, allowed: ['ADMIN', 'SENIOR', 'HR', 'JUNIOR'] },
  {
    name: '/team/$teamId',
    route: TeamDetailRoute,
    allowed: ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP'],
  },
  { name: '/team', route: TeamsRoute, allowed: ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP'] },
  { name: '/users', route: UsersRoute, allowed: ['ADMIN', 'SENIOR', 'JUNIOR', 'HR'] },
]

const ALL_ROLES: Role[] = ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP']

beforeEach(async () => {
  await loadCatalog('uk')
  navigateMock.mockClear()
})

describe.each(PAGES)('$name — route guard', ({ route, allowed }) => {
  it.each(allowed)('admits %s', (role) => {
    renderPage(route, role)
    expect(navigateMock).not.toHaveBeenCalled()
  })

  it.each(ALL_ROLES.filter((r) => !allowed.includes(r)))('redirects %s away', (role) => {
    renderPage(route, role)
    expect(navigateMock).toHaveBeenCalledWith(expect.objectContaining({ replace: true }))
  })
})

describe.each(PAGES)('$name — loading', ({ route }) => {
  it('shows no skeleton before the pending delay, then the skeleton while data loads', async () => {
    renderPage(route, 'ADMIN')
    await expectRoutePendingPhases()
  })
})

// Legacy pages in the v2 shell drop their entrance fades: each motion wrapper paints its final
// opacity on the first frame. Ancestor depths are each page's own markup.
describe('legacy pages paint without an entrance fade', () => {
  it('/users: the toolbar and the table', async () => {
    renderPage(UsersRoute, 'ADMIN')
    await expectRoutePendingPhases()
    // The v2 desktop table has no motion wrapper: nothing above the toolbar or the skeleton may
    // paint a first-frame opacity other than the final one.
    expect(fadingOpacities(screen.getByTestId('users-desk-search'))).toEqual([])
    expect(fadingOpacities(firstSkeletonBlock())).toEqual([])
  })

  it('/team: the list', async () => {
    renderPage(TeamsRoute, 'ADMIN')
    await expectRoutePendingPhases()
    // No motion wrapper above the skeleton either.
    expect(fadingOpacities(firstSkeletonBlock())).toEqual([])
  })

  it('/documents: the ADMIN status filter', () => {
    renderPage(DocumentsRoute, 'ADMIN')
    expect(firstPaintOpacity(screen.getByTestId('documents-status-tabs'), 1)).toBe('1')
  })
})
