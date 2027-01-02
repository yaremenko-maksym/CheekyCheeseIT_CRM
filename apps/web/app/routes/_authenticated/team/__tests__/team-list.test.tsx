/**
 * /team list through the REAL page (boundaries mocked: auth, router, axios — as in
 * page-guards.rbac.test.tsx): the "nothing found" hint shows only for a loaded list that a
 * search narrowed to zero, never while the teams are still pending.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TeamDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { expectRoutePendingPhases, skeletonOnScreen } from '@/test/route-pending'
import { ROUTE_PENDING_DELAY, ROUTE_PENDING_MINIMUM } from '@/hooks/use-route-pending'

// A stateful address: `navigate` applies the search updater and the page reads it back.
const { viewer, address, navigateMock } = vi.hoisted(() => {
  type Search = Record<string, unknown>
  const listeners = new Set<() => void>()
  const address = {
    search: {} as Search,
    subscribe: (fn: () => void) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    get: () => address.search,
  }
  const navigateMock = vi.fn((to: { search?: (prev: Search) => Search; replace?: boolean }) => {
    if (to.search) address.search = to.search(address.search)
    for (const fn of listeners) fn()
  })
  return { viewer: { role: 'ADMIN' }, address, navigateMock }
})
vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: { id: 'viewer-1', role: viewer.role, displayName: 'Viewer' },
    isLoading: false,
  }),
}))

vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  const { useSyncExternalStore } = await import('react')
  return {
    ...real,
    useNavigate: () => navigateMock,
    useParams: () => ({}),
    Link: ({ to, params, children, ...rest }: Record<string, unknown>) => (
      <a
        href={String(to).replace('$teamId', (params as { teamId?: string })?.teamId ?? '')}
        {...rest}
      >
        {children as React.ReactNode}
      </a>
    ),
    createFileRoute: () => (options: unknown) => ({
      options,
      useSearch: () => useSyncExternalStore(address.subscribe, address.get),
      useParams: () => ({ teamId: TEAM_ID }),
      useNavigate: () => navigateMock,
    }),
  }
})

const TEAM_ID = '5d0c2c7e-0000-4000-8000-000000000001'

const { teamsReply } = vi.hoisted(() => ({
  teamsReply: { current: null as Promise<{ data: unknown }> | null },
}))
vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) =>
      url.startsWith('/teams') && teamsReply.current
        ? teamsReply.current
        : Promise.resolve({ data: [] }),
    ),
    post: vi.fn(() => new Promise(() => {})),
    patch: vi.fn(() => new Promise(() => {})),
    delete: vi.fn(() => new Promise(() => {})),
  },
}))

import { Route as TeamsRoute } from '../route'
import { Route as TeamDetailRoute } from '../$teamId'

const TEAM = {
  id: TEAM_ID,
  name: 'Alpha',
  type: 'SENIOR',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  archivedAt: null,
  members: [],
} as unknown as TeamDto

const tick = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

const NOTHING_FOUND = 'Нічого не знайдено'

// The page's default (active) teams query; tests wait on its status instead of sleeping.
const TEAMS_KEY = ['teams', { archived: 'active' }] as const

function renderPage(route: unknown = TeamsRoute) {
  const Page = (route as unknown as { options: { component: React.ComponentType } }).options
    .component
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const utils = render(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return { ...utils, client }
}

beforeEach(async () => {
  viewer.role = 'ADMIN'
  address.search = {}
  navigateMock.mockClear()
  teamsReply.current = Promise.resolve({ data: [TEAM] })
  await loadCatalog('uk')
})

describe('/team — nothing-found hint', () => {
  it('a mistyped address opens the plain list', async () => {
    address.search = { sort: 5, status: 'gone', q: 'x'.repeat(201) }
    renderPage()
    expect(await screen.findByText('Alpha')).toBeInTheDocument()
  })

  it('no teams at all: a search shows no hint (the list is empty, not filtered)', async () => {
    teamsReply.current = Promise.resolve({ data: [] })
    const { client } = renderPage()
    const search = await screen.findByPlaceholderText('Пошук за назвою')
    await waitFor(() => expect(client.getQueryState(TEAMS_KEY)?.status).toBe('success'))
    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(screen.queryByText(NOTHING_FOUND)).toBeNull()
  })

  it('a failed teams request shows no hint and does not break the page', async () => {
    const failed = Promise.reject(new Error('500'))
    failed.catch(() => {})
    teamsReply.current = failed
    const { client, container } = renderPage()
    const search = await screen.findByPlaceholderText('Пошук за назвою')
    await waitFor(() => expect(client.getQueryState(TEAMS_KEY)?.status).toBe('error'))
    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(screen.queryByText(NOTHING_FOUND)).toBeNull()
    // React 19 does not rethrow a render error into the test; it unmounts the tree. A non-empty
    // container is what proves the page survived `teams` being undefined after the failure.
    expect(container).not.toBeEmptyDOMElement()
  })

  it('a loaded list with matches shows no hint', async () => {
    renderPage()
    expect(await screen.findByText('Alpha')).toBeInTheDocument()
    expect(screen.queryByText(NOTHING_FOUND)).toBeNull()
  })

  it('a loaded non-empty list does not show the no-teams empty state', async () => {
    renderPage()
    await screen.findByText('Alpha')
    expect(screen.queryByText('Команд поки немає')).toBeNull()
  })

  it('a search that matches no team shows the hint', async () => {
    renderPage()
    await screen.findByText('Alpha')
    fireEvent.change(screen.getByPlaceholderText('Пошук за назвою'), {
      target: { value: 'zzz' },
    })
    expect(screen.getByText(NOTHING_FOUND)).toBeInTheDocument()
  })

  it('while the teams load, a search shows no hint', async () => {
    teamsReply.current = new Promise(() => {})
    renderPage()
    await expectRoutePendingPhases()
    fireEvent.change(screen.getByPlaceholderText('Пошук за назвою'), {
      target: { value: 'zzz' },
    })
    expect(screen.queryByText(NOTHING_FOUND)).toBeNull()
  })

  it('a slow load that lands with no match keeps the skeleton its minimum time before the hint', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
    try {
      let land = (_: { data: unknown }) => {}
      teamsReply.current = new Promise((resolve) => {
        land = resolve
      })
      renderPage()
      await tick(ROUTE_PENDING_DELAY)
      expect(skeletonOnScreen()).toBe(true)
      fireEvent.change(screen.getByPlaceholderText('Пошук за назвою'), {
        target: { value: 'zzz' },
      })
      await act(async () => land({ data: [TEAM] }))
      // One tick before the minimum-duration deadline: the skeleton holds, no hint yet.
      await tick(ROUTE_PENDING_MINIMUM - 1)
      expect(skeletonOnScreen()).toBe(true)
      expect(screen.queryByText(NOTHING_FOUND)).toBeNull()
      // At the deadline the skeleton leaves and the hint replaces it.
      await tick(1)
      expect(skeletonOnScreen()).toBe(false)
      expect(screen.getByText(NOTHING_FOUND)).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('/team — status tabs by role', () => {
  it('ADMIN gets All, Active and Archive', async () => {
    renderPage()
    const tabs = await screen.findByTestId('team-status-tabs')
    expect(tabs).toHaveTextContent('Усі')
    expect(tabs).toHaveTextContent('Активні')
    expect(screen.getByTestId('toggle-archived-teams')).toBeInTheDocument()
  })

  // #1615 g3 (owner 2026-12-10): a MANAGER opens his archived team read-only.
  it('MANAGER gets Active and Archive, without All', async () => {
    viewer.role = 'MANAGER'
    renderPage()
    const tabs = await screen.findByTestId('team-status-tabs')
    expect(tabs).toHaveTextContent('Активні')
    expect(tabs).not.toHaveTextContent('Усі')
    expect(screen.getByTestId('toggle-archived-teams')).toBeInTheDocument()
    // CR-H-1 (PR #1623): exactly the two tabs, nothing in the ADMIN-only slot
    expect(within(tabs).getAllByRole('tab')).toHaveLength(2)
  })

  it('HR gets no status tabs', async () => {
    viewer.role = 'HR'
    renderPage()
    await screen.findByPlaceholderText('Пошук за назвою')
    expect(screen.queryByTestId('team-status-tabs')).toBeNull()
  })
})

describe('/team — skeleton and rows are exclusive', () => {
  const slowLoad = async (data: TeamDto[]) => {
    let land = (_: { data: unknown }) => {}
    teamsReply.current = new Promise((resolve) => {
      land = resolve
    })
    renderPage()
    await tick(ROUTE_PENDING_DELAY)
    expect(skeletonOnScreen()).toBe(true)
    await act(async () => land({ data }))
  }

  it('data landing during the skeleton hold renders no team row until the skeleton leaves', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
    try {
      await slowLoad([TEAM])
      await tick(ROUTE_PENDING_MINIMUM - 1)
      expect(skeletonOnScreen()).toBe(true)
      expect(screen.queryByText('Alpha')).toBeNull()
      await tick(1)
      expect(skeletonOnScreen()).toBe(false)
      expect(screen.getByText('Alpha')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('an empty list shows its empty state only after the skeleton leaves', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
    try {
      await slowLoad([])
      await tick(ROUTE_PENDING_MINIMUM - 1)
      expect(skeletonOnScreen()).toBe(true)
      expect(screen.queryByText('Команд поки немає')).toBeNull()
      // The filter bar stays for the whole hold, so the layout does not shift under the skeleton.
      expect(screen.getByPlaceholderText('Пошук за назвою')).toBeInTheDocument()
      await tick(1)
      expect(skeletonOnScreen()).toBe(false)
      // And after it: nothing above the list ever moves (frame `state-list-empty`).
      expect(screen.getByPlaceholderText('Пошук за назвою')).toBeInTheDocument()
      expect(screen.getByText('Команд поки немає')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a role that has no teams', () => {
  it.each([
    ['the list', TeamsRoute],
    ['a team', TeamDetailRoute],
  ])('%s: nothing is drawn on the way out', async (_, route) => {
    viewer.role = 'ACCOUNTANT'
    const { container } = renderPage(route)
    await waitFor(() => expect(navigateMock).toHaveBeenCalled())
    expect(container).not.toHaveTextContent(/./)
    expect(screen.queryAllByRole('heading')).toEqual([])
  })
})

describe('/team/$teamId — after loading', () => {
  it('a team that is not there leaves the skeleton for the not-found state', async () => {
    const failed = Promise.reject(Object.assign(new Error('404'), { response: { status: 404 } }))
    failed.catch(() => {})
    teamsReply.current = failed
    renderPage(TeamDetailRoute)
    expect(await screen.findByTestId('team-not-found')).toBeInTheDocument()
    expect(skeletonOnScreen()).toBe(false)
  })
})
