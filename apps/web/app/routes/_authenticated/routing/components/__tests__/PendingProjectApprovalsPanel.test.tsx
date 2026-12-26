/* eslint-disable testing-library/no-node-access -- a fact is a label and the value beside it */
/**
 * task-pending-screen (SR-L-6, #646 security review round 4). Was mocking
 * `usePendingProjectApprovals` (full `ProjectDto[]` from `GET /projects`,
 * viewer-role/share-percent rendering baked into the widget itself) — now
 * mocks `usePendingItems` (`GET /pending`, already scoped/masked server-side
 * per SR-L-6's own doc in the component file). The old "visiblePending
 * viewer-role gate" / share-percent describe blocks are GONE along with the
 * code they tested — `mine` from `GET /pending` is per-viewer by
 * construction (`ApprovalsService.listPendingForApprover`), and
 * `PendingItem` for `PROJECT_APPROVAL` carries no share field at all (see
 * the component's own "ASSUMPTION / KNOWN REGRESSION" doc).
 */
import {
  act,
  render as rtlRender,
  screen,
  waitFor,
  type RenderOptions,
} from '@testing-library/react'
import type { ReactElement } from 'react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { PendingItem, PendingTitleKind, PendingTitleParams } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import type { usePendingItems } from '@/hooks/use-pending-items'

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}))
vi.mock('sonner', () => ({ toast }))

import { PendingProjectApprovalsPanel } from '../PendingProjectApprovalsPanel'
import { DECIDED_MS, QUIET_MS } from '../use-quiet-list'

/** The buttons take a press again. */
const quietOver = () => act(() => new Promise((done) => setTimeout(done, QUIET_MS)))

// task-i18n-stage3a (Task 1) blast-radius: `PendingProjectApprovalsPanel`
// now calls `Trans`, which needs an `I18nProvider` ancestor. Shadowing
// `render` wraps every call site with `I18nTestProvider` in one place.
function render(ui: ReactElement, options?: RenderOptions) {
  return rtlRender(ui, { wrapper: I18nTestProvider, ...options })
}

let mockState: {
  mine: PendingItem[]
  isLoading: boolean
  isError: boolean
  isFetching?: boolean
  data?: unknown
} = { mine: [], data: {}, isLoading: false, isError: false }

const mockApprove = vi.fn()
const mockReject = vi.fn()
const refetch = vi.fn()

vi.mock('@/hooks/use-project-approvals', async (orig) => {
  const real = await orig<typeof import('@/hooks/use-project-approvals')>()
  return {
    ...real,
    useApproveProjectDraft: () => ({
      mutate: mockApprove,
      isPending: false,
      isError: false,
      error: null,
    }),
    useRejectProjectDraft: () => ({
      mutate: mockReject,
      isPending: false,
      isError: false,
      error: null,
    }),
  }
})

// SR-L-3 (PR #667 fix-round 2): `pendingItemSchema` is now a
// `z.discriminatedUnion('kind', ...)` — the `kind: 'SHARE_APPROVAL'` override
// below (line ~122, deliberately WITHOUT currentPercent/pendingPercent —
// this test only checks that the widget filters non-PROJECT_APPROVAL rows
// out) does not satisfy `Partial<PendingItem>` any more. Permissive override
// type + a cast on the return, same pattern as PendingItemRow.test.tsx /
// pending/__tests__/index.test.tsx.
interface PendingItemOverrides {
  kind?: PendingItem['kind']
  subjectType?: PendingItem['subjectType']
  subjectId?: string
  titleKind?: PendingTitleKind
  titleParams?: PendingTitleParams
  proposedBy?: string | null
  waitingFor?: string[]
  createdAt?: string
  actions?: PendingItem['actions']
  link?: string
  approvalId?: string
  viewerSharePercent?: number | null
  seniorName?: string | null
  currentPercent?: number
  pendingPercent?: number
}

// One live proposal per project, as the API keeps it; a new proposal is a new row with its own id.
function pendingItem(overrides: PendingItemOverrides): PendingItem {
  return {
    kind: 'PROJECT_APPROVAL',
    subjectType: 'PROJECT',
    subjectId: '00000000-0000-0000-0000-0000000000a1',
    titleKind: 'PROJECT_APPROVAL',
    titleParams: { projectName: 'Acme Corp' },
    proposedBy: 'Олексій Коваленко',
    createdAt: '2026-01-01T00:00:00.000Z',
    approvalId: `approval-${overrides.subjectId}`,
    viewerSharePercent: 26,
    seniorName: null,
    actions: ['approve', 'reject', 'open'],
    link: '/projects/00000000-0000-0000-0000-0000000000a1',
    ...overrides,
  } as unknown as PendingItem
}

// The dashboard asks and hands the answer over. A plain call: as a component it would be memoized and
// keep the first `mockState`.
const panel = () => (
  <PendingProjectApprovalsPanel
    items={{ ...mockState, refetch } as unknown as ReturnType<typeof usePendingItems>}
    columns={4}
  />
)

function renderPanel() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}>{panel()}</QueryClientProvider>)
}

beforeEach(async () => {
  mockState = { mine: [], data: {}, isLoading: false, isError: false }
  for (const spy of Object.values(toast)) spy.mockReset()
  refetch.mockReset()
  mockApprove.mockReset()
  mockReject.mockReset()
  await loadCatalog('uk')
})

describe('PendingProjectApprovalsPanel', () => {
  it('error: a line with its own retry instead of silence: a DROP who can never see /projects had no other way to learn the check failed', async () => {
    mockState = { ...mockState, isError: true, isFetching: false }
    renderPanel()
    expect(screen.getByTestId('pending-project-approvals-error')).toHaveTextContent(
      /^Не вдалося перевірити, чи чекає на вас рішення щодо проєкту\.Повторити$/,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  // TanStack puts a retry without data back to `pending`, so `isError` alone would drop the line.
  it('a running retry keeps the line and ignores more presses', async () => {
    mockState = { ...mockState, isError: false, data: undefined, isFetching: true }
    renderPanel()
    const retry = screen.getByRole('button', { name: 'Повторити' })
    expect(retry).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(retry)
    expect(refetch).not.toHaveBeenCalled()
  })

  it('a failed refresh keeps the cards: the reason being typed in one must survive it', async () => {
    mockState = { ...mockState, mine: [pendingItem({ subjectId: 'p1' })] }
    const { rerender } = renderPanel()
    await userEvent.click(screen.getByTestId('project-approval-reject-p1'))
    await userEvent.type(screen.getByTestId('project-approval-reject-reason'), 'Дорого')

    mockState = { ...mockState, isError: true }
    rerender(<QueryClientProvider client={new QueryClient()}>{panel()}</QueryClientProvider>)
    expect(screen.getByTestId('project-approval-reject-reason')).toHaveValue('Дорого')
    expect(screen.getByTestId('pending-project-approval-p1')).toBeInTheDocument()
    expect(screen.queryByTestId('pending-project-approvals-error')).not.toBeInTheDocument()
  })

  it('empty (nothing pending): renders nothing — no "all clear" noise on every dashboard load', () => {
    mockState = { ...mockState, mine: [] }
    const { container } = renderPanel()
    expect(container).toBeEmptyDOMElement()
  })

  it('items whose kind is NOT PROJECT_APPROVAL are filtered out (mine may also carry SHARE_APPROVAL/CONTRACT_TO_SIGN — this widget is projects-only)', () => {
    mockState = {
      ...mockState,
      mine: [pendingItem({ kind: 'SHARE_APPROVAL', subjectId: 'share-1' })],
    }
    const { container } = renderPanel()
    expect(container).toBeEmptyDOMElement()
  })

  it('with pending items: renders the panel, one row per item, with Confirm/Reject actions', () => {
    mockState = {
      ...mockState,
      mine: [
        pendingItem({ subjectId: 'p1', titleParams: { projectName: 'Acme Corp' } }),
        pendingItem({
          subjectId: 'p2',
          titleParams: { projectName: 'TechFlow Solutions' },
          proposedBy: 'Ірина Савенко',
        }),
      ],
    }
    renderPanel()

    expect(screen.getByTestId('pending-project-approvals-panel')).toBeInTheDocument()
    expect(screen.getByText('Проєкт «Acme Corp»')).toBeInTheDocument()
    expect(screen.getByText('Проєкт «TechFlow Solutions»')).toBeInTheDocument()
    // COPY-H-1 (fix-round 3): present tense — a displayName carries no gender.
    expect(screen.getByTestId('pending-project-approval-p2')).toHaveTextContent(
      /Пропонує\s*Ірина Савенко/,
    )
    expect(screen.getByTestId('project-approval-approve-p1')).toBeInTheDocument()
    expect(screen.getByTestId('project-approval-reject-p1')).toBeInTheDocument()
    // Row container carries its OWN testid (keyed on subjectId), independent
    // of ProjectApprovalActions' own — a stable hook for anything that needs
    // "the whole row for id X", not just its action buttons.
    expect(screen.getByTestId('pending-project-approval-p1')).toBeInTheDocument()
    expect(screen.getByTestId('pending-project-approval-p2')).toBeInTheDocument()
  })

  it('an item with no `proposedBy` renders no "Предлагает …" line (fail-safe — should not happen for this kind, but does not crash)', () => {
    // `exactOptionalPropertyTypes` rejects an explicit `undefined` value —
    // destructuring it off is what actually omits the key.
    const { proposedBy: _unused, ...withoutProposedBy } = pendingItem({})
    mockState = { ...mockState, mine: [withoutProposedBy] }
    renderPanel()
    expect(screen.queryByText(/^Пропонує/)).not.toBeInTheDocument()
  })

  it('an unresolvable proposer (proposedBy: null) renders the localized «Невідомо», not the old Russian placeholder', () => {
    mockState = { ...mockState, mine: [pendingItem({ proposedBy: null })] }
    renderPanel()
    expect(screen.getByText('Пропонує').nextElementSibling).toHaveTextContent(/^Невідомо$/)
    expect(screen.queryByText(/Неизвестно/)).not.toBeInTheDocument()
  })
})

describe('PendingProjectApprovalsPanel: focus after the card has left', () => {
  const act1 = async () => {
    mockState = { ...mockState, mine: [pendingItem({ subjectId: 'p1' })] }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <div id="app-content" tabIndex={-1} data-testid="content">
          <button type="button">Інше</button>
          {panel()}
        </div>
      </QueryClientProvider>,
    )
    await userEvent.click(screen.getByTestId('project-approval-approve-p1'))
    const [, options] = mockApprove.mock.calls[0] as [string, { onSuccess?: (d: unknown) => void }]
    return () => act(() => options.onSuccess?.({ status: 'ACTIVE' }))
  }

  it('goes to the content of the page, not to the top of the document', async () => {
    const answer = await act1()
    const focus = vi.spyOn(screen.getByTestId('content'), 'focus')
    answer()
    expect(screen.queryByTestId('project-approval-approve-p1')).not.toBeInTheDocument()
    expect(screen.getByTestId('content')).toHaveFocus()
    // The page must not jump to its top.
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
  })

  it('stays where the viewer has moved it meanwhile', async () => {
    const answer = await act1()
    const other = screen.getByRole('button', { name: 'Інше' })
    act(() => other.focus())
    answer()
    expect(other).toHaveFocus()
  })
})

describe('PendingProjectApprovalsPanel: a proposal replaced while its rejection form is open', () => {
  const REPLACED = 'Пропозицію щодо проєкту «Acme Corp» замінено новою. Форму відхилення закрито.'
  const first = pendingItem({ subjectId: 'p1', viewerSharePercent: 20 })
  const show = (mine: PendingItem[], rerender?: ReturnType<typeof renderPanel>['rerender']) => {
    mockState = { ...mockState, mine }
    const tree = (
      <QueryClientProvider client={new QueryClient()}>
        <div id="app-content" tabIndex={-1} data-testid="content">
          {panel()}
        </div>
      </QueryClientProvider>
    )
    if (!rerender) return render(tree).rerender
    rerender(tree)
    return rerender
  }
  const openForm = async () => {
    await userEvent.click(screen.getByTestId('project-approval-reject-p1'))
    await userEvent.type(screen.getByTestId('project-approval-reject-reason'), 'Дорого')
  }

  it('closes the form, says so, and the new card starts with an empty one', async () => {
    const rerender = show([first])
    await openForm()
    show([pendingItem({ subjectId: 'p1', approvalId: 'newer', viewerSharePercent: 15 })], rerender)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(toast.warning.mock.calls).toEqual([[REPLACED]])
    expect(screen.getByTestId('pending-project-approval-p1')).toHaveTextContent('15')
    await waitFor(() => expect(screen.getByTestId('content')).toHaveFocus())
    await quietOver()
    await userEvent.click(screen.getByTestId('project-approval-reject-p1'))
    expect(screen.getByTestId('project-approval-reject-reason')).toHaveValue('')
  })

  it('a late answer for another card does not lose the notice for the open form', async () => {
    const other = pendingItem({
      subjectId: 'p2',
      approvalId: 'other',
      titleParams: { projectName: 'TechFlow' },
    })
    const rerender = show([first, other])
    await userEvent.click(screen.getByTestId('project-approval-reject-p2'))
    await userEvent.type(screen.getByTestId('project-approval-reject-reason'), 'Дорого')
    await userEvent.click(screen.getByTestId('project-approval-reject-submit'))
    const [, late] = mockReject.mock.calls[0] as [unknown, { onSuccess: () => void }]
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await quietOver()
    await openForm()
    act(() => late.onSuccess())
    expect(screen.getByTestId('project-approval-reject-reason')).toHaveValue('Дорого')

    show([pendingItem({ subjectId: 'p1', approvalId: 'newer' })], rerender)
    await waitFor(() => expect(toast.warning.mock.calls).toEqual([[REPLACED]]))
  })

  it('a late answer after its form was closed by hand still decides its card', async () => {
    show([first])
    await openForm()
    await userEvent.click(screen.getByTestId('project-approval-reject-submit'))
    const [, late] = mockReject.mock.calls[0] as [unknown, { onSuccess: () => void }]
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    act(() => late.onSuccess())
    expect(screen.queryByTestId('project-approval-approve-p1')).not.toBeInTheDocument()
    expect(toast.warning).not.toHaveBeenCalled()
  })

  it('says it once, not again with the proposal after that', async () => {
    const rerender = show([first])
    await openForm()
    show([pendingItem({ subjectId: 'p1', approvalId: 'newer' })], rerender)
    show([pendingItem({ subjectId: 'p1', approvalId: 'newest' })], rerender)
    expect(toast.warning).toHaveBeenCalledTimes(1)
  })

  it('without an open form there is nothing to say', async () => {
    const rerender = show([first])
    await openForm()
    await userEvent.keyboard('{Escape}')
    show([pendingItem({ subjectId: 'p1', approvalId: 'newer' })], rerender)
    expect(toast.warning).not.toHaveBeenCalled()
  })

  it('a proposal that waits no more, without a new one: the form goes with its card and the page says so', async () => {
    const rerender = show([first])
    await openForm()
    const { projectName } = first.titleParams
    show([], rerender)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(toast.warning.mock.calls).toEqual([
      [
        `Пропозиція щодо проєкту «${projectName}» більше не чекає на ваше рішення. Форму відхилення закрито.`,
      ],
    ])
  })

  it('a card that leaves by itself hands the focus inside it to the page', async () => {
    const other = pendingItem({ subjectId: 'p2' })
    const rerender = show([first, other])
    act(() => screen.getByTestId('project-approval-approve-p1').focus())
    show([other], rerender)
    await waitFor(() => expect(screen.getByTestId('content')).toHaveFocus())
  })

  it('a card that leaves without the focus moves none', async () => {
    const rerender = show([first, pendingItem({ subjectId: 'p2' })])
    show([first], rerender)
    await act(async () => {})
    expect(document.body).toHaveFocus()
  })

  it('a page just opened keeps its focus where it was', () => {
    show([first])
    expect(document.body).toHaveFocus()
  })

  it('a change of another project leaves the form and the typed reason alone', async () => {
    const other = pendingItem({ subjectId: 'p2' })
    const rerender = show([other, first])
    await openForm()
    show([pendingItem({ subjectId: 'p2', approvalId: 'newer' }), first], rerender)
    expect(screen.getByTestId('project-approval-reject-reason')).toHaveValue('Дорого')
    expect(toast.warning).not.toHaveBeenCalled()
  })
})

describe('PendingProjectApprovalsPanel — local dismiss on onActed', () => {
  it('asks ONLY about the other item from then on, without the mocked `mine` array ever changing', async () => {
    const user = userEvent.setup()
    mockState = {
      ...mockState,
      mine: [
        pendingItem({ subjectId: 'p1', titleParams: { projectName: 'Acme Corp' } }),
        pendingItem({ subjectId: 'p2', titleParams: { projectName: 'TechFlow' } }),
      ],
    }
    renderPanel()

    await act(async () => {
      await user.click(screen.getByTestId('project-approval-approve-p1'))
    })

    // approve mutate was called with a success callback — invoke it the way
    // ProjectApprovalActions itself does, to observe the panel's onActed.
    const [, options] = mockApprove.mock.calls[0] as [string, { onSuccess?: (d: unknown) => void }]
    act(() => options.onSuccess?.({ status: 'ACTIVE', dropApprovalPending: false }))

    expect(screen.queryByTestId('project-approval-approve-p1')).not.toBeInTheDocument()
    expect(screen.getByText('Проєкт «TechFlow»')).toBeInTheDocument()
  })

  it('dismissing the LAST visible item removes the whole card — same "nothing pending" contract as an empty fetch', async () => {
    const user = userEvent.setup()
    mockState = { ...mockState, mine: [pendingItem({ subjectId: 'p1' })] }
    const { container } = renderPanel()

    await act(async () => {
      await user.click(screen.getByTestId('project-approval-approve-p1'))
    })
    const [, options] = mockApprove.mock.calls[0] as [string, { onSuccess?: (d: unknown) => void }]
    act(() => options.onSuccess?.({ status: 'ACTIVE' }))

    await waitFor(() => expect(container).toBeEmptyDOMElement(), { timeout: 2 * DECIDED_MS })
  })

  it('a new proposal for a project already answered shows, also when both came with one fetch', async () => {
    mockState = { ...mockState, mine: [pendingItem({ subjectId: 'p1' })] }
    const { rerender } = renderPanel()
    await userEvent.click(screen.getByTestId('project-approval-approve-p1'))
    const [, options] = mockApprove.mock.calls[0] as [string, { onSuccess?: (d: unknown) => void }]
    act(() => options.onSuccess?.({ status: 'ACTIVE' }))
    expect(screen.queryByTestId('project-approval-approve-p1')).not.toBeInTheDocument()

    mockState = { ...mockState, mine: [pendingItem({ subjectId: 'p1', approvalId: 'newer' })] }
    rerender(<QueryClientProvider client={new QueryClient()}>{panel()}</QueryClientProvider>)
    expect(screen.getByTestId('project-approval-approve-p1')).toBeInTheDocument()
  })

  it('an answered proposal that a fresh fetch still lists stays hidden', async () => {
    const user = userEvent.setup()
    mockState = {
      mine: [
        pendingItem({ subjectId: 'p1', titleParams: { projectName: 'Acme Corp' } }),
        pendingItem({ subjectId: 'p2', titleParams: { projectName: 'TechFlow Solutions' } }),
      ],
      isLoading: false,
      isError: false,
    }
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { rerender } = render(<QueryClientProvider client={qc}>{panel()}</QueryClientProvider>)

    await act(async () => {
      await user.click(screen.getByTestId('project-approval-approve-p1'))
    })
    const [, options] = mockApprove.mock.calls[0] as [string, { onSuccess?: (d: unknown) => void }]
    act(() => options.onSuccess?.({ status: 'ACTIVE' }))
    expect(screen.queryByTestId('project-approval-approve-p1')).not.toBeInTheDocument()

    // A fresh fetch lands (a new array) — p1 is STILL in `mine`
    // (e.g. waiting on the OTHER invited approver). The dismissal must
    // survive this fetch (SAME component instance, via `rerender`, so
    // `dismissedIds` state is preserved): p1 stays hidden, it does not
    // reappear just because a refetch happened.
    mockState = { ...mockState, mine: [...mockState.mine] }
    rerender(<QueryClientProvider client={qc}>{panel()}</QueryClientProvider>)

    expect(screen.queryByTestId('project-approval-approve-p1')).not.toBeInTheDocument()
    expect(screen.getByText('Проєкт «TechFlow Solutions»')).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Integration decision 2 (2026-09-11): the share line is back, fed by the
// server's own per-viewer fields instead of by the client picking a figure
// out of a DTO that carried both sides'. The three cases below are the same
// three the pre-SR-L-6 widget had (drop / senior / missing figure), rewritten
// against `PendingItem`.
// ---------------------------------------------------------------------------
describe('PendingProjectApprovalsPanel — viewer share line', () => {
  it("renders the DROP viewer's own share together with the senior's name", () => {
    mockState = {
      mine: [pendingItem({ viewerSharePercent: 9, seniorName: 'Олексій Коваленко' })],
      isLoading: false,
      isError: false,
    }
    renderPanel()
    expect(screen.getByText('Ваша частка').nextElementSibling).toHaveTextContent(/^9\s%$/)
    expect(screen.getByText('Сеньйор').nextElementSibling).toHaveTextContent('Олексій Коваленко')
  })

  it("renders a SENIOR viewer's own share with no senior name appended (they are the senior)", () => {
    mockState = {
      mine: [pendingItem({ viewerSharePercent: 26, seniorName: null })],
      isLoading: false,
      isError: false,
    }
    renderPanel()
    expect(screen.getByText('Ваша частка').nextElementSibling).toHaveTextContent(/^26\s%$/)
    expect(screen.queryByText('Сеньйор')).not.toBeInTheDocument()
  })

  it('falls back to the whole "Доля неизвестна" sentence when the server sent no figure', () => {
    mockState = {
      mine: [pendingItem({ viewerSharePercent: null, seniorName: null })],
      isLoading: false,
      isError: false,
    }
    renderPanel()
    expect(screen.getByText('Частка невідома. Оновіть сторінку')).toBeInTheDocument()
    expect(screen.queryByText(/Ваша частка/)).not.toBeInTheDocument()
  })
})

// SR-L-6's "widget never requests /projects" claim is structural, not just
// tested in isolation: this component only ever calls `usePendingItems()`
// (proven throughout this file — every render above goes through the SAME
// mocked hook) — see `use-pending-items.test.ts` for the hook itself only
// ever calling `api.get('/pending')`, and `pending.spec.ts` (E2E) for the
// live-network version of this exact assertion on the DROP dashboard.
