/**
 * `/vacancies/$vacancyId` first paint while the vacancy loads: an empty `aria-busy` placeholder
 * before the pending delay, the skeleton after it (held for its minimum time once data lands),
 * then the detail. Never the detail or the not-found state in between.
 */
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Vacancy, VacancyApplication } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { skeletonOnScreen } from '@/test/route-pending'
import { ROUTE_PENDING_DELAY, ROUTE_PENDING_MINIMUM } from '@/hooks/use-route-pending'

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'viewer-1', role: 'ADMIN' }, isLoading: false }),
}))

vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  return {
    ...real,
    useNavigate: () => vi.fn(),
    Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
    createFileRoute: () => (options: unknown) => ({
      options,
      useParams: () => ({ vacancyId: 'vac-1' }),
      useSearch: () => ({ tab: 'applications' }),
    }),
  }
})

const { vacancyQuery } = vi.hoisted(() => ({
  vacancyQuery: { data: undefined as unknown, isLoading: true },
}))

const idle = { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }
vi.mock('@/hooks/use-vacancies', () => ({
  useVacancy: () => vacancyQuery,
  useVacancyApplications: () => ({
    data: [{ id: 'app-1', status: 'NEW' } as unknown as VacancyApplication],
    isLoading: false,
  }),
  useUpdateVacancy: () => idle,
  useDeleteVacancy: () => idle,
}))

vi.mock('../components/CandidateCard', () => ({
  CandidateCard: () => <div data-testid="candidate" />,
}))

import { Route } from '../$vacancyId'

const VACANCY = {
  id: 'vac-1',
  slug: 'senior-react-developer',
  title: 'Senior React Developer',
  domain: 'AI',
  seniority: 'SENIOR',
  employmentType: 'FULL_TIME',
  location: 'Remote',
  publishedAt: null,
  descriptionMd: 'Some description',
  status: 'DRAFT',
  closedAt: null,
  applicationsCount: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
} as unknown as Vacancy

const tick = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

// The placeholder is an empty div with neither a role nor a testid; `aria-busy` is its only hook.
// eslint-disable-next-line testing-library/no-node-access
const busyPlaceholder = () => document.body.querySelector('[aria-busy="true"]')

function ui() {
  const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
    .component
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return (
    <QueryClientProvider client={qc}>
      <Page />
    </QueryClientProvider>
  )
}

beforeEach(async () => {
  vacancyQuery.data = undefined
  vacancyQuery.isLoading = true
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  await loadCatalog('uk')
})

afterEach(() => vi.useRealTimers())

describe('/vacancies/$vacancyId — first paint', () => {
  it('shows an empty busy placeholder before the delay, the skeleton after it, the detail last', async () => {
    const view = render(ui(), { wrapper: I18nTestProvider })

    // Before the delay: only the placeholder.
    expect(busyPlaceholder()).not.toBeNull()
    expect(skeletonOnScreen()).toBe(false)
    expect(screen.queryByTestId('candidate')).toBeNull()
    expect(screen.queryByTestId('vacancy-not-found')).toBeNull()

    // After the delay: the skeleton replaces the placeholder.
    await tick(ROUTE_PENDING_DELAY)
    expect(skeletonOnScreen()).toBe(true)
    expect(busyPlaceholder()).toBeNull()
    expect(screen.queryByTestId('candidate')).toBeNull()
    expect(screen.queryByTestId('vacancy-not-found')).toBeNull()

    // Data lands: the skeleton holds for its minimum time, then the detail renders.
    vacancyQuery.data = VACANCY
    vacancyQuery.isLoading = false
    view.rerender(ui())
    await tick(ROUTE_PENDING_MINIMUM - 1)
    expect(skeletonOnScreen()).toBe(true)
    expect(screen.queryByTestId('candidate')).toBeNull()
    await tick(1)
    expect(skeletonOnScreen()).toBe(false)
    expect(screen.getByTestId('candidate')).toBeInTheDocument()
  })
})
