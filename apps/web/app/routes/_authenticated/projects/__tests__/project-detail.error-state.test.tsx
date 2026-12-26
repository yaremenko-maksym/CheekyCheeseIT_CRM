/**
 * QA-LOW-2: a refused (403) or missing (404) project ended in an endless skeleton. The page now
 * shows `ProjectNotFound` once the project query fails, and keeps the skeleton while it loads.
 * SO3-M-1: only 403/404 mean "not found"; any other failure keeps cached data, or shows a
 * retryable load error when nothing is cached.
 * SO4-L-3: a 400 (malformed id, ParseUUIDPipe) can never load, so it is "not found" too.
 */
import type { ReactNode } from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { AxiosError, type AxiosResponse } from 'axios'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { useQueryMock, online, session, answers } = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  const answers = {
    version: 0,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    /** Every mounted query looks at its answer again. */
    changed: () => {
      answers.version += 1
      for (const listener of listeners) listener()
    },
  }
  return {
    useQueryMock: vi.fn(),
    online: { value: true },
    session: { id: 'mgr-1' },
    answers,
  }
})

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (opts: Record<string, unknown>) => ({
    ...opts,
    useParams: () => ({ projectId: 'p-1' }),
  }),
  Link: ({ children, to }: { children?: ReactNode; to?: string }) => (
    <a href={to ?? '#'}>{children}</a>
  ),
}))

vi.mock('@tanstack/react-query', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    useQueryClient: () => ({ invalidateQueries: vi.fn() }),
    // The counters follow what a test says about the answer, as query-core keeps them.
    useQuery: (opts: { queryKey: unknown[] }) => {
      useSyncExternalStore(answers.subscribe, () => answers.version)
      const answer = useQueryMock(opts) as { error: unknown }
      return { errorUpdateCount: answer.error ? 1 : 0, isError: !!answer.error, ...answer }
    },
  }
})

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: session.id, role: 'MANAGER' } }),
}))

vi.mock('@/hooks/use-online', () => ({ useOnline: () => online.value }))
vi.mock('@/hooks/use-role-guard', () => ({
  useRoleGuard: () => ({ denied: false }),
}))

// Page children are stubbed: these tests are about which state the page picks, not the body.
vi.mock('../ProjectHero', () => ({ ProjectHero: () => <div data-testid="project-body" /> }))
vi.mock('../ProjectOverviewTab', () => ({ ProjectOverviewTab: () => null }))
vi.mock('../ProjectTransactions', () => ({ ProjectTransactions: () => null }))
vi.mock('../components/ProjectTeam', () => ({ ProjectTeam: () => null }))
vi.mock('../ProjectApprovalBanners', () => ({
  PendingShareApprovalBanner: ({ currentPercent }: { currentPercent: number }) => (
    <>
      <div data-testid="banner-current-percent">{currentPercent}</div>
      <input data-testid="banner-reason" />
    </>
  ),
}))
vi.mock('../ProjectEditDialog', () => ({ ProjectEditDialog: () => null }))
vi.mock('../ProjectMemberDialogs', () => ({ ProjectMemberDialogs: () => null }))
vi.mock('../ProjectDropDialogs', () => ({ ProjectDropDialogs: () => null }))
vi.mock('../ProjectUnarchive', () => ({ ProjectCascadeUnarchiveModal: () => null }))
vi.mock('../ProjectArchiveDialog', () => ({ ProjectArchiveDialog: () => null }))

import { Route } from '../$projectId'
import { clearWrites, sendWrite, writeKey } from '../project-writes'

const Page = (Route as unknown as { component: () => ReactNode }).component

/** The project query answers `project`; every other query is idle. */
function projectQuery(project: Record<string, unknown>) {
  useQueryMock.mockImplementation((opts: { queryKey: unknown[] }) =>
    opts.queryKey[0] === 'projects' ? project : { data: undefined, isLoading: false, error: null },
  )
}

beforeAll(async () => {
  await loadCatalog('uk')
})

beforeEach(() => {
  clearWrites()
  useQueryMock.mockReset()
  online.value = true
  session.id = 'mgr-1'
})

function httpError(status: number, message = 'Помилка сервера') {
  return new AxiosError(message, 'ERR_BAD_RESPONSE', undefined, undefined, {
    status,
  } as AxiosResponse)
}

const cachedProject = {
  id: 'p-1',
  name: 'Proj',
  status: 'ACTIVE',
  archivedAt: null,
  seniorId: 'sen-1',
  dropId: null,
  members: [],
  pendingSeniorShare: null,
  effectiveTeam: null,
}

describe('project detail page — error state (QA-LOW-2, SO3-M-1)', () => {
  it.each([400, 403, 404])(
    'a %i project query shows the not-found state, not the skeleton',
    (status) => {
      projectQuery({ data: undefined, isLoading: false, error: httpError(status) })
      render(<Page />, { wrapper: I18nTestProvider })
      expect(screen.getByTestId('project-not-found')).toBeInTheDocument()
      expect(screen.queryByTestId('project-load-error')).toBeNull()
    },
  )

  it('a 500 with nothing cached shows the retryable load error, not the not-found state', () => {
    const refetch = vi.fn()
    projectQuery({
      data: undefined,
      isLoading: false,
      error: httpError(500),
      refetch,
    })
    render(<Page />, { wrapper: I18nTestProvider })
    expect(screen.queryByTestId('project-not-found')).toBeNull()
    const block = screen.getByTestId('project-load-error')
    expect(within(block).getByRole('heading', { level: 1 })).toBeInTheDocument()
    expect(block).toHaveTextContent('Не вдалося завантажити проєкт')
    expect(block).toHaveTextContent('Спробуйте ще раз трохи пізніше.')
    const button = screen.getByRole('button', { name: 'Повторити' })
    expect(button).toBeEnabled()
    fireEvent.click(button)
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('a network error (no response) with nothing cached is a load error too', () => {
    projectQuery({ data: undefined, isLoading: false, error: new AxiosError('Network Error') })
    render(<Page />, { wrapper: I18nTestProvider })
    expect(screen.queryByTestId('project-not-found')).toBeNull()
    expect(screen.getByTestId('project-load-error')).toBeInTheDocument()
  })

  it('a failed background refetch with the project cached keeps the page', () => {
    const refetch = vi.fn()
    projectQuery({ data: cachedProject, isLoading: false, error: httpError(500), refetch })
    render(<Page />, { wrapper: I18nTestProvider })
    expect(screen.getByTestId('projects-stale')).toHaveTextContent(
      'Не вдалося оновити проєкт. Показано дані, завантажені раніше.',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(refetch).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('project-body')).toBeInTheDocument()
    expect(screen.queryByTestId('project-not-found')).toBeNull()
    expect(screen.queryByTestId('project-load-error')).toBeNull()
  })

  it('a retry with nothing cached keeps the failure on the screen, its button busy', () => {
    // query-core resets `error` and `isLoading` when a fetch starts without data; the count stays.
    projectQuery({
      data: undefined,
      isLoading: true,
      isFetching: true,
      error: null,
      errorUpdateCount: 1,
    })
    render(<Page />, { wrapper: I18nTestProvider })
    expect(screen.getByRole('button', { name: 'Повторити' })).toHaveAttribute('aria-busy', 'true')
    expect(screen.queryByTestId('project-detail-skeleton')).toBeNull()
  })

  it('offline with nothing cached it says so and offers no retry', () => {
    online.value = false
    projectQuery({ data: undefined, isLoading: false, error: null })
    render(<Page />, { wrapper: I18nTestProvider })
    expect(screen.getByTestId('project-offline-empty')).toHaveTextContent(
      'Проєкт з’явиться, щойно з’єднання повернеться.',
    )
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('while the project loads the skeleton shows, not an error block', async () => {
    projectQuery({ data: undefined, isLoading: true, error: null })
    render(<Page />, { wrapper: I18nTestProvider })
    // The skeleton appears after the 180 ms route-pending delay (useRoutePending); first paint is an empty placeholder.
    expect(await screen.findByTestId('project-detail-skeleton')).toBeInTheDocument()
    expect(screen.queryByTestId('project-not-found')).toBeNull()
    expect(screen.queryByTestId('project-load-error')).toBeNull()
    expect(screen.getByRole('status', { name: 'Завантаження проєкту' })).toBeInTheDocument()
  })

  it('a skeleton already on screen holds its minimum time after the project arrives', async () => {
    projectQuery({ data: undefined, isLoading: true, error: null })
    render(<Page />, { wrapper: I18nTestProvider })
    expect(await screen.findByTestId('project-detail-skeleton')).toBeInTheDocument()
    projectQuery({ data: cachedProject, isLoading: false, error: null })
    act(() => answers.changed())
    expect(screen.getByTestId('project-detail-skeleton')).toBeInTheDocument()
    expect(screen.queryByTestId('project-body')).toBeNull()
    expect(await screen.findByTestId('project-body')).toBeInTheDocument()
  })
})

describe('project detail page — offline and account change', () => {
  it('offline with the project cached it stays, under a notice', () => {
    online.value = false
    projectQuery({ data: cachedProject, isLoading: false, error: null })
    render(<Page />, { wrapper: I18nTestProvider })
    expect(screen.getByTestId('projects-offline')).toHaveTextContent(
      'Немає з’єднання. Показано останні завантажені дані. Зміни зараз не збережуться.',
    )
    expect(screen.getByTestId('project-body')).toBeInTheDocument()
  })

  it('another account starts from the overview, not from the tab of the one before', () => {
    projectQuery({ data: cachedProject, isLoading: false, error: null })
    const { rerender } = render(<Page />, { wrapper: I18nTestProvider })
    fireEvent.click(screen.getByTestId('tab-members'))
    expect(screen.getByTestId('tab-members')).toHaveAttribute('aria-current', 'page')
    session.id = 'mgr-2'
    rerender(<Page />)
    expect(screen.getByTestId('tab-overview')).toHaveAttribute('aria-current', 'page')
  })
})

describe('project detail page — the share the approval banner calls current (CR-M-1)', () => {
  it('is the team share when the project has no override, not the senior default', () => {
    projectQuery({
      data: {
        ...cachedProject,
        seniorSharePercentOverride: null,
        seniorSharePercentDefault: 26,
        effectiveSeniorSharePercent: 35,
        effectiveSeniorShareSource: 'TEAM',
        pendingSeniorShare: { approverId: 'mgr-1', percent: 30, effectivePercentAfterApproval: 30 },
      },
      isLoading: false,
      error: null,
    })
    render(<Page />, { wrapper: I18nTestProvider })
    expect(screen.getByTestId('banner-current-percent')).toHaveTextContent(/^35$/)
  })
})

describe('project detail page, what outlives a dialog', () => {
  const lose = (viewer: string, project: string) =>
    act(async () => {
      await sendWrite(
        writeKey(viewer, project),
        () => Promise.reject(new Error('Network Error')),
        () => Promise.resolve(false),
      )
    })

  it('a write of this project without an answer is told above the page', async () => {
    projectQuery({ data: cachedProject, isLoading: false, error: null })
    render(<Page />, { wrapper: I18nTestProvider })
    expect(screen.queryByTestId('project-write-unanswered')).toBeNull()
    await lose('mgr-1', 'p-2')
    await lose('somebody', 'p-1')
    expect(screen.queryByTestId('project-write-unanswered')).toBeNull()
    await lose('mgr-1', 'p-1')
    expect(screen.getByTestId('project-write-unanswered')).toBeInTheDocument()
  })

  const PROPOSAL = { approverId: 'mgr-1', percent: 40, effectivePercentAfterApproval: 40 }
  it.each([
    ['another percent', { ...PROPOSAL, percent: 41 }, ''],
    ['another share after it', { ...PROPOSAL, effectivePercentAfterApproval: 41 }, ''],
    ['the same proposal', { ...PROPOSAL }, 'typed'],
  ])('%s: the typed reason belongs to its proposal', (_what, next, reason) => {
    const show = (pendingSeniorShare: object) =>
      projectQuery({
        data: { ...cachedProject, pendingSeniorShare },
        isLoading: false,
        error: null,
      })
    show(PROPOSAL)
    render(<Page />, { wrapper: I18nTestProvider })
    fireEvent.change(screen.getByTestId('banner-reason'), { target: { value: 'typed' } })
    show(next)
    act(() => answers.changed())
    expect(screen.getByTestId('banner-reason')).toHaveValue(reason)
  })
})
