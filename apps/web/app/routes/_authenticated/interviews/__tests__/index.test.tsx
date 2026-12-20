/**
 * task-hide-job-sourcing-button — fix-round 2 (CI mutation gate). The gate
 * instruments `JOB_SOURCING_ENTRY_ENABLED` (the constant itself) plus the two
 * `JOB_SOURCING_ENTRY_ENABLED && …` guards it feeds — a `false → true`
 * mutant on the constant and a `&& → ||` mutant on each guard — and found
 * NO test in the whole repo that imports this page, so all five mutants came
 * back `NoCoverage` (`mutation-gate-runbook.md`: a nonzero mutant count with
 * zero related tests is a real gap, not the honest "0 mutants = PASS" case).
 *
 * This file renders the REAL `InterviewsPage` (via `Route.options.component`,
 * the pattern `login-as.spec.tsx`/`pending/__tests__/index.test.tsx` already
 * use for a route whose component isn't exported by name) under an ADMIN
 * viewer (`canCreate === true`, so the gate is the ONLY reason the button
 * could be hidden) and asserts the entry point is gone while its sibling
 * «Нова співбесіда» button — gated by `canCreate` alone, no
 * `JOB_SOURCING_ENTRY_ENABLED` — still renders. That is exactly what kills
 * `false → true` (the button would reappear) and both `&& → ||` mutants (a
 * `||` on either guard renders unconditionally, independent of `canCreate`/
 * `jobSourcingOpen`).
 *
 * `@tanstack/react-router` is mocked wholesale (not the "capture + delegate"
 * pattern the two precedents use) because this page calls `Route.useSearch()`
 * unconditionally at the top of the component — the real generated hook
 * expects a live router match context this test never builds. A hand-rolled
 * `createFileRoute` stub sidesteps that: it still exposes `.options.component`
 * (all this file needs) and a `.useSearch()` that returns the page's actual
 * default search state instead of throwing.
 *
 * Heavy board children (`KanbanColumn`, the remaining dialogs) are replaced with
 * lightweight stubs — this test is about the toolbar, not the kanban board or any
 * one dialog's own behaviour (each has its own test file where one exists). The
 * job-sourcing dialog has no stub any more: task-sources-07c deleted the component,
 * so what is asserted here is the absence of its entry point, per role.
 */
import { act, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { DndContextProps, DragEndEvent } from '@dnd-kit/core'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { expectRoutePendingPhases } from '@/test/route-pending'

const mockNavigate = vi.fn()

vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  return {
    ...real,
    useNavigate: () => mockNavigate,
    Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
    // Hand-rolled — NOT the real generated route object. The real
    // `createFileRoute(path)(options).useSearch()` needs an active router
    // match this test never mounts; this stub keeps `.options.component`
    // (what every caller of `Route` in this file actually needs) and
    // answers `useSearch()` with the page's own validated default instead.
    createFileRoute: (_path: string) => (options: Record<string, unknown>) => ({
      options,
      useSearch: () => ({ seniorId: undefined }),
    }),
  }
})

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

// The real context, with the page's own drop handler kept for a direct call:
// jsdom has no layout, so a pointer drag cannot reach a column here.
const dnd = vi.hoisted(() => ({ drop: undefined as ((event: DragEndEvent) => void) | undefined }))
vi.mock('@dnd-kit/core', async (orig) => {
  const real = await orig<typeof import('@dnd-kit/core')>()
  return {
    ...real,
    DndContext: (props: DndContextProps) => {
      dnd.drop = props.onDragEnd
      return <real.DndContext {...props} />
    },
  }
})

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn(), patch: vi.fn(), post: vi.fn() },
}))

vi.mock('@/context/auth', () => ({
  useAuth: vi.fn(),
}))

vi.mock('@/hooks/use-active-team', () => ({
  useActiveTeam: () => ({ team: null, isTeamless: false, isLoading: false }),
}))

vi.mock('../components/KanbanColumn', () => ({
  KanbanColumn: () => <div data-testid="kanban-column-stub" />,
  InterviewCardStatic: () => null,
}))

vi.mock('../components/InterviewDetailSheet', () => ({
  InterviewDetailSheet: () => <div data-testid="interview-detail-sheet-stub" />,
}))

vi.mock('../components/CreateInterviewDialog', () => ({
  CreateInterviewDialog: () => <div data-testid="create-interview-dialog-stub" />,
}))

vi.mock('../components/CreateProjectFromHiredDialog', () => ({
  CreateProjectFromHiredDialog: () => <div data-testid="create-project-from-hired-dialog-stub" />,
}))

vi.mock('@/components/users/RejoinTeamDialog', () => ({
  RejoinTeamDialog: () => <div data-testid="rejoin-team-dialog-stub" />,
}))

import { toast } from 'sonner'
import { api } from '@/lib/axios'
import { useAuth } from '@/context/auth'
import { Route } from '../index'

// `createFileRoute(path)(opts)` (our mock above, same shape as the real one
// for this purpose) exposes the component at `Route.options.component` —
// `InterviewsPage` itself isn't exported by name from `../index`.
const InterviewsPage = Route.options.component as React.ComponentType

function renderPage() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={qc}>
      <InterviewsPage />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

beforeEach(async () => {
  vi.clearAllMocks()
  await loadCatalog('uk')
  vi.mocked(api.get).mockResolvedValue({ data: [] })
  vi.mocked(useAuth).mockReturnValue({
    user: { id: 'admin-uuid-1', role: 'ADMIN' },
    isLoading: false,
  } as ReturnType<typeof useAuth>)
})

describe('/interviews — the job-sourcing entry point is gone (task-sources-07c)', () => {
  it('does not render the «Підбір вакансій» button for an ADMIN viewer (canCreate=true)', async () => {
    renderPage()

    expect(await screen.findByTestId('interviews-page')).toBeInTheDocument()
    expect(screen.queryByTestId('open-job-sourcing')).not.toBeInTheDocument()
    expect(screen.queryByText('Підбір вакансій')).not.toBeInTheDocument()
  })

  it('still renders «Нова співбесіда» — the gate does not take its sibling button down with it', async () => {
    renderPage()

    await screen.findByTestId('interviews-page')
    expect(screen.getByText('Нова співбесіда')).toBeInTheDocument()
  })

  it('shows the unmatched-recordings entry point to ADMIN users', async () => {
    renderPage()

    await screen.findByTestId('interviews-page')
    expect(screen.getByText('Неприв’язані записи')).toBeInTheDocument()
  })

  it('does not expose the unmatched-recordings entry point to non-admin users', async () => {
    vi.mocked(useAuth).mockReturnValue({
      user: { id: 'senior-uuid-1', role: 'SENIOR' },
      isLoading: false,
    } as ReturnType<typeof useAuth>)

    renderPage()

    await screen.findByTestId('interviews-page')
    expect(screen.queryByText('Неприв’язані записи')).not.toBeInTheDocument()
  })

  // task-sources-07c AC3/AC5: the entry point is deleted for EVERY role, not hidden
  // behind a flag for some of them. ADMIN is covered above (it had the widest
  // `canCreate`); these two are the roles that could still reach the board.
  it.each(['SENIOR', 'HR'] as const)(
    'does not render the «Підбір вакансій» button for a %s viewer either',
    async (role) => {
      vi.mocked(useAuth).mockReturnValue({
        user: { id: 'user-uuid-1', role },
        isLoading: false,
      } as ReturnType<typeof useAuth>)

      renderPage()

      await screen.findByTestId('interviews-page')
      expect(screen.queryByTestId('open-job-sourcing')).not.toBeInTheDocument()
      expect(screen.queryByText('Підбір вакансій')).not.toBeInTheDocument()
      // the board itself still works for them — the removal took nothing else down
      expect(screen.getByText('Нова співбесіда')).toBeInTheDocument()
    },
  )
})

// PR #1526 (ACCOUNTANT removal): the page guard admits exactly ADMIN, SENIOR,
// JUNIOR and HR; DROP (and the retired ACCOUNTANT) are redirected away.
describe('/interviews — loading and first paint', () => {
  it('shows no skeleton before the pending delay, then the skeleton while interviews load', async () => {
    // A SENIOR's board query starts at once (an ADMIN's waits for the seniors list).
    vi.mocked(useAuth).mockReturnValue({
      user: { id: 'senior-uuid-1', role: 'SENIOR' },
      isLoading: false,
    } as ReturnType<typeof useAuth>)
    vi.mocked(api.get).mockReturnValue(new Promise(() => {}))
    renderPage()
    await expectRoutePendingPhases()
    expect(screen.queryByTestId('kanban-column-stub')).toBeNull()
  })

  it('paints the header and the kanban board at full opacity, with no entrance fade', async () => {
    renderPage()
    const columns = await screen.findAllByTestId('kanban-column-stub')
    for (const column of columns) expect(column.parentElement?.style.opacity).toBe('1')
    expect(columns.at(0)?.parentElement?.parentElement?.style.opacity).toBe('1')
    // The header bar: the «Нова співбесіда» button sits in its single row.
    const create = screen.getByRole('button', { name: /Нова співбесіда/ })
    expect(create.parentElement?.parentElement?.style.opacity).toBe('1')
  })
})

describe('/interviews — route guard', () => {
  it.each(['ADMIN', 'SENIOR', 'JUNIOR', 'HR'] as const)('%s is admitted (no redirect)', (role) => {
    vi.mocked(useAuth).mockReturnValue({
      user: { id: 'user-uuid-1', role },
      isLoading: false,
    } as ReturnType<typeof useAuth>)
    renderPage()
    expect(mockNavigate).not.toHaveBeenCalled()
  })

  it.each(['DROP', 'ACCOUNTANT'] as const)('%s is redirected away', (role) => {
    vi.mocked(useAuth).mockReturnValue({
      user: { id: 'user-uuid-1', role },
      isLoading: false,
    } as ReturnType<typeof useAuth>)
    renderPage()
    expect(mockNavigate).toHaveBeenCalledWith(expect.objectContaining({ replace: true }))
  })
})

describe('/interviews — a failed drag', () => {
  it('reloads the board and shows the localized text of the code', async () => {
    const interviews = [{ id: 'i-1', seniorId: 's-1', stage: 'SUBMITTED', position: 0 }]
    vi.mocked(api.get).mockImplementation((url: string) =>
      Promise.resolve({
        data: url === '/interviews/seniors' ? [{ id: 's-1', displayName: 'Anna' }] : interviews,
      }),
    )
    vi.mocked(api.patch).mockRejectedValueOnce({
      response: {
        status: 404,
        data: { statusCode: 404, code: 'INTERVIEW_NOT_FOUND', message: 'x' },
      },
    })
    renderPage()
    const boardLoads = () =>
      vi.mocked(api.get).mock.calls.filter(([url]) => url === '/interviews?seniorId=s-1').length
    await waitFor(() => expect(boardLoads()).toBe(1))
    await waitFor(() => expect(dnd.drop).toBeDefined())
    await act(async () => {
      dnd.drop?.({ active: { id: 'i-1' }, over: { id: 'REJECTED' } } as unknown as DragEndEvent)
    })
    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith('/interviews/i-1/move', {
        stage: 'REJECTED',
        position: 0,
      }),
    )
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Співбесіду не знайдено. Оновіть сторінку.'),
    )
    expect(toast.error).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(boardLoads()).toBe(2))
  })
})
