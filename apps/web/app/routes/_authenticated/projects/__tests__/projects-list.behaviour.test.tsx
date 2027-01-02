/**
 * What `/projects` does for each role, through the REAL page: which controls a role has, which
 * requests leave, what each status view holds, and what the search finds.
 * Written against the screen before the v2 redesign; the redesign may change how it looks, not this.
 *
 * Mocked at the boundaries only (auth, router, axios); react-query is real.
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { SessionUser } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const { viewer, route, replies, get } = vi.hoisted(() => ({
  viewer: { role: 'ADMIN' as string, id: 'viewer-1' },
  route: { search: {} as Record<string, unknown>, navigate: vi.fn() },
  replies: { active: [] as unknown[], archived: [] as unknown[], users: [] as unknown[] },
  get: vi.fn(),
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: { id: viewer.id, role: viewer.role, displayName: 'Viewer' },
    isLoading: false,
  }),
}))
vi.mock('@/hooks/use-active-team', () => ({
  useActiveTeam: () => ({ isTeamless: false, isLoading: false }),
}))
vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  return {
    ...real,
    // The router's guard is tested in `use-leave-guard.test.tsx`; here nobody leaves.
    useBlocker: () => ({ status: 'idle' }),
    useNavigate: () => route.navigate,
    Link: ({ children }: { children?: React.ReactNode }) => <a href="#x">{children}</a>,
    createFileRoute: () => (options: unknown) => ({ options, useSearch: () => route.search }),
  }
})
vi.mock('@/lib/axios', () => ({
  api: { get, post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

import { Route } from '../index'
import { project } from './project-fixture'

const ANNA = 'senior-anna'
const BOHDAN = 'senior-bohdan'

const ALPHA = project('Alpha', { rate: 3000, startDate: '2026-03-01T00:00:00.000Z' })
const BETA = project('Beta', {
  name: 'Storefront',
  rate: 1000,
  startDate: '2026-02-01T00:00:00.000Z',
  seniorId: BOHDAN,
  seniorName: 'Bohdan Lis',
})
const GAMMA = project('Gamma', {
  rate: 2000,
  startDate: '2026-01-01T00:00:00.000Z',
  techStack: 'React, Rust',
})
const DRAFT = project('Draft', { status: 'DRAFT' })
const REJECTED = project('Rejected', { status: 'REJECTED', rejectionReason: 'no budget' })
const OLD = project('Old', { archivedAt: '2026-04-01T00:00:00.000Z' })
const PEOPLE = [
  { id: ANNA, role: 'SENIOR', displayName: 'Anna Kit', email: 'a@x.io' },
  { id: BOHDAN, role: 'SENIOR', displayName: 'Bohdan Lis', email: 'b@x.io' },
]

function renderPage(role: SessionUser['role']) {
  viewer.role = role
  const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
    .component
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Page />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

/** The rows on the screen, top to bottom. */
const shownRows = () =>
  screen.queryAllByTestId(/^project-row-[A-Za-z]+$/).map((r) => r.dataset.projectId)
const requests = () => get.mock.calls.map(([url]) => url as string).sort()

beforeEach(async () => {
  await loadCatalog('uk')
  route.search = {}
  route.navigate.mockClear()
  replies.active = [GAMMA, DRAFT, ALPHA, REJECTED, BETA]
  replies.archived = [OLD]
  replies.users = PEOPLE
  get.mockReset()
  get.mockImplementation((url: string) =>
    Promise.resolve({
      data:
        url === '/projects'
          ? replies.active
          : url === '/projects?archived=true'
            ? replies.archived
            : url === '/users'
              ? replies.users
              : [],
    }),
  )
})

describe('/projects: controls and requests per role', () => {
  it.each([
    ['ADMIN', ['Активні', 'Очікують рішення', 'Відхилені', 'Архів'], true, true],
    ['MANAGER', ['Активні', 'Архів'], false, true],
    ['SENIOR', ['Активні', 'Очікують рішення'], false, false],
    ['HR', [], false, true],
  ] as const)('%s', async (role, tabs, ownerFilter, create) => {
    renderPage(role)
    await waitFor(() => expect(shownRows()).toEqual(['Alpha', 'Beta', 'Gamma']))
    const bar = screen.queryByTestId('projects-status-tabs')
    // Tabs before the redesign, buttons since.
    const views = bar
      ? [...within(bar).queryAllByRole('tab'), ...within(bar).queryAllByRole('button')]
      : []
    const names = views.map((b) => b.textContent)
    expect(names).toEqual(tabs)
    expect(screen.queryByTestId('projects-senior-filter') !== null).toBe(ownerFilter)
    expect(screen.queryAllByRole('button', { name: /Новий проєкт/ })).toHaveLength(create ? 1 : 0)
    // One read of the list; people are read only by a role that may create a project.
    expect(requests()).toEqual(create ? ['/projects', '/users'] : ['/projects'])
  })

  it('JUNIOR: a plain list of what the API sends, with nothing masked filled in', async () => {
    replies.active = [
      project('Alpha', { seniorId: null, seniorName: null, rate: null, currency: null }),
    ]
    renderPage('JUNIOR')
    await waitFor(() => expect(shownRows()).toEqual(['Alpha']))
    const row = screen.getByTestId('project-row-Alpha')
    expect(row).not.toHaveTextContent(/null|undefined|NaN|USD/)
    expect(screen.queryByTestId('projects-status-tabs')).not.toBeInTheDocument()
    expect(screen.queryByTestId('projects-senior-filter')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Новий проєкт/ })).not.toBeInTheDocument()
    expect(requests()).toEqual(['/projects'])
  })
})

describe('/projects: status views', () => {
  it.each([
    ['PENDING', ['Draft'], '/projects'],
    ['REJECTED', ['Rejected'], '/projects'],
    ['ARCHIVED', ['Old'], '/projects?archived=true'],
  ])('%s', async (status, shown, url) => {
    route.search = { status }
    renderPage('ADMIN')
    await waitFor(() => expect(shownRows()).toEqual(shown))
    expect(requests()).toEqual([url, '/users'])
  })

  it('the old `?archived=true` link opens the archive', async () => {
    route.search = { archived: true }
    renderPage('ADMIN')
    await waitFor(() => expect(shownRows()).toEqual(['Old']))
  })

  it('a view the role does not have falls back to the active one, in the address too', async () => {
    route.search = { status: 'REJECTED' }
    renderPage('SENIOR')
    await waitFor(() => expect(shownRows()).toEqual(['Alpha', 'Beta', 'Gamma']))
    expect(route.navigate).toHaveBeenCalledWith({ to: '/projects', search: {}, replace: true })
  })

  it.each([
    ['Архів', {}, { status: 'ARCHIVED' }],
    ['Активні', { status: 'PENDING' }, {}],
  ])('choosing «%s» changes only the address', async (name, from, to) => {
    route.search = from
    renderPage('ADMIN')
    await userEvent.click(within(screen.getByTestId('projects-status-tabs')).getByText(name))
    await waitFor(() =>
      expect(route.navigate).toHaveBeenCalledWith({ to: '/projects', search: to }),
    )
  })
})

describe('/projects: search', () => {
  it.each([
    ['company', 'alph', ['Alpha']],
    ['project', 'STOREF', ['Beta']],
    ['senior', 'bohdan', ['Beta']],
    ['technology', 'rust', ['Gamma']],
    ['blank text', '  ', ['Alpha', 'Beta', 'Gamma']],
  ])('by %s', async (_by, text, shown) => {
    renderPage('ADMIN')
    await waitFor(() => expect(shownRows()).toHaveLength(3))
    await userEvent.type(screen.getByTestId('projects-search-input'), text)
    await waitFor(() => expect(shownRows()).toEqual(shown))
    expect(requests()).toEqual(['/projects', '/users'])
  })
})
