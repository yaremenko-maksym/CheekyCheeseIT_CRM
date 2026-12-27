/**
 * r5 Task 7.2 — the /job-queue page wired to the real data hook (`useJobQueue`) and the real
 * `useActiveTeams`; only the network (`api.get`), the session, the router and the card (Task 7.3,
 * own suite) are stubbed.
 * The router stub follows interviews/__tests__/index.test.tsx: `Route.useSearch()` answers
 * the test's own search state, `useNavigate()` records the target.
 */
import { useSyncExternalStore } from 'react'
import { act, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeEach, afterEach, onTestFinished } from 'vitest'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { JobQueueListResponseDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { BOOKMARKLET_USED_KEY } from '@/lib/external-prefill'

const mockNavigate = vi.fn()
const mockBuildLocation = vi.fn((loc: { search: Record<string, unknown> }) => ({
  href: `/job-queue?card=${String(loc.search.card)}`,
}))
let currentSearch: Record<string, unknown> = { tab: 'NEW' }
const searchReaders = new Set<() => void>()
// as the router does: a new search re-renders the page that reads it, not its parent
function goTo(next: Record<string, unknown>) {
  currentSearch = next
  act(() => searchReaders.forEach((tell) => tell()))
}

vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  return {
    ...real,
    useNavigate: () => mockNavigate,
    useRouter: () => ({ buildLocation: mockBuildLocation }),
    createFileRoute: (path: string) => (options: Record<string, unknown>) => ({
      options,
      path,
      useSearch: () =>
        useSyncExternalStore(
          (tell) => {
            searchReaders.add(tell)
            return () => void searchReaders.delete(tell)
          },
          () => currentSearch,
        ),
    }),
  }
})

// No router here: the guard has its own test.
vi.mock('@/hooks/use-leave-guard', () => ({ useLeaveGuard: () => ({ status: 'idle' }) }))
vi.mock('@/lib/axios', () => ({ api: { get: vi.fn(), post: vi.fn() } }))
vi.mock('@/context/auth', () => ({ useAuth: vi.fn() }))
vi.mock('@/context/onboarding', () => ({ useOnboardingGate: () => ({ isComplete: true }) }))
// The card has its own suite (components/job-queue/__tests__/JobQueueCard.test.tsx); here only its
// wiring to `?card=` matters, and a modal would take the page's controls out of reach.
vi.mock('@/components/job-queue/JobQueueCard', () => ({
  JobQueueCard: ({
    opportunityId,
    onClose,
    focusFallback,
  }: {
    opportunityId: string
    onClose: (options?: { replace: boolean }) => void
    focusFallback?: { current: HTMLElement | null }
  }) => (
    <>
      <button type="button" data-testid="job-queue-card-stub" onClick={() => onClose()}>
        {opportunityId}
      </button>
      <button
        type="button"
        data-testid="job-queue-card-gone-stub"
        onClick={() => onClose({ replace: true })}
      />
      <button
        type="button"
        data-testid="job-queue-card-stub-fallback"
        onClick={() => focusFallback?.current?.focus()}
      />
    </>
  ),
}))

import { api } from '@/lib/axios'
import { useAuth } from '@/context/auth'
import { TEAMS_QUERY } from '@/hooks/use-active-team'
import { Route } from '../index'

// The first render lazily loads the route and its components; under machine load that took longer
// than the default 1 000 ms `findBy` budget (1 in 3 local runs red). A wait, not an assertion.
configure({ asyncUtilTimeout: 5000 })

const HR_ID = '99999999-9999-4999-8999-999999999999'
const TEAM_A = 'aaaaaaaa-0000-4000-8000-000000000001'
const TEAM_B = 'bbbbbbbb-0000-4000-8000-000000000002'
const ITEM_ID = '11111111-1111-4111-8111-111111111111'

function team(id: string, name: string, type: 'SENIOR' | 'DROP' = 'SENIOR') {
  return { id, name, type, archivedAt: null, members: [{ userId: HR_ID, leftAt: null }] }
}

function page(over: Partial<JobQueueListResponseDto> = {}): JobQueueListResponseDto {
  return {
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
        matchedSeniorCount: 2,
        submittedSeniorCount: 0,
        stopListedSeniorCount: 0,
        openedByTeam: false,
        hidden: false,
        publishedAt: null,
        firstSeenAt: '2026-11-01T00:00:00.000Z',
      },
    ],
    nextCursor: null,
    counts: { NEW: 7, SUBMITTED: 2, HIDDEN: 1 },
    generation: { ruleVersion: 'v1', evaluatedAt: '2026-11-01T00:00:00.000Z', capped: false },
    sourcingNotice: null,
    ...over,
  }
}

const SENIOR_A = '55555555-5555-4555-8555-555555555555'
const SENIOR_B = '66666666-6666-4666-8666-666666666666'
const SENIOR_OPTIONS = [
  {
    id: SENIOR_A,
    name: 'Анна Коваль',
    teamId: TEAM_A,
    teamName: 'Команда А',
    technicalRoles: ['BACKEND_ENGINEER'],
  },
  {
    id: SENIOR_B,
    name: 'Богдан Шевченко',
    teamId: TEAM_A,
    teamName: 'Команда А',
    technicalRoles: [],
  },
]

type Call = { url: string; params?: Record<string, unknown> | undefined }
const calls: Call[] = []

function serve({
  role = 'HR',
  teams = [team(TEAM_A, 'Alpha')],
  queue = () => Promise.resolve({ data: page() }),
  teamsCall = () => Promise.resolve({ data: teams }),
  seniorsCall = () => Promise.resolve({ data: { items: SENIOR_OPTIONS } }),
}: {
  role?: 'HR' | 'ADMIN'
  teams?: unknown[]
  queue?: (params: Record<string, unknown>) => Promise<unknown>
  teamsCall?: () => Promise<unknown>
  seniorsCall?: () => Promise<unknown>
} = {}) {
  vi.mocked(useAuth).mockReturnValue({
    user: { id: HR_ID, role },
    isLoading: false,
  } as unknown as ReturnType<typeof useAuth>)
  vi.mocked(api.get).mockImplementation(((
    url: string,
    config?: { params?: Record<string, unknown> },
  ) => {
    calls.push({ url, params: config?.params })
    if (url === '/teams') return teamsCall()
    if (url === '/job-queue') return queue(config?.params ?? {})
    if (url === '/job-queue/seniors') return seniorsCall()
    if (url === '/job-sourcing/sources') return Promise.resolve({ data: { items: [] } })
    return Promise.reject(new Error(`unexpected ${url}`))
  }) as unknown as typeof api.get)
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const Page = Route.options.component as React.ComponentType
  const tree = () => (
    <QueryClientProvider client={qc}>
      <Page />
    </QueryClientProvider>
  )
  const { rerender } = render(tree(), { wrapper: I18nTestProvider })
  return { qc, rerender: () => rerender(tree()) }
}

/** Overrides the session served by `serve()`. */
function signIn(user: { id: string; role: string } | null, isLoading = false) {
  vi.mocked(useAuth).mockReturnValue({ user, isLoading } as unknown as ReturnType<typeof useAuth>)
}

const ITEM_2 = '22222222-2222-4222-8222-222222222222'

/** Page 1 (with a cursor) answers; page 2 (`cursor: 'c1'`) answers `second`. */
function twoPages(second: () => Promise<unknown>, first: Partial<JobQueueListResponseDto> = {}) {
  return (params: Record<string, unknown>) =>
    params['cursor'] === 'c1'
      ? second()
      : Promise.resolve({ data: page({ nextCursor: 'c1', ...first }) })
}

function searchInput() {
  return screen.getByTestId('job-queue-search') as HTMLInputElement
}

function queueCalls() {
  return calls.filter((c) => c.url === '/job-queue')
}

function apiError(status: number, code: string) {
  return Object.assign(new Error(code), {
    isAxiosError: true,
    response: { status, data: { statusCode: status, code, message: code } },
  })
}

/** jsdom has no IntersectionObserver: a stub whose sentinel comes into view only on `scrollToEnd()`. */
const observers: Array<{
  cb: IntersectionObserverCallback
  live: boolean
  root: IntersectionObserverInit['root']
}> = []
class StubObserver {
  /** What the initial callback reports: is the sentinel already in view when it mounts? */
  static inView = false
  private readonly entry: (typeof observers)[number]
  constructor(cb: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.entry = { cb, live: false, root: options?.root }
    observers.push(this.entry)
  }
  observe() {
    this.entry.live = true
    this.entry.cb(
      [{ isIntersecting: StubObserver.inView } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    )
  }
  disconnect() {
    this.entry.live = false
  }
}

async function scrollToEnd() {
  await act(async () => {
    for (const o of observers.filter((x) => x.live)) {
      o.cb([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
    }
  })
}

describe('/job-queue page', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  beforeEach(async () => {
    observers.length = 0
    StubObserver.inView = false
    vi.stubGlobal('IntersectionObserver', StubObserver)
    calls.length = 0
    mockNavigate.mockReset()
    currentSearch = { tab: 'NEW' }
    vi.mocked(api.get).mockReset()
    // the first-visit install dialog has its own tests (index.external.test.tsx)
    localStorage.setItem(BOOKMARKLET_USED_KEY, '1')
    await loadCatalog('uk')
  })

  it('renders the queue for an HR with one team; the server scopes it, no team param', async () => {
    serve()
    renderPage()
    expect(screen.getByTestId('job-queue-page')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Черга вакансій')
    expect(await screen.findByTestId(`job-queue-row-${ITEM_ID}`)).toHaveTextContent(
      'Senior Go Engineer',
    )
    expect(screen.getByTestId('job-queue-row-triage')).toHaveTextContent('Потребує розгляду')
    expect(screen.getByTestId('job-queue-tab-NEW')).toHaveTextContent('Нові7')
    expect(screen.getByTestId('job-queue-tab-SUBMITTED')).toHaveTextContent('Подані2')
    expect(queueCalls()[0]?.params).toEqual({ tab: 'NEW', limit: 20 })
    expect(screen.queryByTestId('job-queue-team-switcher')).toBeNull()
  })

  it('Task 7.5: an ADMIN gets the collapsed «Джерела вакансій» section with its summary', async () => {
    serve({ role: 'ADMIN' })
    renderPage()
    const section = await screen.findByTestId('job-source-section')
    expect(section).not.toHaveAttribute('open')
    expect(section).toHaveTextContent('Джерела вакансій')
    expect(await screen.findByTestId('job-source-summary')).toHaveTextContent('0 джерел')
    expect(calls.filter((c) => c.url === '/job-sourcing/sources')).toHaveLength(1)
  })

  it('Task 7.5: an HR sees no source section and never asks for the sources', async () => {
    serve({ role: 'HR' })
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    expect(screen.queryByTestId('job-source-section')).toBeNull()
    expect(screen.queryByTestId('job-source-budgets')).toBeNull()
    expect(calls.filter((c) => c.url === '/job-sourcing/sources')).toHaveLength(0)
  })

  it("PR 4: the external-source links follow the first selected senior's role", async () => {
    currentSearch = { tab: 'NEW', seniorIds: [SENIOR_A, SENIOR_B] }
    serve()
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    const block = screen.getByTestId('external-sources')
    await waitFor(() =>
      expect(within(block).getByTestId('external-sources-filters')).toHaveTextContent(
        'Анна Коваль',
      ),
    )
    expect(within(block).getByRole('link', { name: 'DOU' })).toHaveAttribute(
      'href',
      'https://jobs.dou.ua/vacancies/?search=backend%20engineer&exp=5plus&remote',
    )
  })

  it('PR 4: a selected senior without roles gets the general links, not the first listed senior', async () => {
    currentSearch = { tab: 'NEW', seniorIds: [SENIOR_B] }
    serve()
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    const block = screen.getByTestId('external-sources')
    await waitFor(() =>
      expect(within(block).getByTestId('external-sources-filters')).toHaveTextContent(
        'Богдан Шевченко',
      ),
    )
    expect(within(block).getByRole('link', { name: 'DOU' })).toHaveAttribute(
      'href',
      'https://jobs.dou.ua/vacancies/?exp=5plus&remote',
    )
  })

  it('PR 4: no senior selected gives the general links; the block opens the submission dialog', async () => {
    serve({ role: 'ADMIN' })
    renderPage()
    const block = await screen.findByTestId('external-sources')
    expect(screen.queryByTestId('external-submission-dialog')).not.toBeInTheDocument()
    expect(within(block).getByRole('link', { name: 'DOU' })).toHaveAttribute(
      'href',
      'https://jobs.dou.ua/vacancies/?exp=5plus&remote',
    )
    await userEvent.click(within(block).getByTestId('external-sources-title'))
    await userEvent.click(within(block).getByTestId('external-sources-register'))
    expect(await screen.findByTestId('external-submission-dialog')).toBeInTheDocument()
  })

  it('asks the server for the tab in the URL', async () => {
    currentSearch = { tab: 'HIDDEN' }
    serve()
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    expect(queueCalls()[0]?.params).toMatchObject({ tab: 'HIDDEN' })
  })

  it('a tab click writes the tab into the URL', async () => {
    serve()
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    await userEvent.click(screen.getByTestId('job-queue-tab-SUBMITTED'))
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/job-queue', search: { tab: 'SUBMITTED' } })
  })

  it('sorts by relevance by default and sends no sort param', async () => {
    serve()
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    expect(screen.getByRole('combobox', { name: 'Сортування' })).toHaveTextContent(
      'За релевантністю',
    )
    expect(queueCalls()[0]?.params).not.toHaveProperty('sort')
  })

  it('choosing the publication date writes it into the URL, keeping the rest', async () => {
    currentSearch = { tab: 'HIDDEN', search: 'go' }
    serve()
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    await userEvent.click(screen.getByRole('combobox', { name: 'Сортування' }))
    await userEvent.click(
      within(await screen.findByRole('listbox')).getByRole('option', {
        name: 'Спочатку нові',
      }),
    )
    expect(mockNavigate).toHaveBeenLastCalledWith({
      to: '/job-queue',
      search: { tab: 'HIDDEN', search: 'go', sort: 'published' },
    })
  })

  it('a published sort in the URL asks the server for page 1 of that order', async () => {
    currentSearch = { tab: 'NEW', sort: 'published' }
    serve()
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    expect(queueCalls()[0]?.params).toMatchObject({ tab: 'NEW', sort: 'published' })
    expect(queueCalls()[0]?.params).not.toHaveProperty('cursor')
    expect(screen.getByRole('combobox', { name: 'Сортування' })).toHaveTextContent('Спочатку нові')
  })

  it('resetting the filters keeps the sort: it is an order, not a filter', async () => {
    currentSearch = { tab: 'NEW', sort: 'published', eligibility: ['TRIAGE'] }
    serve({ queue: () => Promise.resolve({ data: page({ items: [] }) }) })
    renderPage()
    const empty = within(await screen.findByTestId('job-queue-filtered-empty'))
    await userEvent.click(empty.getByRole('button', { name: 'Скинути фільтри' }))
    expect(mockNavigate).toHaveBeenLastCalledWith({
      to: '/job-queue',
      search: { tab: 'NEW', sort: 'published' },
    })
  })

  it('back to relevance drops the sort from the URL', async () => {
    currentSearch = { tab: 'NEW', sort: 'published' }
    serve()
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    await userEvent.click(screen.getByRole('combobox', { name: 'Сортування' }))
    await userEvent.click(
      within(await screen.findByRole('listbox')).getByRole('option', { name: 'За релевантністю' }),
    )
    expect(mockNavigate).toHaveBeenLastCalledWith({ to: '/job-queue', search: { tab: 'NEW' } })
  })

  it('a row click opens the card through the URL', async () => {
    serve()
    renderPage()
    await userEvent.click(await screen.findByTestId(`job-queue-row-${ITEM_ID}`))
    expect(mockNavigate).toHaveBeenCalledWith({
      to: '/job-queue',
      search: { tab: 'NEW', card: ITEM_ID },
    })
  })

  it('a Ctrl/Cmd-click opens the card in a new tab and leaves this page as it is', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    onTestFinished(() => open.mockRestore())
    serve()
    renderPage()
    const row = await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    mockNavigate.mockClear()
    fireEvent.click(row, { metaKey: true })
    expect(mockBuildLocation).toHaveBeenCalledWith({
      to: '/job-queue',
      search: { tab: 'NEW', card: ITEM_ID },
    })
    expect(open).toHaveBeenCalledExactlyOnceWith(`/job-queue?card=${ITEM_ID}`, '_blank', 'noopener')
    expect(mockNavigate).not.toHaveBeenCalled()
  })

  it('`?card=` opens the card for that id; closing it clears only `card`', async () => {
    currentSearch = { tab: 'SUBMITTED', search: 'go', card: ITEM_ID }
    serve({ teams: [team(TEAM_A, 'Alpha'), team(TEAM_B, 'Beta')] })
    renderPage()
    const card = await screen.findByTestId('job-queue-card-stub')
    expect(card).toHaveTextContent(ITEM_ID)
    await userEvent.click(card)
    expect(mockNavigate).toHaveBeenLastCalledWith({
      to: '/job-queue',
      search: expect.any(Function) as unknown,
    })
    const { search } = mockNavigate.mock.lastCall![0] as {
      search: (now: Record<string, unknown>) => unknown
    }
    expect(search(currentSearch)).toEqual({ tab: 'SUBMITTED', search: 'go' })
    // a late close leaves the card opened since, and the filters set since
    expect(search({ tab: 'NEW', card: ITEM_2 })).toEqual({ tab: 'NEW', card: ITEM_2 })
  })

  // QA1923-M-1: with a new history entry, browser Back returned to the dead link again and again
  it('a card whose vacancy is gone replaces its history entry', async () => {
    currentSearch = { tab: 'NEW', card: ITEM_ID }
    serve()
    renderPage()
    await userEvent.click(await screen.findByTestId('job-queue-card-gone-stub'))
    expect(mockNavigate).toHaveBeenLastCalledWith({
      to: '/job-queue',
      search: expect.any(Function) as unknown,
      replace: true,
    })
    const [{ search }] = mockNavigate.mock.lastCall as [{ search: (now: object) => unknown }]
    expect(search(currentSearch)).toEqual({ tab: 'NEW' })
  })

  it.each(['HR', 'ADMIN'] as const)(
    'CR-L-1 %s: the card falls back to the list body when its opener is gone',
    async (role) => {
      currentSearch = { tab: 'NEW', card: ITEM_ID }
      serve({ role })
      renderPage()
      await userEvent.click(await screen.findByTestId('job-queue-card-stub-fallback'))
      expect(screen.getByTestId('job-queue-body')).toHaveFocus()
    },
  )

  it('no `card` in the URL: no card', async () => {
    serve()
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    expect(screen.queryByTestId('job-queue-card-stub')).toBeNull()
  })

  it('sends the URL filters to the server and shows filtered-empty', async () => {
    currentSearch = { tab: 'NEW', search: 'go', eligibility: ['TRIAGE'] }
    serve({ queue: () => Promise.resolve({ data: page({ items: [] }) }) })
    renderPage()
    expect(await screen.findByTestId('job-queue-filtered-empty')).toBeInTheDocument()
    expect(queueCalls()[0]?.params).toMatchObject({ search: 'go', eligibility: 'TRIAGE' })
    const empty = within(screen.getByTestId('job-queue-filtered-empty'))
    await userEvent.click(empty.getByRole('button', { name: 'Скинути фільтри' }))
    expect(mockNavigate).toHaveBeenLastCalledWith({
      to: '/job-queue',
      search: { tab: 'NEW', search: 'go' },
    })
    await userEvent.click(empty.getByRole('button', { name: 'Очистити пошук' }))
    expect(mockNavigate).toHaveBeenLastCalledWith({
      to: '/job-queue',
      search: { tab: 'NEW', eligibility: ['TRIAGE'] },
    })
  })

  it('filtered-empty with only a search offers only «Очистити пошук»', async () => {
    currentSearch = { tab: 'NEW', search: 'go' }
    serve({ queue: () => Promise.resolve({ data: page({ items: [] }) }) })
    renderPage()
    const empty = within(await screen.findByTestId('job-queue-filtered-empty'))
    expect(empty.getByRole('button', { name: 'Очистити пошук' })).toBeInTheDocument()
    expect(empty.queryByRole('button', { name: 'Скинути фільтри' })).toBeNull()
    expect(screen.queryByTestId('job-queue-applied')).toBeNull()
  })

  it('filtered-empty with only filters offers only «Скинути фільтри»', async () => {
    currentSearch = { tab: 'NEW', availability: ['OPEN'] }
    serve({ queue: () => Promise.resolve({ data: page({ items: [] }) }) })
    renderPage()
    const empty = within(await screen.findByTestId('job-queue-filtered-empty'))
    expect(empty.getByRole('button', { name: 'Скинути фільтри' })).toBeInTheDocument()
    expect(empty.queryByRole('button', { name: 'Очистити пошук' })).toBeNull()
  })

  it('an HR without a team sees the no-team state and no queue request is made', async () => {
    serve({ teams: [] })
    renderPage()
    expect(await screen.findByTestId('job-queue-no-team')).toHaveTextContent(
      'Вам не призначено жодної команди',
    )
    expect(queueCalls()).toHaveLength(0)
  })

  it('an HR in DROP teams only reads the queue, not the no-team state', async () => {
    serve({ teams: [team(TEAM_A, 'Команда Дроп', 'DROP')] })
    renderPage()
    await waitFor(() => expect(queueCalls().length).toBeGreaterThan(0))
    expect(screen.queryByTestId('job-queue-no-team')).toBeNull()
  })

  it('an HR whose teams request fails gets an error with a retry, not an endless skeleton (QA-M-2)', async () => {
    let fail = true
    serve({
      teamsCall: () =>
        fail
          ? Promise.reject(new Error('boom'))
          : Promise.resolve({ data: [team(TEAM_A, 'Alpha')] }),
    })
    renderPage()
    const error = await screen.findByTestId('job-queue-error')
    expect(error).toHaveAttribute('role', 'alert')
    expect(error).toHaveTextContent('Не вдалося завантажити чергуСпробуйте ще раз трохи пізніше.')
    expect(screen.queryByTestId('job-queue-loading')).toBeNull()
    expect(queueCalls()).toHaveLength(0)
    fail = false
    await userEvent.click(within(error).getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByTestId(`job-queue-row-${ITEM_ID}`)).toBeInTheDocument()
    expect(calls.filter((c) => c.url === '/teams')).toHaveLength(2)
  })

  // CR-M-1: a never-loaded query goes back to `pending` on refetch, so the error block (and its
  // button) is replaced by the skeleton at once; a disabled/aria-busy button could never render
  it('opening the filters closes the open card, and without a card leaves the address alone', async () => {
    serve({})
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    mockNavigate.mockClear()
    fireEvent.click(screen.getByTestId('job-queue-filters-button'))
    expect(mockNavigate).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    goTo({ card: ITEM_ID })
    fireEvent.click(screen.getByTestId('job-queue-filters-button'))
    expect(mockNavigate).toHaveBeenCalledTimes(1)
    const { search } = mockNavigate.mock.calls[0]![0] as {
      search: (now: object) => object
    }
    expect(search({ card: ITEM_ID, search: 'go' })).toEqual({ tab: 'NEW', search: 'go' })
  })

  it('while the teams load the search box shows what the address asks for', async () => {
    serve({ teamsCall: () => new Promise(() => {}) })
    goTo({ search: 'react' })
    renderPage()
    expect(await screen.findByTestId('job-queue-frame')).toBeInTheDocument()
    expect(screen.getByTestId('job-queue-search')).toHaveValue('react')
  })

  describe('the loading line', () => {
    const never = () => new Promise<never>(() => {})
    const LINE = 'Завантажуємо чергу'
    /** Longer than the delay before the line and than its shortest stay. */
    const pause = () => act(() => new Promise((resolve) => setTimeout(resolve, 300)))
    const speaking = () => screen.getAllByRole('status').filter((el) => el.textContent !== '')
    /** The line, and every text it has had since. */
    function listen() {
      const region = screen.getByTestId('job-queue-status')
      const said: string[] = []
      const observer = new MutationObserver(() => said.push(region.textContent))
      observer.observe(region, { childList: true, characterData: true, subtree: true })
      onTestFinished(() => observer.disconnect())
      return { region, said }
    }

    it('is said once over a whole cold load, in one live region', async () => {
      let teams: (v: { data: unknown }) => void = () => {}
      let list: (v: { data: unknown }) => void = () => {}
      serve({
        teamsCall: () => new Promise((resolve) => (teams = resolve)),
        queue: () => new Promise((resolve) => (list = resolve)),
      })
      renderPage()
      const { region, said } = listen()
      expect(region).toBeEmptyDOMElement()
      expect(region).toHaveClass('sr-only')
      await pause()
      expect(speaking()).toEqual([region])
      expect(said).toEqual([LINE])
      await act(async () => teams({ data: [team(TEAM_A, 'Alpha')] }))
      await pause()
      expect(queueCalls()).toHaveLength(1)
      expect(speaking()).toEqual([region])
      expect(said).toEqual([LINE])
      await act(async () => list({ data: page() }))
      expect(await screen.findByTestId(`job-queue-row-${ITEM_ID}`)).toBeInTheDocument()
      await pause()
      expect(screen.getByTestId('job-queue-status')).toBe(region)
      expect(said).toEqual([LINE, ''])
    })

    it('is said again for another tab', async () => {
      serve({ queue: ({ tab }) => (tab === 'NEW' ? Promise.resolve({ data: page() }) : never()) })
      renderPage()
      await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
      const { said } = listen()
      goTo({ tab: 'SUBMITTED' })
      await pause()
      expect(said).toEqual([LINE])
    })

    it.each([
      ['a quick load', {}, `job-queue-row-${ITEM_ID}`],
      [
        'the teams failed',
        { teamsCall: () => Promise.reject(new Error('boom')) },
        'job-queue-error',
      ],
      [
        'an ADMIN has the list before the teams',
        { role: 'ADMIN', teamsCall: never },
        `job-queue-row-${ITEM_ID}`,
      ],
    ] as const)('stays silent: %s', async (_, server, shown) => {
      serve(server)
      renderPage()
      const { said } = listen()
      expect(await screen.findByTestId(shown)).toBeInTheDocument()
      await pause()
      expect(said).toEqual([])
    })

    it.each([
      ['the teams', { teamsCall: never }],
      ['the list', { role: 'ADMIN', queue: never }],
    ] as const)('stays silent without a connection, before %s', async (_, server) => {
      const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
      onTestFinished(() => online.mockRestore())
      serve(server)
      renderPage()
      const { said } = listen()
      await pause()
      expect(said).toEqual([])
    })

    it('ends when the last team goes before the list came', async () => {
      serve({ queue: never })
      const { qc } = renderPage()
      const { region } = listen()
      await waitFor(() => expect(region).toHaveTextContent(LINE))
      act(() => void qc.setQueryData(TEAMS_QUERY.queryKey, []))
      expect(await screen.findByTestId('job-queue-no-team')).toBeInTheDocument()
      await waitFor(() => expect(region).toBeEmptyDOMElement())
    })
  })

  it('replaces the teams error with the loading skeleton while the retry is in flight (CR-M-1)', async () => {
    let fail = true
    let release: (v: { data: unknown }) => void = () => {}
    serve({
      teamsCall: () =>
        fail
          ? Promise.reject(new Error('boom'))
          : new Promise<{ data: unknown }>((resolve) => {
              release = resolve
            }),
    })
    renderPage()
    const error = await screen.findByTestId('job-queue-error')
    const retry = within(error).getByRole('button', { name: 'Повторити' })
    expect(retry).toBeEnabled()
    expect(retry).not.toHaveAttribute('aria-busy')
    fail = false
    await userEvent.click(retry)
    const loading = await screen.findByTestId('job-queue-loading')
    expect(retry).not.toBeInTheDocument()
    expect(screen.getByTestId('job-queue-search')).toHaveValue('')
    // UX-M-6: the unmounted button hands focus to the page body, not to <body>
    expect(screen.getByTestId('job-queue-body')).toHaveFocus()
    expect(screen.getByTestId('job-queue-body')).toHaveAttribute('tabindex', '-1')
    expect(loading).toHaveAttribute('aria-busy', 'true')
    // UX-L-9: the teams load announces itself
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Завантажуємо чергу'))
    release({ data: [team(TEAM_A, 'Alpha')] })
    expect(await screen.findByTestId(`job-queue-row-${ITEM_ID}`)).toBeInTheDocument()
    expect(screen.queryByTestId('job-queue-error')).toBeNull()
  })

  it('keeps search and the icon-only filter button on one row (UX-L-5)', async () => {
    serve({ teams: [team(TEAM_A, 'Alpha'), team(TEAM_B, 'Beta')] })
    renderPage()
    const row = await screen.findByTestId('job-queue-search-row')
    expect(row).toContainElement(screen.getByRole('search'))
    expect(row).toContainElement(screen.getByTestId('job-queue-filters-button'))
    expect(row).toHaveClass('flex', 'items-center', 'gap-2')
    expect(row).not.toHaveClass('flex-col')
  })

  it('hides the native search cancel so only the custom clear button shows (UX-M-2)', async () => {
    serve()
    renderPage()
    expect(await screen.findByTestId('job-queue-search')).toHaveClass(
      '[&::-webkit-search-cancel-button]:appearance-none',
    )
  })

  it('an HR with several teams reads all of them at once: no team param, no switcher', async () => {
    serve({ teams: [team(TEAM_A, 'Alpha'), team(TEAM_B, 'Beta')] })
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    expect(queueCalls()[0]?.params).toEqual({ tab: 'NEW', limit: 20 })
    expect(screen.queryByTestId('job-queue-team-switcher')).toBeNull()
  })

  it('a team id left in an old URL never narrows the HR queue', async () => {
    currentSearch = { tab: 'NEW', teamId: TEAM_B }
    serve({ teams: [team(TEAM_A, 'Alpha'), team(TEAM_B, 'Beta')] })
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    expect(queueCalls()[0]?.params).toEqual({ tab: 'NEW', limit: 20 })
  })

  it('ADMIN reads the default (studio) scope without a team param and no switcher', async () => {
    serve({ role: 'ADMIN', teams: [team(TEAM_A, 'Alpha'), team(TEAM_B, 'Beta')] })
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    expect(queueCalls()[0]?.params).toEqual({ tab: 'NEW', limit: 20 })
    expect(screen.getByTestId('job-queue-row-matched')).toHaveTextContent(
      '2 сеньйори мають збіг стеку',
    )
    expect(screen.queryByTestId('job-queue-team-switcher')).toBeNull()
  })

  it('shows the partial notice when the generation hit its cap', async () => {
    serve({
      queue: () =>
        Promise.resolve({
          data: page({
            generation: {
              ruleVersion: 'v1',
              evaluatedAt: '2026-11-01T00:00:00.000Z',
              capped: true,
            },
          }),
        }),
    })
    renderPage()
    expect(await screen.findByTestId('job-queue-partial')).toHaveTextContent(
      'Список може бути неповним',
    )
  })

  it('has no partial notice for an uncapped generation', async () => {
    serve()
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    expect(screen.queryByTestId('job-queue-partial')).toBeNull()
  })

  it('shows the AI-limits notice beside the partial notice, with the list still rendered', async () => {
    serve({
      queue: () =>
        Promise.resolve({
          data: page({
            sourcingNotice: 'AI_LIMITS_EXHAUSTED',
            generation: {
              ruleVersion: 'v1',
              evaluatedAt: '2026-11-01T00:00:00.000Z',
              capped: true,
            },
          }),
        }),
    })
    renderPage()
    expect(await screen.findByTestId('job-queue-ai-limits')).toHaveTextContent(
      'ліміти AI-моделей вичерпано',
    )
    expect(screen.getByTestId('job-queue-partial')).toBeInTheDocument()
    expect(screen.getByTestId(`job-queue-row-${ITEM_ID}`)).toBeInTheDocument()
  })

  it('has no AI-limits notice when the field is null', async () => {
    serve()
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    expect(screen.queryByTestId('job-queue-ai-limits')).toBeNull()
  })

  it('offers a refresh when the server says the list changed, and restarts on click', async () => {
    let n = 0
    serve({
      queue: () =>
        n++ === 0
          ? Promise.reject(apiError(409, 'JOB_QUEUE_REFRESH_REQUIRED'))
          : Promise.resolve({ data: page() }),
    })
    renderPage()
    const notice = await screen.findByTestId('job-queue-refresh')
    expect(notice).toHaveAttribute('role', 'status')
    expect(notice).toHaveTextContent('З’явилися оновлення')
    expect(screen.queryByTestId('job-queue-error')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Показати' }))
    expect(await screen.findByTestId(`job-queue-row-${ITEM_ID}`)).toBeInTheDocument()
    expect(screen.queryByTestId('job-queue-refresh')).toBeNull()
  })

  it('the refresh notice button parks focus on the list body (CR-L-4)', async () => {
    let n = 0
    serve({
      queue: () =>
        n++ === 0
          ? Promise.reject(apiError(409, 'JOB_QUEUE_REFRESH_REQUIRED'))
          : Promise.resolve({ data: page() }),
    })
    renderPage()
    await screen.findByTestId('job-queue-refresh')
    await userEvent.click(screen.getByRole('button', { name: 'Показати' }))
    expect(screen.getByTestId('job-queue-body')).toHaveFocus()
  })

  it('drops the rows and explains when access to the scope is lost', async () => {
    serve({ queue: () => Promise.reject(apiError(403, 'FORBIDDEN')) })
    renderPage()
    expect(await screen.findByTestId('job-queue-access-lost')).toHaveTextContent(
      'Немає доступу до цієї черги',
    )
    expect(screen.queryByTestId('job-queue-list')).toBeNull()
    expect(screen.queryByTestId('job-queue-error')).toBeNull()
  })

  it('shows the error state on a server failure', async () => {
    serve({ queue: () => Promise.reject(apiError(500, 'INTERNAL')) })
    renderPage()
    expect(await screen.findByTestId('job-queue-error')).toBeInTheDocument()
    // with no rows on screen there is nothing to call out of date
    expect(screen.queryByTestId('stale-notice')).toBeNull()
  })

  it('a list that has to be read anew is not also called saved when the connection goes', async () => {
    serve({ queue: twoPages(() => Promise.reject(apiError(409, 'JOB_QUEUE_REFRESH_REQUIRED'))) })
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    await scrollToEnd()
    await screen.findByTestId('job-queue-refresh')
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    onTestFinished(() => {
      online.mockRestore()
      // the client of the next test would wait for the connection
      onlineManager.setOnline(true)
    })
    act(() => void window.dispatchEvent(new Event('offline')))
    expect(screen.getByTestId(`job-queue-row-${ITEM_ID}`)).toBeInTheDocument()
    expect(screen.queryByTestId('offline-notice')).toBeNull()
  })

  it.each([
    [1024, true],
    [375, false],
  ])('while the teams load at %i px, the head of the table is there: %s', async (width, head) => {
    const { happyDOM } = window as unknown as {
      happyDOM: { setViewport: (v: object) => void }
    }
    happyDOM.setViewport({ width, height: 768 })
    onTestFinished(() => happyDOM.setViewport({ width: 1024, height: 768 }))
    serve({ teamsCall: () => new Promise(() => {}) })
    renderPage()
    const loading = await screen.findByTestId('job-queue-loading')
    expect(within(loading).queryAllByText('Рівень')).toHaveLength(head ? 1 : 0)
  })

  it('«Приховати» of a row asks, then hides that vacancy', async () => {
    serve()
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    await userEvent.click(screen.getByTestId(`job-queue-more-${ITEM_ID}`))
    await userEvent.click(await screen.findByTestId(`job-queue-hide-${ITEM_ID}`))
    await userEvent.click(await screen.findByTestId('job-queue-hide-act'))
    // a row has no version, so its card is read first
    await waitFor(() => expect(calls.map((c) => c.url)).toContain(`/job-queue/${ITEM_ID}`))
  })

  it('retries the first page from the error state', async () => {
    serve({ queue: () => Promise.reject(apiError(500, 'INTERNAL')) })
    renderPage()
    const error = await screen.findByTestId('job-queue-error')
    expect(queueCalls()).toHaveLength(1)
    await userEvent.click(within(error).getByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(queueCalls()).toHaveLength(2))
    expect(queueCalls()[1]?.params).toEqual({ tab: 'NEW', limit: 20 })
  })

  it.each([
    ['JUNIOR', '/project'],
    ['SENIOR', '/'],
  ])('renders nothing for %s and sends them home', async (role, home) => {
    serve()
    signIn({ id: HR_ID, role })
    renderPage()
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith({ to: home, replace: true }))
    expect(screen.queryByTestId('job-queue-page')).toBeNull()
  })

  it('renders nothing for an outside role while the session is still loading', () => {
    serve()
    signIn({ id: HR_ID, role: 'JUNIOR' }, true)
    renderPage()
    expect(screen.queryByTestId('job-queue-page')).toBeNull()
    expect(mockNavigate).not.toHaveBeenCalled()
  })

  it('renders nothing without a user', () => {
    serve()
    signIn(null)
    renderPage()
    expect(screen.queryByTestId('job-queue-page')).toBeNull()
    expect(calls).toHaveLength(0)
  })

  it('scopes the HR queue query to the HR role and all of their teams', async () => {
    serve()
    const { qc } = renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    expect(
      qc.getQueryCache().findAll({ queryKey: ['job-queue', HR_ID, 'HR', 'default'] }),
    ).not.toEqual([])
  })

  it('keeps the queue when a later teams refetch fails', async () => {
    let fail = false
    serve({
      teamsCall: () =>
        fail
          ? Promise.reject(new Error('boom'))
          : Promise.resolve({ data: [team(TEAM_A, 'Alpha')] }),
    })
    const { qc } = renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    fail = true
    await act(() => qc.refetchQueries({ queryKey: ['teams'] }))
    expect(calls.filter((c) => c.url === '/teams')).toHaveLength(2)
    expect(qc.getQueryState(['teams', { archived: 'active' }])?.status).toBe('error')
    expect(screen.getByTestId(`job-queue-row-${ITEM_ID}`)).toBeInTheDocument()
    expect(screen.queryByTestId('job-queue-error')).toBeNull()
  })

  it('has no partial notice and no crash without generation facts', async () => {
    serve({ queue: () => Promise.resolve({ data: page({ generation: null }) }) })
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    expect(screen.queryByTestId('job-queue-partial')).toBeNull()
  })

  it('labels the search box', async () => {
    serve()
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    expect(searchInput()).toHaveAttribute('aria-label', 'Пошук за назвою або компанією')
    expect(searchInput()).toHaveAttribute('placeholder', 'Назва або компанія')
  })

  it('shows the tab count as the total before more pages load', async () => {
    serve({ queue: twoPages(() => new Promise(() => {})) })
    renderPage()
    await screen.findByTestId('job-queue-sentinel')
    expect(screen.queryByTestId('job-queue-retry')).toBeNull()
    expect(screen.getByTestId('job-queue-live')).toHaveTextContent(/^Показано 1 із 7$/)
  })

  // `main` in the authenticated layout is `overflow-hidden`: without this box the page cannot scroll.
  it.each([
    ['the list', () => serve(), `job-queue-row-${ITEM_ID}`],
    ['the no-team state', () => serve({ teams: [] }), 'job-queue-no-team'],
    [
      'the failed team list',
      () => serve({ teamsCall: () => Promise.reject(apiError(500, 'INTERNAL')) }),
      'job-queue-error',
    ],
  ])('wraps %s in the page scroller', async (_label, arrange, testId) => {
    arrange()
    renderPage()
    await screen.findByTestId(testId)
    const scroller = screen.getByTestId('job-queue-scroll')
    expect(scroller).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto')
    expect(scroller).toContainElement(screen.getByTestId('job-queue-page'))
  })

  it('observes the sentinel against the page scroller', async () => {
    serve({ queue: twoPages(() => new Promise(() => {})) })
    renderPage()
    await screen.findByTestId('job-queue-sentinel')
    const live = observers.filter((o) => o.live)
    expect(live).toHaveLength(1)
    expect(live[0]!.root).toBe(screen.getByTestId('job-queue-scroll'))
  })

  it('a short first page already in view loads the next page without a scroll', async () => {
    StubObserver.inView = true
    serve({ queue: twoPages(() => new Promise(() => {})) })
    renderPage()
    await screen.findByTestId('job-queue-appending')
    expect(queueCalls().map((c) => c.params?.['cursor'])).toEqual([undefined, 'c1'])
  })

  it('does not arm the sentinel during a background refetch', async () => {
    const answer = { data: page({ nextCursor: 'c1' }) }
    let settle = () => {}
    let firstPages = 0
    serve({
      queue: () => {
        firstPages += 1
        return firstPages === 1
          ? Promise.resolve(answer)
          : new Promise((resolve) => {
              settle = () => resolve(answer)
            })
      },
    })
    const { qc } = renderPage()
    await screen.findByTestId('job-queue-sentinel')
    act(() => {
      void qc.invalidateQueries({ queryKey: ['job-queue'] })
    })
    await waitFor(() => expect(screen.queryByTestId('job-queue-sentinel')).toBeNull())
    expect(firstPages).toBe(2)
    act(() => settle())
    expect(await screen.findByTestId('job-queue-sentinel')).toBeInTheDocument()
  })

  // CR-H-1: TanStack Query keeps `data` and flips `status` to 'error' when a later page fails.
  it('a failed next page keeps the loaded rows and shows the append error', async () => {
    serve({ queue: twoPages(() => Promise.reject(apiError(500, 'INTERNAL'))) })
    renderPage()
    await screen.findByTestId('job-queue-sentinel')
    await scrollToEnd()
    expect(await screen.findByTestId('job-queue-append-error')).toHaveTextContent(
      'Не вдалося завантажити ще',
    )
    expect(screen.getByTestId(`job-queue-row-${ITEM_ID}`)).toBeInTheDocument()
    expect(screen.queryByTestId('job-queue-error')).toBeNull()
    expect(screen.getByTestId('job-queue-retry')).toHaveTextContent('Повторити')
    // no auto-retry loop: the sentinel is gone until the user retries
    expect(screen.queryByTestId('job-queue-sentinel')).toBeNull()
    await scrollToEnd()
    expect(queueCalls()).toHaveLength(2)
  })

  it('a refresh-required next page keeps the rows, shows the refresh notice over the partial one and offers no retry', async () => {
    serve({
      queue: twoPages(() => Promise.reject(apiError(409, 'JOB_QUEUE_REFRESH_REQUIRED')), {
        generation: { ruleVersion: 'v1', evaluatedAt: '2026-11-01T00:00:00.000Z', capped: true },
      }),
    })
    renderPage()
    expect(await screen.findByTestId('job-queue-partial')).toBeInTheDocument()
    await screen.findByTestId('job-queue-sentinel')
    await scrollToEnd()
    expect(await screen.findByTestId('job-queue-refresh')).toHaveTextContent('З’явилися оновлення')
    expect(screen.queryByTestId('job-queue-partial')).toBeNull()
    expect(screen.getByTestId(`job-queue-row-${ITEM_ID}`)).toBeInTheDocument()
    expect(screen.queryByTestId('job-queue-error')).toBeNull()
    expect(screen.queryByTestId('job-queue-append-error')).toBeNull()
    expect(screen.queryByTestId('job-queue-retry')).toBeNull()
  })

  it('the foot refresh returns to the top of the list and parks focus on its body', async () => {
    serve({
      queue: twoPages(() => Promise.reject(apiError(409, 'JOB_QUEUE_REFRESH_REQUIRED'))),
    })
    renderPage()
    await screen.findByTestId('job-queue-sentinel')
    await scrollToEnd()
    const foot = await screen.findByTestId('job-queue-refresh-foot')
    const scroller = screen.getByTestId('job-queue-scroll')
    scroller.scrollTop = 2400
    const before = queueCalls().length
    await userEvent.click(foot)
    expect(scroller.scrollTop).toBe(0)
    expect(screen.getByTestId('job-queue-body')).toHaveFocus()
    await waitFor(() => expect(queueCalls().length).toBeGreaterThan(before))
    expect(await screen.findByTestId(`job-queue-row-${ITEM_ID}`)).toBeInTheDocument()
    expect(screen.queryByTestId('job-queue-refresh-foot')).toBeNull()
    expect(screen.queryByTestId('job-queue-refresh')).toBeNull()
  })

  it('the scroller is a focusable region named by the page heading, without taking focus on load', async () => {
    serve()
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    const scroller = screen.getByTestId('job-queue-scroll')
    expect(scroller).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('region', { name: 'Черга вакансій' })).toBe(scroller)
    // inset: the layout's `main` is `overflow-hidden` and would clip an outer ring
    expect(scroller).toHaveClass(
      'focus-visible:ring-2',
      'focus-visible:ring-inset',
      'focus-visible:ring-ring',
    )
    expect(scroller).not.toHaveFocus()
  })

  it('a loaded next page is appended and announced', async () => {
    serve({
      queue: twoPages(() =>
        Promise.resolve({
          data: page({
            items: [{ ...page().items[0]!, opportunityId: ITEM_2, title: 'Rust Lead' }],
          }),
        }),
      ),
    })
    renderPage()
    await screen.findByTestId('job-queue-sentinel')
    await scrollToEnd()
    // a scroll append never steals focus
    expect(await screen.findByTestId(`job-queue-row-${ITEM_2}`)).not.toHaveFocus()
    expect(screen.getByTestId('job-queue-live')).toHaveTextContent('Завантажено ще 1')
    expect(queueCalls()[1]?.params).toEqual({ tab: 'NEW', limit: 20, cursor: 'c1' })
  })

  // CR-M-2: every URL write, with the exact target.
  it('a search submit trims the text and keeps tab, team and card', async () => {
    currentSearch = { tab: 'SUBMITTED', card: ITEM_ID }
    serve({ teams: [team(TEAM_A, 'Alpha'), team(TEAM_B, 'Beta')] })
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    await userEvent.type(searchInput(), '  rust  {Enter}')
    expect(mockNavigate).toHaveBeenLastCalledWith({
      to: '/job-queue',
      search: { tab: 'SUBMITTED', card: ITEM_ID, search: 'rust' },
    })
  })

  it('a blank search submit removes the search from the URL', async () => {
    currentSearch = { tab: 'NEW', search: 'go' }
    serve()
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    await userEvent.clear(searchInput())
    await userEvent.type(searchInput(), '   {Enter}')
    expect(mockNavigate).toHaveBeenLastCalledWith({ to: '/job-queue', search: { tab: 'NEW' } })
  })

  it.each([
    ['the clear X', 'Очистити пошук', true],
    ['«Очистити пошук»', 'Очистити пошук', false],
    ['«Скинути фільтри»', 'Скинути фільтри', false],
  ])('%s goes with its press: the focus stays on the page', async (_what, name, hasRows) => {
    currentSearch =
      name === 'Очистити пошук' ? { tab: 'NEW', search: 'go' } : { tab: 'NEW', source: ['DOU_RSS'] }
    serve(hasRows ? {} : { queue: () => Promise.resolve({ data: page({ items: [] }) }) })
    renderPage()
    await screen.findByTestId(hasRows ? `job-queue-row-${ITEM_ID}` : 'job-queue-filtered-empty')
    // The last one: in the empty list the bar above and the block say the same.
    await userEvent.click(screen.getAllByRole('button', { name }).at(-1)!)
    goTo({ tab: 'NEW' })
    await waitFor(() => expect(screen.queryAllByRole('button', { name })).toHaveLength(0))
    expect(screen.getByTestId('job-queue-body')).toHaveFocus()
  })

  it('the clear-search button drops only the search', async () => {
    currentSearch = { tab: 'NEW', search: 'go', source: ['DOU_RSS'] }
    serve()
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    await userEvent.click(screen.getByRole('button', { name: 'Очистити пошук' }))
    expect(mockNavigate).toHaveBeenLastCalledWith({
      to: '/job-queue',
      search: { tab: 'NEW', source: ['DOU_RSS'] },
    })
  })

  it('applying filters keeps tab, team and search and drops the open card', async () => {
    currentSearch = { tab: 'HIDDEN', search: 'go', card: ITEM_ID }
    serve({ teams: [team(TEAM_A, 'Alpha'), team(TEAM_B, 'Beta')] })
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    await userEvent.click(screen.getByTestId('job-queue-filters-button'))
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Відкрита' }))
    await userEvent.click(screen.getByTestId('job-queue-filters-apply'))
    expect(mockNavigate).toHaveBeenLastCalledWith({
      to: '/job-queue',
      search: { tab: 'HIDDEN', search: 'go', availability: ['OPEN'] },
    })
  })

  it('salary filter round-trip: the URL reaches the server, and applying writes it back (sources-17)', async () => {
    currentSearch = {
      tab: 'NEW',
      salary: ['STATED'],
      salaryCurrency: 'EUR',
      salaryMinMonthly: 4000,
    }
    serve({})
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    expect(queueCalls()[0]?.params).toMatchObject({
      salary: 'STATED',
      salaryCurrency: 'EUR',
      salaryMinMonthly: '4000',
    })
    await userEvent.click(screen.getByTestId('job-queue-filters-button'))
    const min = await screen.findByLabelText('Мінімум на місяць')
    await userEvent.clear(min)
    await userEvent.type(min, '5000')
    await userEvent.click(screen.getByTestId('job-queue-filters-apply'))
    expect(mockNavigate).toHaveBeenLastCalledWith({
      to: '/job-queue',
      search: { tab: 'NEW', salary: ['STATED'], salaryCurrency: 'EUR', salaryMinMonthly: 5000 },
    })
  })

  it('a hand-edited URL with salary bounds the API refuses is sent without them (sources-17)', async () => {
    currentSearch = {
      tab: 'NEW',
      salary: ['NOT_STATED'],
      salaryCurrency: 'EUR',
      salaryMinMonthly: 1,
    }
    serve({})
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    const params = queueCalls()[0]?.params as Record<string, unknown>
    expect(params).toMatchObject({ salary: 'NOT_STATED' })
    expect(params).not.toHaveProperty('salaryCurrency')
    expect(params).not.toHaveProperty('salaryMinMonthly')
  })

  it('shows the applied filters and resets them, keeping the search', async () => {
    currentSearch = {
      tab: 'NEW',
      search: 'go',
      source: ['DOU_RSS', 'LEVER_ATS'],
      availability: ['OPEN'],
    }
    serve()
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    const applied = screen.getByTestId('job-queue-applied')
    expect(applied).toHaveTextContent('Застосовано: DOU, Lever; Відкрита')
    expect(screen.getByTestId('job-queue-filters-button')).toHaveTextContent('Фільтри: 2')
    await userEvent.click(within(applied).getByRole('button', { name: 'Скинути фільтри' }))
    expect(mockNavigate).toHaveBeenLastCalledWith({
      to: '/job-queue',
      search: { tab: 'NEW', search: 'go' },
    })
  })

  it('picks seniors into the URL, keeping tab and search', async () => {
    currentSearch = { tab: 'HIDDEN', search: 'go', card: ITEM_ID }
    serve({ teams: [team(TEAM_A, 'Alpha'), team(TEAM_B, 'Beta')] })
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    // the HR picker spans every own team: no team param
    expect(calls).toContainEqual({ url: '/job-queue/seniors', params: {} })
    await userEvent.click(screen.getByTestId('job-queue-filters-button'))
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Анна Коваль' }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Богдан Шевченко' }))
    await userEvent.click(screen.getByTestId('job-queue-filters-apply'))
    expect(mockNavigate).toHaveBeenLastCalledWith({
      to: '/job-queue',
      search: { tab: 'HIDDEN', search: 'go', seniorIds: [SENIOR_A, SENIOR_B] },
    })
  })

  it('sends the URL seniors to the list and names them in the summary, never the id', async () => {
    currentSearch = { tab: 'NEW', seniorIds: [SENIOR_B, SENIOR_A] }
    serve()
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    expect(queueCalls().at(-1)?.params).toEqual({
      tab: 'NEW',
      limit: 20,
      seniorIds: '66666666-6666-4666-8666-666666666666,55555555-5555-4555-8555-555555555555',
    })
    const applied = await screen.findByTestId('job-queue-applied')
    expect(applied).toHaveTextContent('Застосовано: Сеньйори: Богдан Шевченко, Анна Коваль')
    expect(applied).not.toHaveTextContent(SENIOR_A)
    expect(screen.getByTestId('job-queue-filters-button')).toHaveTextContent('Фільтри: 1')
  })

  it('resetting the filters drops the seniors', async () => {
    currentSearch = { tab: 'NEW', search: 'go', seniorIds: [SENIOR_A] }
    serve()
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    const applied = screen.getByTestId('job-queue-applied')
    await userEvent.click(within(applied).getByRole('button', { name: 'Скинути фільтри' }))
    expect(mockNavigate).toHaveBeenLastCalledWith({
      to: '/job-queue',
      search: { tab: 'NEW', search: 'go' },
    })
  })

  it('a failed picker leaves the list and the rest of the panel working', async () => {
    currentSearch = { tab: 'NEW' }
    serve({ seniorsCall: () => Promise.reject(new Error('down')) })
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    await userEvent.click(screen.getByTestId('job-queue-filters-button'))
    const group = await screen.findByRole('group', { name: 'Підходить сеньйору' })
    expect(await within(group).findByRole('alert')).toHaveTextContent(
      'Не вдалося завантажити сеньйорів',
    )
    await userEvent.click(screen.getByRole('checkbox', { name: 'Відкрита' }))
    await userEvent.click(screen.getByTestId('job-queue-filters-apply'))
    expect(mockNavigate).toHaveBeenLastCalledWith({
      to: '/job-queue',
      search: { tab: 'NEW', availability: ['OPEN'] },
    })
  })

  it('retries a failed picker from the panel', async () => {
    currentSearch = { tab: 'NEW' }
    const seniorsCall = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue({ data: { items: SENIOR_OPTIONS } })
    serve({ seniorsCall })
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    await userEvent.click(screen.getByTestId('job-queue-filters-button'))
    const group = await screen.findByRole('group', { name: 'Підходить сеньйору' })
    await within(group).findByRole('alert')
    await userEvent.click(within(group).getByRole('button', { name: 'Повторити' }))
    expect(await within(group).findByRole('checkbox', { name: 'Анна Коваль' })).toBeInTheDocument()
  })

  // CR-M-1: the box shows the applied search, also after the URL changes under it.
  it('hides from a row through the question, and leaving the question sends nothing', async () => {
    serve()
    renderPage()
    await userEvent.click(await screen.findByTestId(`job-queue-more-${ITEM_ID}`))
    await userEvent.click(await screen.findByTestId(`job-queue-hide-${ITEM_ID}`))
    expect(await screen.findByRole('alertdialog', { name: 'Чому приховати?' })).toBeInTheDocument()
    expect(mockNavigate).not.toHaveBeenCalled()
    await userEvent.click(screen.getByTestId('job-queue-hide-back'))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(calls.filter((c) => c.url.includes(ITEM_ID))).toEqual([])
  })

  it('keeps the rows under a notice when a refresh fails, and «Повторити» reads again', async () => {
    let failing = false
    serve({
      queue: () =>
        failing ? Promise.reject(apiError(500, 'INTERNAL')) : Promise.resolve({ data: page() }),
    })
    const { qc } = renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    expect(screen.queryByTestId('stale-notice')).toBeNull()
    failing = true
    await act(() => qc.invalidateQueries())
    const notice = await screen.findByTestId('stale-notice')
    expect(screen.getByTestId(`job-queue-row-${ITEM_ID}`)).toBeInTheDocument()
    failing = false
    const before = queueCalls().length
    await userEvent.click(within(notice).getByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(screen.queryByTestId('stale-notice')).toBeNull())
    expect(queueCalls()).toHaveLength(before + 1)
  })

  it('a failed next page is told at the foot, not as a stale list', async () => {
    serve({ queue: twoPages(() => Promise.reject(apiError(500, 'INTERNAL'))) })
    renderPage()
    await screen.findByTestId('job-queue-sentinel')
    await scrollToEnd()
    await screen.findByTestId('job-queue-append-error')
    expect(screen.queryByTestId('stale-notice')).toBeNull()
  })

  it('without a connection shows the saved queue as saved', async () => {
    serve()
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    onTestFinished(() => {
      online.mockRestore()
      // the page is gone by now, so nothing listens for the event
      onlineManager.setOnline(true)
    })
    act(() => void window.dispatchEvent(new Event('offline')))
    expect(screen.getByTestId('offline-notice')).toHaveTextContent(
      'Немає з’єднання. Показуємо збережену чергу.',
    )
    expect(screen.getByTestId(`job-queue-row-${ITEM_ID}`)).toBeInTheDocument()
  })

  it('an HR whose teams cannot load without a connection is told about the connection', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    onTestFinished(() => online.mockRestore())
    serve({ teamsCall: () => Promise.reject(new Error('Network Error')) })
    renderPage()
    expect(await screen.findByTestId('job-queue-offline')).toHaveTextContent('Немає з’єднання')
    expect(screen.queryByTestId('job-queue-error')).toBeNull()
    expect(screen.queryByTestId('job-queue-loading')).toBeNull()
  })

  it('another account starts the screen anew: an open question does not wait for it', async () => {
    serve()
    const { rerender } = renderPage()
    await userEvent.click(await screen.findByTestId(`job-queue-more-${ITEM_ID}`))
    await userEvent.click(await screen.findByTestId(`job-queue-hide-${ITEM_ID}`))
    await screen.findByRole('alertdialog')
    signIn({ id: SENIOR_A, role: 'HR' })
    rerender()
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  it('the search box follows the URL search', async () => {
    currentSearch = { tab: 'NEW', search: 'go' }
    serve()
    renderPage()
    await screen.findByTestId(`job-queue-row-${ITEM_ID}`)
    expect(searchInput()).toHaveValue('go')
    goTo({ tab: 'NEW' })
    expect(searchInput()).toHaveValue('')
    goTo({ tab: 'NEW', search: 'rust' })
    expect(searchInput()).toHaveValue('rust')
  })
})

// CR-M-3: `validateSearch` is the real schema (the stub keeps `options`).
describe('/job-queue search params', () => {
  const parse = (raw: Record<string, unknown>) =>
    (Route.options.validateSearch as { parse: (v: unknown) => unknown }).parse(raw)

  it('keeps valid values', () => {
    expect(
      parse({
        tab: 'HIDDEN',
        search: ' go ',
        source: ['DOU_RSS', 'LEVER_ATS'],
        availability: ['OPEN', 'CLOSED'],
        seniorIds: [SENIOR_A, SENIOR_B],
        card: ITEM_ID,
      }),
    ).toEqual({
      tab: 'HIDDEN',
      search: 'go',
      source: ['DOU_RSS', 'LEVER_ATS'],
      availability: ['OPEN', 'CLOSED'],
      seniorIds: [SENIOR_A, SENIOR_B],
      card: ITEM_ID,
    })
  })

  it('drops the team id an old URL still carries (the queue has no team switch)', () => {
    expect(parse({ tab: 'NEW', teamId: TEAM_A })).toEqual({ tab: 'NEW' })
  })

  it('is the /_authenticated/job-queue/ file route', () => {
    expect((Route as unknown as { path: string }).path).toBe('/_authenticated/job-queue/')
  })

  it('degrades every bad value to its default', () => {
    expect(
      parse({
        tab: 'IN_PROGRESS',
        search: '   ',
        source: ['BOGUS'],
        eligibility: [],
        availability: 'OPEN',
        seniorIds: ['nope'],
        teamId: 'x',
        card: 'nope',
      }),
    ).toEqual({ tab: 'NEW' })
  })

  it('drops an empty or over-limit senior selection', () => {
    const ids = (n: number) =>
      Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`)
    expect(parse({ seniorIds: [] })).toEqual({ tab: 'NEW' })
    expect(parse({ seniorIds: ids(51) })).toEqual({ tab: 'NEW' })
    expect(parse({ seniorIds: ids(50) })).toEqual({ tab: 'NEW', seniorIds: ids(50) })
  })

  it('canonicalises the seniors: lower-cased, de-duplicated, sorted (CR-L-1)', () => {
    const ids = (n: number) =>
      Array.from({ length: n }, (_, i) => `0000000a-0000-4000-8000-${String(i).padStart(12, '0')}`)
    expect(parse({ seniorIds: [SENIOR_B, SENIOR_A.toUpperCase(), SENIOR_A] })).toEqual({
      tab: 'NEW',
      seniorIds: [SENIOR_A, SENIOR_B].sort(),
    })
    // a repeat does not count toward the limit: 50 distinct ids, sent twice and upper-cased
    expect(parse({ seniorIds: [...ids(50), ...ids(50).map((s) => s.toUpperCase())] })).toEqual({
      tab: 'NEW',
      seniorIds: ids(50),
    })
  })

  it('drops a search longer than 200 characters and defaults a missing tab', () => {
    expect(parse({ search: 'a'.repeat(201) })).toEqual({ tab: 'NEW' })
    expect(parse({ search: 'a'.repeat(200) })).toEqual({ tab: 'NEW', search: 'a'.repeat(200) })
  })
})

describe('/job-queue search params: salary (sources-17)', () => {
  const parse = (raw: Record<string, unknown>) =>
    (Route.options.validateSearch as { parse: (v: unknown) => Record<string, unknown> }).parse(raw)

  it('keeps valid salary params', () => {
    expect(
      parse({ salary: ['STATED'], salaryCurrency: 'PLN', salaryMinMonthly: 4000 }),
    ).toMatchObject({ salary: ['STATED'], salaryCurrency: 'PLN', salaryMinMonthly: 4000 })
  })

  it('a bad value degrades to absent, never an error', () => {
    const out = parse({
      salary: ['MAYBE'],
      salaryCurrency: 'eur',
      salaryMinMonthly: 0,
    })
    expect(out.salary).toBeUndefined()
    expect(out.salaryCurrency).toBeUndefined()
    expect(out.salaryMinMonthly).toBeUndefined()
    expect(parse({ salaryMinMonthly: 1.5 }).salaryMinMonthly).toBeUndefined()
    expect(parse({ salaryMinMonthly: 10_000_001 }).salaryMinMonthly).toBeUndefined()
    expect(parse({ salaryMinMonthly: 10_000_000 }).salaryMinMonthly).toBe(10_000_000)
    expect(parse({ salary: [] }).salary).toBeUndefined()
  })
})
