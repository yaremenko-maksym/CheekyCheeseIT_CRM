/**
 * /projects list through the REAL page (boundaries mocked as in page-guards.rbac.test.tsx;
 * ProjectRow stubbed, it has its own tests): a legacy row in the v2 shell paints its final
 * opacity on the first frame, with no entrance fade. While the list loads, the real header stands
 * above a skeleton of the list, so nothing moves when the rows arrive.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { skeletonBlockClasses, skeletonOnScreen } from '@/test/route-pending'
import { ROUTE_PENDING_DELAY, ROUTE_PENDING_MINIMUM } from '@/hooks/use-route-pending'

vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: { id: 'viewer-1', role: 'ADMIN', displayName: 'Viewer' },
    isLoading: false,
  }),
}))

vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  return {
    ...real,
    useNavigate: () => vi.fn(),
    Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
    createFileRoute: () => (options: unknown) => ({
      options,
      useSearch: () => ({}),
      useNavigate: () => vi.fn(),
    }),
  }
})

const { projectsReply, usersReply } = vi.hoisted(() => ({
  projectsReply: { current: null as Promise<{ data: unknown }> | null },
  usersReply: { current: null as Promise<{ data: unknown }> | null },
}))
vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn(
      (url: string) =>
        (url.startsWith('/projects') && projectsReply.current) ||
        (url === '/users' && usersReply.current) ||
        Promise.resolve({ data: [] }),
    ),
    post: vi.fn(() => new Promise(() => {})),
    patch: vi.fn(() => new Promise(() => {})),
    delete: vi.fn(() => new Promise(() => {})),
  },
}))

vi.mock('@/components/projects/ProjectRow', () => ({
  ProjectRow: ({ project }: { project: { companyName: string } }) => (
    <div>{project.companyName}</div>
  ),
}))

import { Route as ProjectsRoute } from '../index'

const PROJECT = {
  id: '6e0c2c7e-0000-4000-8000-000000000001',
  name: 'Apollo',
  companyName: 'Apollo',
  startDate: '2026-01-01',
  rate: '50',
  status: 'ACTIVE',
  archivedAt: null,
  members: [],
}

const BOREALIS = {
  ...PROJECT,
  id: '6e0c2c7e-0000-4000-8000-000000000002',
  name: 'Borealis',
  companyName: 'Borealis',
}

function renderPage() {
  const Page = (ProjectsRoute as unknown as { options: { component: React.ComponentType } }).options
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

beforeEach(async () => {
  projectsReply.current = Promise.resolve({ data: [PROJECT] })
  usersReply.current = null
  await loadCatalog('uk')
})

describe('/projects — first paint', () => {
  it('a row that joins the list later paints at full opacity, with no entrance fade', async () => {
    projectsReply.current = Promise.resolve({ data: [PROJECT, BOREALIS] })
    renderPage()
    await screen.findByText('Borealis')
    const search = screen.getByPlaceholderText('Пошук за компанією, проєктом, сеньйором…')
    fireEvent.change(search, { target: { value: 'Apo' } })
    await waitFor(() => expect(screen.queryByText('Borealis')).toBeNull())
    // Clearing the search brings Borealis back into the already-mounted list.
    fireEvent.change(search, { target: { value: '' } })
    expect(screen.getByTestId(`project-card-${BOREALIS.id}`).style.opacity).toBe('1')
  })
})

describe('/projects — while the list loads', () => {
  const EMPTY = 'Проєктів поки немає'
  const ANNOUNCED = /Показано проєктів/
  const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('shows the real header at once and five skeleton rows after the pending delay', async () => {
    projectsReply.current = new Promise(() => {})
    const { container } = renderPage()
    await tick(ROUTE_PENDING_DELAY - 1)
    expect(skeletonOnScreen()).toBe(false)
    expect(screen.getByTestId('projects-search-input')).toBeInTheDocument()
    expect(screen.getByTestId('projects-status-tabs')).toBeInTheDocument()
    expect(container.innerHTML).toContain('aria-busy="true"')

    await tick(1)
    expect(skeletonBlockClasses(container)).toHaveLength(5)
    expect(screen.getByTestId('projects-search-input')).toBeInTheDocument()
    // «nothing here» and «shown: 0» are facts about a list that has answered
    expect(screen.queryByText(EMPTY)).toBeNull()
    expect(screen.queryByText(ANNOUNCED)).toBeNull()
  })

  it.each([
    ['list', () => ({ data: [PROJECT] })],
    ['empty', () => ({ data: [] })],
    ['error', () => Promise.reject(new Error('down'))],
  ])(
    'a skeleton just shown keeps its minimum time, then only the %s shows',
    async (name, reply) => {
      const shown = () =>
        Object.entries({
          list: screen.queryByTestId('projects-list'),
          empty: screen.queryByText(EMPTY),
          error: screen.queryByTestId('projects-fetch-error'),
        }).flatMap(([part, element]) => (element ? [part] : []))
      projectsReply.current = new Promise((resolve) => {
        setTimeout(() => resolve(reply()), ROUTE_PENDING_DELAY + 10)
      })
      const { container } = renderPage()
      await tick(ROUTE_PENDING_DELAY + 50)
      expect(skeletonOnScreen()).toBe(true)
      expect(shown()).toEqual([])

      await tick(ROUTE_PENDING_MINIMUM)
      expect(skeletonOnScreen()).toBe(false)
      expect(shown()).toEqual([name])
      expect(container.innerHTML).toContain('aria-busy="false"')
    },
  )

  it('announces the number of projects once the list has answered', async () => {
    renderPage()
    await tick(0)
    expect(screen.getByText(/Показано проєктів: 1/)).toBeInTheDocument()
  })

  it('ADMIN has the owner filter in its place before the users answer', async () => {
    usersReply.current = new Promise(() => {})
    renderPage()
    await tick(0)
    expect(screen.getByTestId('projects-senior-filter')).toBeInTheDocument()
  })
})
