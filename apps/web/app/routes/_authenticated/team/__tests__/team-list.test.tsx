/**
 * /team list through the REAL page (boundaries mocked: auth, router, axios — as in
 * page-guards.rbac.test.tsx): the "nothing found" hint shows only for a loaded list that a
 * search narrowed to zero, never while the teams are still pending.
 */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TeamDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { expectRoutePendingPhases, skeletonOnScreen } from '@/test/route-pending'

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

import { Route as TeamsRoute } from '../index'

const TEAM = {
  id: '5d0c2c7e-0000-4000-8000-000000000001',
  name: 'Alpha',
  type: 'SENIOR',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  archivedAt: null,
  members: [],
} as unknown as TeamDto

const NOTHING_FOUND = 'Нічого не знайдено — скиньте фільтри'

function renderPage() {
  const Page = (TeamsRoute as unknown as { options: { component: React.ComponentType } }).options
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
  teamsReply.current = Promise.resolve({ data: [TEAM] })
  await loadCatalog('uk')
})

describe('/team — nothing-found hint', () => {
  it('a loaded list with matches shows no hint', async () => {
    renderPage()
    expect(await screen.findByText('Alpha')).toBeInTheDocument()
    expect(screen.queryByText(NOTHING_FOUND)).toBeNull()
  })

  it('a search that matches no team shows the hint', async () => {
    renderPage()
    await screen.findByText('Alpha')
    fireEvent.change(screen.getByPlaceholderText('Пошук за назвою…'), {
      target: { value: 'zzz' },
    })
    expect(screen.getByText(NOTHING_FOUND)).toBeInTheDocument()
  })

  it('while the teams load, a search shows no hint', async () => {
    teamsReply.current = new Promise(() => {})
    renderPage()
    await expectRoutePendingPhases()
    fireEvent.change(screen.getByPlaceholderText('Пошук за назвою…'), {
      target: { value: 'zzz' },
    })
    expect(screen.queryByText(NOTHING_FOUND)).toBeNull()
  })

  it('a slow load that lands with no match keeps the skeleton its minimum time before the hint', async () => {
    let land = (_: { data: unknown }) => {}
    teamsReply.current = new Promise((resolve) => {
      land = resolve
    })
    renderPage()
    await expectRoutePendingPhases()
    fireEvent.change(screen.getByPlaceholderText('Пошук за назвою…'), {
      target: { value: 'zzz' },
    })
    await act(async () => land({ data: [TEAM] }))
    // The hint never shares the screen with the skeleton: it appears as the skeleton leaves.
    expect(await screen.findByText(NOTHING_FOUND)).toBeInTheDocument()
    expect(skeletonOnScreen()).toBe(false)
  })
})
