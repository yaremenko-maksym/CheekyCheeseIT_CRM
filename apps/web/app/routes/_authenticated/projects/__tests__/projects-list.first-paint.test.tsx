/**
 * `/projects` through the REAL page (auth, router and axios mocked) while the list loads: the real
 * controls stand above a skeleton of the list, so nothing moves when the rows arrive.
 */
import { act, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { skeletonOnScreen } from '@/test/route-pending'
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
    // The router's guard is tested in `use-leave-guard.test.tsx`; here nobody leaves.
    useBlocker: () => ({ status: 'idle' }),
    useNavigate: () => vi.fn(),
    Link: ({ children }: { children?: React.ReactNode }) => <a href="#x">{children}</a>,
    createFileRoute: () => (options: unknown) => ({ options, useSearch: () => ({}) }),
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

import { Route as ProjectsRoute } from '../index'
import { project } from './project-fixture'

const APOLLO = project('Apollo')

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
  projectsReply.current = Promise.resolve({ data: [APOLLO] })
  usersReply.current = null
  await loadCatalog('uk')
})

describe('/projects: while the list loads', () => {
  const EMPTY = 'Проєктів поки немає'
  const ANNOUNCED = /Показано проєктів/
  const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('shows the real controls at once and five skeleton rows after the pending delay', async () => {
    projectsReply.current = new Promise(() => {})
    const { container } = renderPage()
    await tick(ROUTE_PENDING_DELAY - 1)
    expect(skeletonOnScreen()).toBe(false)
    expect(screen.getByTestId('projects-search-input')).toBeInTheDocument()
    expect(screen.getByTestId('projects-status-tabs')).toBeInTheDocument()
    expect(container.innerHTML).toContain('aria-busy="true"')
    expect(screen.getByText('Завантаження проєктів')).toBeInTheDocument()

    await tick(1)
    expect(
      within(screen.getByTestId('projects-skeleton')).getAllByRole('row', { hidden: true }), // the head and five rows
    ).toHaveLength(6)
    expect(screen.getByTestId('projects-search-input')).toBeInTheDocument()
    // «nothing here» and «shown: 0» are facts about a list that has answered
    expect(screen.queryByText(EMPTY)).toBeNull()
    expect(screen.queryByText(ANNOUNCED)).toBeNull()
    expect(screen.queryByTestId('projects-count')).toBeNull()
  })

  it.each([
    ['list', () => ({ data: [APOLLO] })],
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
    expect(screen.getByRole('status')).toHaveTextContent('Активні. Показано проєктів: 1.')
  })

  it('ADMIN has the owner filter in its place before the users answer', async () => {
    usersReply.current = new Promise(() => {})
    renderPage()
    await tick(0)
    expect(screen.getByTestId('projects-senior-filter')).toBeInTheDocument()
  })
})
