/**
 * QA-LOW-2: a refused (403) or missing (404) project ended in an endless skeleton. The page now
 * shows `ProjectNotFound` once the project query fails, and keeps the skeleton while it loads.
 * SO3-M-1: only 403/404 mean "not found"; any other failure keeps cached data, or shows a
 * retryable load error when nothing is cached.
 * SO4-L-3: a 400 (malformed id, ParseUUIDPipe) can never load, so it is "not found" too.
 * SO4-L-1: while a retry is in flight the retry button is disabled.
 */
import type { ReactNode } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { AxiosError, type AxiosResponse } from 'axios'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const useQueryMock = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (opts: Record<string, unknown>) => ({
    ...opts,
    useParams: () => ({ projectId: 'p-1' }),
  }),
  Link: ({ children, to }: { children?: ReactNode; to?: string }) => (
    <a href={to ?? '#'}>{children}</a>
  ),
}))

vi.mock('@tanstack/react-query', () => ({
  useQuery: (opts: { queryKey: unknown[] }) => useQueryMock(opts),
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'mgr-1', role: 'MANAGER' } }),
}))

vi.mock('@/hooks/use-role-guard', () => ({
  useRoleGuard: () => ({ denied: false }),
}))

// Page children are stubbed: these tests are about which state the page picks, not the body.
vi.mock('../ProjectHero', () => ({ ProjectHero: () => <div data-testid="project-body" /> }))
vi.mock('../ProjectOverviewTab', () => ({ ProjectOverviewTab: () => null }))
vi.mock('../ProjectTransactions', () => ({ ProjectTransactions: () => null }))
vi.mock('../ProjectTeamCards', () => ({ ProjectEffectiveTeamCard: () => null }))
vi.mock('../ProjectApprovalBanners', () => ({ PendingShareApprovalBanner: () => null }))
vi.mock('../ProjectEditDialog', () => ({ ProjectEditDialog: () => null }))
vi.mock('../ProjectMemberDialogs', () => ({ ProjectMemberDialogs: () => null }))
vi.mock('../ProjectDropDialogs', () => ({ ProjectDropDialogs: () => null }))
vi.mock('../ProjectUnarchive', () => ({ ProjectCascadeUnarchiveModal: () => null }))
vi.mock('@/components/archive/ArchiveConfirmDialog', () => ({ ArchiveConfirmDialog: () => null }))

import { Route } from '../$projectId'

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
  useQueryMock.mockReset()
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
      error: httpError(500, 'Сервер не відповідає'),
      refetch,
    })
    render(<Page />, { wrapper: I18nTestProvider })
    expect(screen.queryByTestId('project-not-found')).toBeNull()
    const block = screen.getByTestId('project-load-error')
    expect(block).toHaveTextContent('Не вдалося завантажити проєкт')
    expect(block).toHaveTextContent('Сервер не відповідає')
    const button = screen.getByRole('button', { name: 'Спробувати ще раз' })
    expect(button).toBeEnabled()
    fireEvent.click(button)
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('while a retry is in flight the retry button is disabled and busy', () => {
    const refetch = vi.fn()
    projectQuery({
      data: undefined,
      isLoading: false,
      isFetching: true,
      error: httpError(500, 'Сервер не відповідає'),
      refetch,
    })
    render(<Page />, { wrapper: I18nTestProvider })
    const button = screen.getByRole('button', { name: 'Спробувати ще раз' })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('aria-busy', 'true')
    fireEvent.click(button)
    expect(refetch).not.toHaveBeenCalled()
  })

  it('a network error (no response) with nothing cached is a load error too', () => {
    projectQuery({ data: undefined, isLoading: false, error: new AxiosError('Network Error') })
    render(<Page />, { wrapper: I18nTestProvider })
    expect(screen.queryByTestId('project-not-found')).toBeNull()
    expect(screen.getByTestId('project-load-error')).toBeInTheDocument()
  })

  it('a failed background refetch with the project cached keeps the page', () => {
    projectQuery({ data: cachedProject, isLoading: false, error: httpError(500) })
    render(<Page />, { wrapper: I18nTestProvider })
    expect(screen.getByTestId('project-body')).toBeInTheDocument()
    expect(screen.queryByTestId('project-not-found')).toBeNull()
    expect(screen.queryByTestId('project-load-error')).toBeNull()
  })

  it('while the project loads, the skeleton stays and the not-found state is absent', () => {
    projectQuery({ data: undefined, isLoading: true, error: null })
    render(<Page />, { wrapper: I18nTestProvider })
    expect(screen.queryByTestId('project-not-found')).toBeNull()
  })
})
