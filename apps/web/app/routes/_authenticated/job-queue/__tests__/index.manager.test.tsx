/**
 * manager-role plan PR 3b part 4 — /job-queue for a MANAGER.
 *
 * The API (#1579) scopes a MANAGER like an HR, to the live teams he manages (`teams.manager_id`);
 * he is not a member of them, so the page takes his scope from the team list, not by membership: the
 * API answers his `GET /teams` with exactly those. The ADMIN-only surfaces (source budgets, the source admin section) stay hidden, and the bookmarklet
 * install nudge stays an HR first-visit prompt.
 */
import { configure, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { JobQueueListResponseDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { BOOKMARKLET_USED_KEY } from '@/lib/external-prefill'

vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  return {
    ...real,
    useNavigate: () => vi.fn(),
    useRouter: () => ({ buildLocation: () => ({ href: '/job-queue' }) }),
    createFileRoute: () => (options: Record<string, unknown>) => ({
      options,
      useSearch: () => ({ tab: 'NEW' }),
    }),
  }
})

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn() } }))
vi.mock('@/context/auth', () => ({ useAuth: vi.fn() }))
vi.mock('@/context/onboarding', () => ({ useOnboardingGate: () => ({ isComplete: true }) }))
const guard = vi.hoisted(() => ({ roles: [] as string[] }))
vi.mock('@/hooks/use-role-guard', () => ({
  useRoleGuard: (roles: string[]) => {
    guard.roles = roles
    return { denied: false, isLoading: false }
  },
}))

import { api } from '@/lib/axios'
import { useAuth } from '@/context/auth'
import { Route } from '../index'

// The first render lazily loads the route and its components; under machine load that took longer
// than the default 1 000 ms `findBy` budget (1 in 3 local runs red). A wait, not an assertion.
configure({ asyncUtilTimeout: 5000 })

const MANAGER_ID = '77777777-7777-4777-8777-777777777777'
const SENIOR_ID = '55555555-5555-4555-8555-555555555555'
const ITEM_ID = '11111111-1111-4111-8111-111111111111'

function team(id: string, withSenior = true) {
  return {
    id,
    name: `Team ${id.slice(0, 4)}`,
    type: 'SENIOR',
    archivedAt: null,
    members: withSenior ? [{ userId: SENIOR_ID, role: 'SENIOR', leftAt: null }] : [],
  }
}

const QUEUE: JobQueueListResponseDto = {
  items: [
    {
      opportunityId: ITEM_ID,
      revision: 1,
      title: 'Senior Go Engineer',
      companyName: 'Acme',
      location: null,
      primarySource: null,
      applicationUrl: null,
      alsoSeenOnCount: 0,
      availability: 'OPEN',
      eligibility: 'TRIAGE',
      seniority: 'UNKNOWN',
      matchedKeywords: [],
      matchedSeniorCount: 1,
      submittedSeniorCount: 0,
      stopListedSeniorCount: 0,
      openedByTeam: false,
      hidden: false,
      publishedAt: null,
      firstSeenAt: '2026-11-01T00:00:00.000Z',
    },
  ],
  nextCursor: null,
  counts: { NEW: 1, SUBMITTED: 0, HIDDEN: 0 },
  generation: { ruleVersion: 'v1', evaluatedAt: '2026-11-01T00:00:00.000Z', capped: false },
  sourcingNotice: null,
}

const urls: string[] = []

function serve(role: string, teamsCall: () => Promise<unknown>) {
  vi.mocked(useAuth).mockReturnValue({
    user: { id: MANAGER_ID, role },
    isLoading: false,
  } as unknown as ReturnType<typeof useAuth>)
  vi.mocked(api.get).mockImplementation(((url: string) => {
    urls.push(url)
    if (url === '/teams') return teamsCall()
    if (url === '/job-queue') return Promise.resolve({ data: QUEUE })
    if (url === '/job-queue/seniors') return Promise.resolve({ data: { items: [] } })
    if (url === '/job-sourcing/sources') return Promise.resolve({ data: { items: [] } })
    return Promise.reject(new Error(`unexpected ${url}`))
  }) as unknown as typeof api.get)
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const Page = Route.options.component as React.ComponentType
  render(
    <QueryClientProvider client={qc}>
      <Page />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return qc
}

class NoObserver {
  observe() {}
  disconnect() {}
}

beforeEach(async () => {
  urls.length = 0
  vi.mocked(api.get).mockReset()
  vi.stubGlobal('IntersectionObserver', NoObserver)
  // a first visit: the HR nudge would open here, a MANAGER's must not
  localStorage.removeItem(BOOKMARKLET_USED_KEY)
  await loadCatalog('uk')
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('/job-queue — MANAGER', () => {
  it('reads the queue of the teams he manages, though he is a member of none', async () => {
    serve('MANAGER', () => Promise.resolve({ data: [team('aaaa0001')] }))
    const qc = renderPage()
    expect(guard.roles).toContain('MANAGER')
    expect(await screen.findByTestId(`job-queue-row-${ITEM_ID}`)).toHaveTextContent(
      'Senior Go Engineer',
    )
    expect(screen.queryByTestId('job-queue-no-team')).toBeNull()
    // his queue is cached under his own role, never shared with an HR session's
    expect(
      qc.getQueryCache().findAll({ queryKey: ['job-queue', MANAGER_ID, 'MANAGER'] }),
    ).not.toHaveLength(0)
  })

  it('gets the external submission for a team with a senior, but no ADMIN surface', async () => {
    serve('MANAGER', () => Promise.resolve({ data: [team('aaaa0001')] }))
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    expect(screen.getByTestId('job-queue-external-open')).toBeInTheDocument()
    expect(screen.queryByTestId('job-source-section')).toBeNull()
    expect(screen.queryByTestId('job-source-budgets')).toBeNull()
    expect(urls).not.toContain('/job-sourcing/sources')
  })

  it('is not nagged with the HR bookmarklet install dialog on a first visit', async () => {
    serve('MANAGER', () => Promise.resolve({ data: [team('aaaa0001')] }))
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('has nobody to register for when none of his teams has a senior', async () => {
    serve('MANAGER', () => Promise.resolve({ data: [team('aaaa0001', false)] }))
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    expect(screen.queryByTestId('job-queue-external-open')).toBeNull()
  })

  it('managing no team (the API answers none): the no-team block, with manager copy', async () => {
    serve('MANAGER', () => Promise.resolve({ data: [] }))
    renderPage()
    const block = await screen.findByTestId('job-queue-no-team')
    expect(block).toHaveTextContent('Ви не керуєте жодною командою')
    expect(urls).not.toContain('/job-queue')
  })

  it('an archived team is no scope', async () => {
    const archived = { ...team('aaaa0001'), archivedAt: '2026-11-01T00:00:00.000Z' }
    serve('MANAGER', () => Promise.resolve({ data: [archived] }))
    renderPage()
    expect(await screen.findByTestId('job-queue-no-team')).toBeInTheDocument()
  })

  it('a failed team list offers a retry, not an endless skeleton', async () => {
    serve('MANAGER', () => Promise.reject(new Error('boom')))
    renderPage()
    expect(await screen.findByTestId('job-queue-error')).toBeInTheDocument()
  })

  it('shows a skeleton while his team list loads', async () => {
    serve('MANAGER', () => new Promise(() => {}))
    renderPage()
    const loading = screen.getByTestId('job-queue-loading')
    // The frame of the queue stands still when the teams arrive; until then nothing in it answers.
    const frame = screen.getByTestId('job-queue-frame')
    expect(frame).toContainElement(loading)
    expect(frame).toHaveAttribute('inert')
    expect(within(frame).getAllByRole('tab', { hidden: true })).toHaveLength(3)
    expect(within(frame).getByTestId('job-queue-search')).toBeInTheDocument()
    expect(within(frame).getByTestId('job-queue-filters-button')).toBeInTheDocument()
    expect(within(frame).getByTestId('job-queue-sort')).toBeInTheDocument()
    expect(within(loading).getAllByTestId('job-queue-skeleton-row')).toHaveLength(5)
    expect(await screen.findByText('Завантажуємо чергу')).toHaveAttribute('role', 'status')
    expect(urls).not.toContain('/job-queue')
  })
})

describe('/job-queue — HR keeps the member-based scope and its copy', () => {
  it('an HR who belongs to no team gets the HR no-team copy', async () => {
    serve('HR', () => Promise.resolve({ data: [team('aaaa0001')] }))
    renderPage()
    expect(await screen.findByTestId('job-queue-no-team')).toHaveTextContent(
      'Вам не призначено жодної команди',
    )
  })
})
