/**
 * The /interviews page (interviews redesign, stage B): the toolbar per role, the one board query,
 * the layout per device class, drag and the drop slot, and both hire paths (D2).
 *
 * The REAL `InterviewsPage` is rendered via `Route.options.component` (the component is not exported by
 * name). `@tanstack/react-router` is mocked wholesale because the page calls `Route.useSearch()`, which
 * needs a live router match this test never builds; the stub answers it from `route.search`.
 *
 * The children are stubs that record the props the page hands them: each child has its own test file,
 * and this one pins the page's wiring. jsdom has no layout, so a drag is the page's own `onDragEnd`,
 * kept from the real `DndContext` and called directly.
 *
 * task-sources-07c: the job-sourcing entry point stays gone for every role (the mutation gate needs a
 * test that imports this page).
 */
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { DndContextProps, DragEndEvent } from '@dnd-kit/core'
import { MEETING_RECORDER_UNMATCHED_LIMIT } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { expectRoutePendingPhases } from '@/test/route-pending'

const mockNavigate = vi.hoisted(() => vi.fn())
const route = vi.hoisted(() => ({ search: { seniorId: undefined as string | undefined } }))
const layout = vi.hoisted(() => ({
  device: 'desktop' as 'mobile' | 'tablet' | 'desktop',
  wide: false,
}))
const team = vi.hoisted(() => ({ isTeamless: false, isLoading: false }))
const unmatched = vi.hoisted(() => ({ list: [] as unknown[] }))

vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  return {
    ...real,
    useNavigate: () => mockNavigate,
    Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
    createFileRoute: (_path: string) => (options: Record<string, unknown>) => ({
      options,
      useSearch: () => route.search,
    }),
  }
})

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), custom: vi.fn(), dismiss: vi.fn() },
}))
vi.mock('@/lib/telemetry', () => ({ trackFeatureClick: vi.fn() }))
vi.mock('@/hooks/use-device-class', () => ({ useDeviceClass: () => layout.device }))
vi.mock('../use-wide-screen', () => ({ useWideScreen: () => layout.wide }))
vi.mock('@/hooks/use-active-team', () => ({ useActiveTeam: () => ({ team: null, ...team }) }))
vi.mock('@/lib/meeting-recorder-api', () => ({
  useUnmatchedInterviewRecordings: (enabled: boolean) => ({
    data: enabled ? unmatched.list : undefined,
  }),
}))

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

type StubCard = { id: string; stage: string; seniorId: string }
type Rights = { drag: boolean; move: boolean }

const seen = vi.hoisted(() => ({
  columns: {} as Record<string, string[]>,
  rights: {} as Record<string, Rights>,
  list: undefined as string[] | undefined,
  showSenior: undefined as boolean | undefined,
  detail: undefined as undefined | Record<string, unknown>,
  create: undefined as undefined | { defaultSeniorId: string; seniors: { id: string }[] },
  picker: undefined as undefined | { open: boolean; onPick: (stage: string) => void },
  confirm: undefined as
    | undefined
    | { onConfirm: () => void; onOpenChange: (open: boolean) => void; seniorName?: string },
  hire: undefined as
    | undefined
    | {
        onClose: () => void
        onHire: (project: Record<string, unknown>) => Promise<{ createdProjectId?: string } | null>
      },
}))

function CardButtons({
  card,
  onOpen,
  onMove,
  canMove,
}: {
  card: StubCard
  onOpen: (c: StubCard) => void
  onMove?: ((c: StubCard) => void) | undefined
  canMove: boolean
}) {
  return (
    <span>
      <button type="button" data-testid={`open-${card.id}`} onClick={() => onOpen(card)} />
      {onMove && canMove && (
        <button type="button" data-testid={`move-${card.id}`} onClick={() => onMove(card)} />
      )}
    </span>
  )
}

vi.mock('../components/KanbanColumn', () => ({
  KanbanBoard: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  KanbanColumn: (props: {
    stage: string
    interviews: StubCard[]
    onCardClick: (i: StubCard) => void
    onMove?: (i: StubCard) => void
    canDrag?: boolean | ((i: StubCard) => boolean)
    canMove?: (i: StubCard) => boolean
    isLoading?: boolean
    showSenior: boolean
  }) => {
    // the real column draws the skeleton while the board loads
    if (props.isLoading) return <div className="animate-pulse" />
    seen.showSenior = props.showSenior
    seen.columns[props.stage] = props.interviews.map((i) => i.id)
    for (const i of props.interviews) {
      const drag = typeof props.canDrag === 'function' ? props.canDrag(i) : !!props.canDrag
      seen.rights[i.id] = { drag, move: props.canMove ? props.canMove(i) : true }
    }
    return (
      <div data-testid="kanban-column-stub">
        {props.interviews.map((i) => (
          <CardButtons
            key={i.id}
            card={i}
            onOpen={props.onCardClick}
            onMove={props.onMove}
            canMove={seen.rights[i.id]?.move ?? true}
          />
        ))}
      </div>
    )
  },
  InterviewCardStatic: () => null,
}))

vi.mock('../components/InterviewList', () => ({
  InterviewList: (props: {
    interviews: StubCard[]
    onOpen: (i: StubCard) => void
    onMove: (i: StubCard) => void
    canMove: boolean | ((i: StubCard) => boolean)
    isLoading: boolean
    showSenior: boolean
  }) => {
    if (props.isLoading) return <div className="animate-pulse" />
    seen.showSenior = props.showSenior
    seen.list = props.interviews.map((i) => i.id)
    return (
      <div data-testid="interview-list-stub">
        {props.interviews.map((i) => (
          <CardButtons
            key={i.id}
            card={i}
            onOpen={props.onOpen}
            onMove={props.onMove}
            canMove={typeof props.canMove === 'function' ? props.canMove(i) : props.canMove}
          />
        ))}
      </div>
    )
  },
}))

vi.mock('../components/InterviewDetailSheet', () => ({
  InterviewDetailSheet: (p: { interview: StubCard; presentation: string }) => {
    seen.detail = p
    return (
      <div
        data-testid="interview-detail-sheet-stub"
        data-id={p.interview.id}
        data-stage={p.interview.stage}
        data-presentation={p.presentation}
      />
    )
  },
}))

vi.mock('../components/StagePicker', () => ({
  StagePicker: (p: NonNullable<typeof seen.picker>) => {
    seen.picker = p
    return p.open ? <div data-testid="stage-picker-stub" /> : null
  },
}))

vi.mock('../components/CreateInterviewDialog', () => ({
  CreateInterviewDialog: (p: NonNullable<typeof seen.create>) => {
    seen.create = p
    return <div data-testid="create-interview-dialog-stub" />
  },
}))

vi.mock('../components/CreateProjectFromHiredDialog', () => ({
  CreateProjectFromHiredDialog: (props: NonNullable<typeof seen.hire>) => {
    seen.hire = props
    return <div data-testid="create-project-from-hired-dialog-stub" />
  },
}))

vi.mock('../components/HireConfirmDialog', () => ({
  HireConfirmDialog: (p: NonNullable<typeof seen.confirm> & { pending: boolean }) => {
    seen.confirm = p
    return <div data-testid="hire-confirm-dialog-stub" data-pending={String(p.pending)} />
  },
}))

vi.mock('@/components/users/RejoinTeamDialog', () => ({
  RejoinTeamDialog: () => <div data-testid="rejoin-team-dialog-stub" />,
}))

import { toast } from 'sonner'
import { api } from '@/lib/axios'
import { useAuth } from '@/context/auth'
import { trackFeatureClick } from '@/lib/telemetry'
import { Route } from '../index'
import { ALL_STAGES } from '../constants'

const InterviewsPage = Route.options.component as React.ComponentType

function renderPage() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const tree = () => (
    <QueryClientProvider client={qc}>
      <InterviewsPage />
    </QueryClientProvider>
  )
  const view = render(tree(), { wrapper: I18nTestProvider })
  return { ...view, qc, rerenderPage: () => view.rerender(tree()) }
}

const senior = (id: string, displayName: string, canWrite = true) => ({
  id,
  displayName,
  avatarUrl: null,
  avatarDocumentId: null,
  canWrite,
})
const ANNA = senior('s-1', 'Anna')
const BOB = senior('s-2', 'Bob')

function card(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    seniorId: 's-1',
    seniorName: 'Anna',
    companyName: `Co ${id}`,
    stage: 'SUBMITTED',
    position: 0,
    createdProjectId: null,
    ...extra,
  }
}

/** GET answers: the seniors list, and the board per `seniorId` (a board not named gets `fallback`). */
function serve(
  fallback: Record<string, unknown>[],
  seniors: unknown[] = [ANNA],
  boards: Record<string, Record<string, unknown>[]> = {},
) {
  vi.mocked(api.get).mockImplementation((url: string) => {
    if (url === '/interviews/seniors') return Promise.resolve({ data: seniors })
    if (url.startsWith('/interviews?')) {
      const seniorId = new URLSearchParams(url.split('?')[1]).get('seniorId') ?? ''
      return Promise.resolve({ data: boards[seniorId] ?? fallback })
    }
    return Promise.resolve({ data: [] })
  })
}

function asRole(role: string, id = 'user-uuid-1') {
  vi.mocked(useAuth).mockReturnValue({
    user: { id, role },
    isLoading: false,
  } as ReturnType<typeof useAuth>)
}

const boardCalls = () =>
  vi
    .mocked(api.get)
    .mock.calls.map(([url]) => url as string)
    .filter((url) => url.startsWith('/interviews?'))

async function drop(activeId: string, overId: string) {
  await waitFor(() => expect(dnd.drop).toBeDefined())
  await act(async () => {
    dnd.drop?.({ active: { id: activeId }, over: { id: overId } } as unknown as DragEndEvent)
  })
}

const refreshesOf = (spy: { mock: { calls: unknown[][] } }, key: unknown[]) =>
  spy.mock.calls.filter(
    ([filters]) => JSON.stringify(filters) === JSON.stringify({ queryKey: key }),
  ).length

const NOT_FOUND = {
  response: { status: 404, data: { statusCode: 404, code: 'INTERVIEW_NOT_FOUND', message: 'x' } },
}
const NOT_FOUND_TEXT = 'Співбесіду не знайдено. Оновіть сторінку.'
const PROJECT_EXISTS = {
  response: {
    status: 409,
    data: { statusCode: 409, code: 'INTERVIEW_PROJECT_ALREADY_EXISTS', message: 'x' },
  },
}
const PROJECT_EXISTS_TEXT =
  'Для цієї співбесіди вже є проєкт. Введені дані не збережено, перевірте їх у проєкті.'
const NEW_INTERVIEW = /Нова співбесіда/

beforeEach(async () => {
  vi.clearAllMocks()
  seen.columns = {}
  seen.rights = {}
  seen.list = undefined
  seen.showSenior = undefined
  seen.detail = undefined
  seen.create = undefined
  seen.picker = undefined
  seen.confirm = undefined
  seen.hire = undefined
  dnd.drop = undefined
  route.search = { seniorId: undefined }
  layout.device = 'desktop'
  layout.wide = false
  team.isTeamless = false
  team.isLoading = false
  unmatched.list = []
  await loadCatalog('uk')
  vi.mocked(api.get).mockResolvedValue({ data: [] })
  asRole('ADMIN', 'admin-uuid-1')
})

describe('/interviews — the toolbar per role', () => {
  it('ADMIN gets «Нова співбесіда» and no job-sourcing entry point (task-sources-07c)', async () => {
    renderPage()
    expect(await screen.findByTestId('interviews-page')).toBeInTheDocument()
    expect(screen.queryByTestId('open-job-sourcing')).not.toBeInTheDocument()
    expect(screen.queryByText('Підбір вакансій')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: NEW_INTERVIEW })).toBeInTheDocument()
  })

  it.each(['SENIOR', 'HR'] as const)(
    'a %s viewer gets no job-sourcing entry point either, and still creates',
    async (role) => {
      asRole(role)
      renderPage()
      await screen.findByTestId('interviews-page')
      expect(screen.queryByTestId('open-job-sourcing')).not.toBeInTheDocument()
      expect(screen.queryByText('Підбір вакансій')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: NEW_INTERVIEW })).toBeInTheDocument()
    },
  )

  it('a board of a senior the list does not offer is named, and «усі» can still be picked', async () => {
    route.search = { seniorId: 's-archived' }
    serve([card('i-1', { seniorId: 's-archived', seniorName: 'Olena' })])
    renderPage()
    expect(await screen.findByText('Сеньйор: Olena')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Сеньйор' })).toHaveValue('s-archived')
  })

  it('an empty seniorId in the address opens «усі»', async () => {
    route.search = { seniorId: '' }
    serve([card('i-1')])
    renderPage()
    expect(await screen.findByText('Сеньйор: усі')).toBeInTheDocument()
    expect(boardCalls()).toEqual(['/interviews?seniorId=all'])
  })

  it.each([
    ['ADMIN', 'desktop', true],
    ['HR', 'mobile', true],
    ['SENIOR', 'desktop', false],
    ['SENIOR', 'mobile', false],
  ] as const)(
    '%s on %s: a card on one senior’s board names the senior: %s (A1-4)',
    async (role, device, named) => {
      // catches: the name shown on «усі» only
      asRole(role)
      layout.device = device
      route.search = { seniorId: 's-1' }
      serve([card('i-1')])
      renderPage()
      await screen.findByTestId('open-i-1')
      expect(seen.showSenior).toBe(named)
    },
  )

  it('ADMIN gets the unmatched-recordings link with their count', async () => {
    unmatched.list = [{}, {}, {}]
    renderPage()
    expect(await screen.findByText('Неприв’язані записи')).toBeInTheDocument()
    expect(screen.getByText('3')).toBeInTheDocument()
  })

  it.each([
    [MEETING_RECORDER_UNMATCHED_LIMIT, `${MEETING_RECORDER_UNMATCHED_LIMIT}`],
    [MEETING_RECORDER_UNMATCHED_LIMIT + 1, `${MEETING_RECORDER_UNMATCHED_LIMIT}+`],
  ])('%i unmatched recordings show as «%s»', async (count, shown) => {
    unmatched.list = Array.from({ length: count }, () => ({}))
    renderPage()
    expect(await screen.findByText(shown)).toBeInTheDocument()
  })

  it('ADMIN with no unmatched recordings gets the link without a count', async () => {
    renderPage()
    expect(await screen.findByText('Неприв’язані записи')).toBeInTheDocument()
    expect(screen.queryByText(/^\d+$/)).not.toBeInTheDocument()
  })

  it.each(['SENIOR', 'HR', 'MANAGER'] as const)(
    'a %s viewer does not get the unmatched-recordings link',
    async (role) => {
      asRole(role)
      renderPage()
      await screen.findByTestId('interviews-page')
      expect(screen.queryByText('Неприв’язані записи')).not.toBeInTheDocument()
    },
  )

  it('«Профіль» shows on one senior’s board only, never on «усі» nor for a SENIOR', async () => {
    // the board has a card: an empty one hides the link by itself
    serve([card('i-1')], [ANNA])
    const first = renderPage()
    await screen.findByTestId('open-i-1')
    expect(screen.getByRole('combobox')).toHaveValue('all')
    expect(screen.queryByText('Профіль')).not.toBeInTheDocument()
    first.unmount()

    route.search = { seniorId: 's-1' }
    const second = renderPage()
    expect(await screen.findByText('Профіль')).toBeInTheDocument()
    second.unmount()

    asRole('SENIOR')
    renderPage()
    await screen.findByTestId('open-i-1')
    expect(screen.queryByText('Профіль')).not.toBeInTheDocument()
  })

  it.each([
    ['a listed senior with no cards', 's-1', [], true],
    ['a senior outside the list whose board has cards', 's-9', [{ seniorId: 's-9' }], true],
    ['an unknown id', 's-9', [], false],
  ] as const)('«Профіль» of %s', async (_name, seniorId, cards, shown) => {
    // catches: a link to the profile of an id that nobody has
    route.search = { seniorId }
    serve(
      cards.map((extra, i) => card(`i-${i}`, extra)),
      [ANNA, BOB],
    )
    renderPage()
    expect(await screen.findByRole('option', { name: 'Bob' })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryAllByText('Профіль')).toHaveLength(shown ? 1 : 0))
  })

  it('picking a senior navigates to their board and closes the open card', async () => {
    serve([card('i-1')], [ANNA])
    renderPage()
    await userEvent.setup().click(await screen.findByTestId('open-i-1'))
    expect(screen.getByTestId('interview-detail-sheet-stub')).toBeInTheDocument()

    await userEvent.setup().selectOptions(screen.getByRole('combobox'), 's-1')
    expect(mockNavigate).toHaveBeenCalledWith({
      to: '/interviews',
      search: { seniorId: 's-1' },
      replace: true,
    })
    expect(screen.queryByTestId('interview-detail-sheet-stub')).not.toBeInTheDocument()
  })

  it.each([
    ['ADMIN on «усі» opens the form with no senior', 'ADMIN', undefined, ''],
    ['ADMIN on one board opens it with that senior', 'ADMIN', 's-1', 's-1'],
    ['a SENIOR opens it with himself', 'SENIOR', undefined, 'user-uuid-1'],
  ])('%s', async (_, role, seniorId, expected) => {
    asRole(role)
    route.search = { seniorId }
    serve([], [ANNA])
    renderPage()
    await userEvent.setup().click(await screen.findByRole('button', { name: NEW_INTERVIEW }))
    expect(seen.create?.defaultSeniorId).toBe(expected)
  })
})

describe('/interviews — loading and first paint', () => {
  it('shows no skeleton before the pending delay, then the skeleton while interviews load', async () => {
    asRole('SENIOR', 'senior-uuid-1')
    vi.mocked(api.get).mockReturnValue(new Promise(() => {}))
    renderPage()
    await expectRoutePendingPhases()
    expect(screen.queryByTestId('kanban-column-stub')).toBeNull()
  })

  it('paints the toolbar and the board with no entrance fade', async () => {
    renderPage()
    const columns = await screen.findAllByTestId('kanban-column-stub')
    expect(columns).toHaveLength(ALL_STAGES.length)
    // `toBeVisible` fails on any ancestor at opacity 0, where an entrance fade starts
    for (const column of columns) expect(column).toBeVisible()
    expect(screen.getByRole('button', { name: NEW_INTERVIEW })).toBeVisible()
  })

  it('a failed load shows the error, and the retry loads the board', async () => {
    vi.mocked(api.get).mockImplementation((url: string) =>
      url.startsWith('/interviews?')
        ? Promise.reject(new Error('down'))
        : Promise.resolve({ data: [] }),
    )
    renderPage()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Не вдалося завантажити співбесіди')
    expect(alert).toHaveTextContent('Перевірте з’єднання та спробуйте ще раз.')
    expect(screen.queryByTestId('kanban-column-stub')).toBeNull()

    serve([card('i-1')])
    await userEvent.setup().click(screen.getByRole('button', { name: 'Спробувати ще раз' }))
    expect(await screen.findByTestId('open-i-1')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('on a phone the stage chips show counts only once the board has an answer', async () => {
    layout.device = 'mobile'
    vi.mocked(api.get).mockRejectedValue(new Error('down'))
    renderPage()
    await screen.findByRole('alert')
    expect(screen.getByRole('radio', { name: 'Подано' })).toBeInTheDocument()

    serve([card('i-1', { stage: 'SUBMITTED' })])
    await userEvent.setup().click(screen.getByRole('button', { name: 'Спробувати ще раз' }))
    expect(await screen.findByRole('radio', { name: 'Подано 1' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Архів 0' })).toBeInTheDocument()
  })

  it('a JUNIOR gets the no-access message and the page asks for no board', async () => {
    asRole('JUNIOR')
    renderPage()
    expect(await screen.findByText(/Немає доступу до цього розділу/)).toBeInTheDocument()
    expect(boardCalls()).toEqual([])
  })

  it.each(['mobile', 'desktop'] as const)(
    'a teamless SENIOR gets the team screen instead of the board (%s)',
    async (device) => {
      layout.device = device
      asRole('SENIOR')
      team.isTeamless = true
      renderPage()
      expect(await screen.findByTestId('interviews-teamless-empty-state')).toBeInTheDocument()
      expect(screen.getByRole('heading', { level: 1, name: 'Співбесіди' })).toBeInTheDocument()
      expect(screen.queryByTestId('kanban-column-stub')).toBeNull()
    },
  )
})

describe('/interviews — one board query', () => {
  it('ADMIN with no senior in the URL asks once for «усі»', async () => {
    serve([card('i-1')])
    renderPage()
    expect(await screen.findByTestId('open-i-1')).toBeInTheDocument()
    expect(boardCalls()).toEqual(['/interviews?seniorId=all'])
  })

  it('a senior named in the URL is the one board asked for', async () => {
    route.search = { seniorId: 's-1' }
    serve([card('i-1')])
    renderPage()
    await screen.findByTestId('open-i-1')
    expect(boardCalls()).toEqual(['/interviews?seniorId=s-1'])
  })

  it('a SENIOR asks for his own board and never for the seniors list', async () => {
    asRole('SENIOR', 'senior-uuid-1')
    route.search = { seniorId: 'all' }
    serve([card('i-1', { seniorId: 'senior-uuid-1' })])
    renderPage()
    await screen.findByTestId('open-i-1')
    expect(boardCalls()).toEqual(['/interviews?seniorId=senior-uuid-1'])
    expect(api.get).not.toHaveBeenCalledWith('/interviews/seniors')
  })

  it('a SENIOR known to have no team asks for no board; once he has a team he does', async () => {
    // the API answers 403 to a SENIOR without a team
    asRole('SENIOR', 'senior-uuid-1')
    serve([card('i-1', { seniorId: 'senior-uuid-1' })])
    team.isTeamless = true
    const { rerenderPage } = renderPage()
    await screen.findByTestId('interviews-teamless-empty-state')
    expect(boardCalls()).toEqual([])

    team.isTeamless = false
    rerenderPage()
    await screen.findByTestId('open-i-1')
    expect(boardCalls()).toEqual(['/interviews?seniorId=senior-uuid-1'])
  })

  it('no board is asked for before the user is known', async () => {
    vi.mocked(useAuth).mockReturnValue({ user: null, isLoading: false } as ReturnType<
      typeof useAuth
    >)
    renderPage()
    await act(async () => {})
    expect(boardCalls()).toEqual([])
  })

  it('a breakpoint change keeps the open card and sends no second query', async () => {
    serve([card('i-1')])
    const { rerenderPage } = renderPage()
    await userEvent.setup().click(await screen.findByTestId('open-i-1'))
    const detail = () => screen.getByTestId('interview-detail-sheet-stub')
    expect(detail()).toHaveAttribute('data-presentation', 'sheet')

    layout.wide = true
    rerenderPage()
    expect(detail()).toHaveAttribute('data-presentation', 'inline')

    layout.device = 'mobile'
    layout.wide = false
    rerenderPage()
    expect(detail()).toHaveAttribute('data-id', 'i-1')
    expect(detail()).toHaveAttribute('data-presentation', 'sheet')
    expect(screen.getByTestId('interview-list-stub')).toBeInTheDocument()
    expect(screen.queryByTestId('kanban-column-stub')).toBeNull()
    expect(boardCalls()).toHaveLength(1)
  })
})

describe('/interviews — route guard', () => {
  it.each(['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'MANAGER'] as const)(
    '%s is admitted (no redirect)',
    (role) => {
      asRole(role)
      renderPage()
      expect(mockNavigate).not.toHaveBeenCalled()
    },
  )

  it.each(['DROP', 'ACCOUNTANT'] as const)('%s is redirected away', (role) => {
    asRole(role)
    renderPage()
    expect(mockNavigate).toHaveBeenCalledWith(expect.objectContaining({ replace: true }))
  })
})

describe('/interviews — the phone layout', () => {
  beforeEach(() => {
    layout.device = 'mobile'
  })

  it('has the large title, the FAB and the list of one stage', async () => {
    serve([card('i-1'), card('i-2', { stage: 'REJECTED' })])
    renderPage()
    expect(await screen.findByRole('heading', { level: 1, name: 'Співбесіди' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Нова співбесіда' })).toBeInTheDocument()
    await waitFor(() => expect(seen.list).toEqual(['i-1']))
    expect(screen.queryByTestId('kanban-column-stub')).toBeNull()
  })

  it('opens on the first active stage with a card, picked again for another senior’s board', async () => {
    serve([], [ANNA, BOB], {
      all: [card('i-1', { stage: 'TECH_INTERVIEW' })],
      's-2': [card('i-2', { stage: 'OFFER_RECEIVED', seniorId: 's-2' })],
    })
    const { rerenderPage } = renderPage()
    await waitFor(() => expect(seen.list).toEqual(['i-1']))

    route.search = { seniorId: 's-2' }
    rerenderPage()
    await waitFor(() => expect(seen.list).toEqual(['i-2']))
  })

  it('the menu moves a card through the stage picker', async () => {
    serve([card('i-1')])
    vi.mocked(api.patch).mockResolvedValueOnce({ data: card('i-1', { stage: 'HR_SCREEN' }) })
    renderPage()
    await userEvent.setup().click(await screen.findByTestId('move-i-1'))
    expect(screen.getByTestId('stage-picker-stub')).toBeInTheDocument()
    act(() => seen.picker?.onPick('HR_SCREEN'))
    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith('/interviews/i-1/move', {
        stage: 'HR_SCREEN',
        position: 0,
      }),
    )
  })
})

describe('/interviews — a drag and its drop slot', () => {
  // «усі»: two seniors share a column; the slot is counted among the dragged card's own senior only
  const SUBMITTED = [
    card('a1'),
    card('b1', { seniorId: 's-2', seniorName: 'Bob' }),
    card('a2', { position: 1 }),
    card('x1', { stage: 'OFFER_RECEIVED' }),
  ]

  async function board() {
    serve(SUBMITTED, [ANNA, BOB])
    vi.mocked(api.patch).mockReturnValue(new Promise(() => {}))
    renderPage()
    await waitFor(() => expect(seen.columns.SUBMITTED).toEqual(['a1', 'b1', 'a2']))
  }

  it('a drop on a card of the same senior takes that card’s slot', async () => {
    await board()
    await drop('a2', 'a1')
    expect(api.patch).toHaveBeenCalledWith('/interviews/a2/move', {
      stage: 'SUBMITTED',
      position: 0,
    })
    expect(trackFeatureClick).toHaveBeenCalledWith('interview-kanban-drag')
  })

  it('a drop on another senior’s card counts only the own senior’s cards above it', async () => {
    await board()
    await drop('x1', 'b1')
    expect(api.patch).toHaveBeenCalledWith('/interviews/x1/move', {
      stage: 'SUBMITTED',
      position: 1,
    })
  })

  it('a drop back into its own slot moves nothing and is not counted as a drag', async () => {
    await board()
    await drop('a1', 'a1')
    await drop('a1', 'b1')
    expect(api.patch).not.toHaveBeenCalled()
    expect(trackFeatureClick).not.toHaveBeenCalled()
  })

  it('a failed drag reloads the board and shows the localized text of the code', async () => {
    serve([card('i-1')])
    vi.mocked(api.patch).mockRejectedValueOnce(NOT_FOUND)
    renderPage()
    await waitFor(() => expect(boardCalls()).toHaveLength(1))
    await drop('i-1', 'REJECTED')
    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith('/interviews/i-1/move', {
        stage: 'REJECTED',
        position: 0,
      }),
    )
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(NOT_FOUND_TEXT))
    expect(toast.error).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(boardCalls()).toHaveLength(2))
  })

  it('the open card follows the board after a move (read from the query, not a copy)', async () => {
    serve([card('i-1', { stage: 'OFFER_RECEIVED' })])
    vi.mocked(api.patch).mockReturnValue(new Promise(() => {}))
    renderPage()
    await userEvent.setup().click(await screen.findByTestId('open-i-1'))
    expect(screen.getByTestId('interview-detail-sheet-stub')).toHaveAttribute(
      'data-stage',
      'OFFER_RECEIVED',
    )
    await drop('i-1', 'REJECTED')
    // the query notifies its observers on the next tick
    await waitFor(() =>
      expect(screen.getByTestId('interview-detail-sheet-stub')).toHaveAttribute(
        'data-stage',
        'REJECTED',
      ),
    )
    expect(seen.columns.REJECTED).toEqual(['i-1'])
  })

  it('another card opens only through the open detail, which may ask about unsaved text', async () => {
    serve([card('i-1'), card('i-2')])
    renderPage()
    const user = userEvent.setup()
    await user.click(await screen.findByTestId('open-i-1'))
    const leave = vi.fn<(next: () => void) => void>()
    const { leaveRef } = seen.detail as { leaveRef: { current: typeof leave | null } }
    leaveRef.current = leave

    await user.click(screen.getByTestId('open-i-1'))
    expect(leave).not.toHaveBeenCalled()
    await user.click(screen.getByTestId('open-i-2'))
    const detail = () => screen.getByTestId('interview-detail-sheet-stub')
    expect(detail()).toHaveAttribute('data-id', 'i-1')
    act(() => leave.mock.calls[0]?.[0]())
    expect(detail()).toHaveAttribute('data-id', 'i-2')
  })

  it('a card that leaves the board keeps its detail mounted and marks it gone', async () => {
    serve([card('i-1'), card('i-2')])
    renderPage()
    await userEvent.setup().click(await screen.findByTestId('open-i-1'))
    expect(seen.detail).toMatchObject({ gone: false })
    // another user deletes i-1; the refetch after a failed move of i-2 brings the board without it
    serve([card('i-2')])
    vi.mocked(api.patch).mockRejectedValueOnce(NOT_FOUND)
    await drop('i-2', 'REJECTED')
    await waitFor(() => expect(seen.detail).toMatchObject({ gone: true }))
    expect(screen.getByTestId('interview-detail-sheet-stub')).toHaveAttribute('data-id', 'i-1')
  })

  describe('focus after the opened card is deleted', () => {
    async function deleteOpened(user: ReturnType<typeof userEvent.setup>) {
      serve([card('i-1'), card('i-2')])
      const { qc, unmount } = renderPage()
      await user.click(await screen.findByTestId('open-i-1'))
      act(() => (seen.detail as { onClose: () => void }).onClose())
      expect(screen.getByTestId('open-i-1')).toHaveFocus()
      const refetch = async () => {
        serve([card('i-2')])
        await act(() => qc.invalidateQueries())
        await waitFor(() => expect(screen.queryByTestId('open-i-1')).not.toBeInTheDocument())
      }
      return Object.assign(refetch, { qc, unmount })
    }
    const afterTheTimer = () => act(() => new Promise((done) => setTimeout(done, 20)))

    it('goes to the page heading, not to the body', async () => {
      const refetch = await deleteOpened(userEvent.setup())
      const heading = screen.getByRole('heading', { level: 1 })
      const focus = vi.spyOn(heading, 'focus')
      await refetch()
      await waitFor(() => expect(heading).toHaveFocus())
      expect(focus).toHaveBeenCalledWith({ preventScroll: true })
      // A target for the script only, not a stop of the Tab key.
      expect(heading).toHaveAttribute('tabindex', '-1')
    })

    it('stays off the heading when no card was opened', async () => {
      serve([card('i-1')])
      renderPage()
      await screen.findByTestId('open-i-1')
      await afterTheTimer()
      expect(document.body).toHaveFocus()
    })

    it('stays off the heading while the opened card is still on the board', async () => {
      const { qc } = await deleteOpened(userEvent.setup())
      act(() => screen.getByTestId('open-i-1').blur())
      serve([card('i-1'), card('i-3')])
      await act(() => qc.invalidateQueries())
      await screen.findByTestId('open-i-3')
      await afterTheTimer()
      expect(document.body).toHaveFocus()
    })

    it('does nothing when the user leaves the page before the focus moves', async () => {
      const refetch = await deleteOpened(userEvent.setup())
      const held: (() => void)[] = []
      const real = globalThis.setTimeout
      const timer = vi
        .spyOn(globalThis, 'setTimeout')
        .mockImplementation(((run: () => void, delay?: number) =>
          delay === undefined ? held.push(run) : real(run, delay)) as typeof setTimeout)
      await refetch()
      timer.mockRestore()
      refetch.unmount()
      expect(held).toHaveLength(1)
      expect(document.body).toHaveFocus()
      expect(held[0]).not.toThrow()
    })

    it('stays where the user has already moved it', async () => {
      const refetch = await deleteOpened(userEvent.setup())
      act(() => screen.getByTestId('open-i-2').focus())
      await refetch()
      await afterTheTimer()
      expect(screen.getByTestId('open-i-2')).toHaveFocus()
    })
  })
})

// QA-M-40: a hire made two projects. The dialog opens BEFORE the move; ADMIN and HR fill the project and
// Save sends the one move that carries it (D2).
describe('/interviews — a drop into HIRED by ADMIN or HR', () => {
  const PROJECT = { name: 'Proj', companyName: 'Acme', rate: 1500, currency: 'USD' }

  function boardWith(extra: Record<string, unknown>, role = 'ADMIN') {
    asRole(role)
    serve([card('i-1', { stage: 'OFFER_RECEIVED', ...extra })])
    renderPage()
  }

  async function dropIntoHired() {
    await waitFor(() => expect(seen.columns.OFFER_RECEIVED).toEqual(['i-1']))
    await drop('i-1', 'HIRED')
  }

  it.each(['ADMIN', 'HR'])('%s: the dialog opens first and Cancel moves nothing', async (role) => {
    boardWith({}, role)
    await dropIntoHired()
    expect(await screen.findByTestId('create-project-from-hired-dialog-stub')).toBeInTheDocument()
    expect(screen.queryByTestId('hire-confirm-dialog-stub')).not.toBeInTheDocument()
    expect(seen.columns.OFFER_RECEIVED).toEqual(['i-1'])
    expect(seen.columns.HIRED).toEqual([])

    act(() => seen.hire?.onClose())

    await waitFor(() =>
      expect(screen.queryByTestId('create-project-from-hired-dialog-stub')).not.toBeInTheDocument(),
    )
    expect(seen.columns.OFFER_RECEIVED).toEqual(['i-1'])
    expect(api.patch).not.toHaveBeenCalled()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('Save sends one move that carries the project, and no POST /projects', async () => {
    boardWith({})
    vi.mocked(api.patch).mockResolvedValueOnce({ data: { id: 'i-1', createdProjectId: 'p-1' } })
    await dropIntoHired()
    await screen.findByTestId('create-project-from-hired-dialog-stub')

    let hired: unknown
    await act(async () => {
      hired = await seen.hire?.onHire(PROJECT)
    })

    expect(hired).toEqual({ id: 'i-1', createdProjectId: 'p-1' })
    expect(api.patch).toHaveBeenCalledTimes(1)
    expect(api.patch).toHaveBeenCalledWith('/interviews/i-1/move', {
      stage: 'HIRED',
      position: 0,
      project: PROJECT,
    })
    expect(api.post).not.toHaveBeenCalled()
  })

  it('a failed Save answers null, says why, and a retry is the same call', async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    boardWith({})
    vi.mocked(api.patch).mockRejectedValueOnce(NOT_FOUND)
    await dropIntoHired()
    await screen.findByTestId('create-project-from-hired-dialog-stub')

    let hired: unknown = 'unset'
    await act(async () => {
      hired = await seen.hire?.onHire(PROJECT)
    })
    expect(hired).toBeNull()
    expect(toast.error).toHaveBeenCalledWith(NOT_FOUND_TEXT)
    expect(screen.getByTestId('create-project-from-hired-dialog-stub')).toBeInTheDocument()
    // CR-M-2: only the "project already exists" refusal refreshes the project lists.
    await waitFor(() => expect(refreshesOf(invalidate, ['interviews'])).toBeGreaterThan(0))
    expect(refreshesOf(invalidate, ['projects'])).toBe(0)
    invalidate.mockRestore()

    vi.mocked(api.patch).mockResolvedValueOnce({ data: { id: 'i-1', createdProjectId: 'p-1' } })
    await act(async () => {
      await seen.hire?.onHire(PROJECT)
    })
    expect(api.patch).toHaveBeenCalledTimes(2)
    expect(vi.mocked(api.patch).mock.calls[1]).toEqual(vi.mocked(api.patch).mock.calls[0])
  })

  it('a 400 for an archived senior answers null with its text and keeps the dialog', async () => {
    boardWith({})
    vi.mocked(api.patch).mockRejectedValueOnce({
      response: {
        status: 400,
        data: { statusCode: 400, code: 'ARCHIVED_USER_CANNOT_JOIN_PROJECT', message: 'x' },
      },
    })
    await dropIntoHired()
    await screen.findByTestId('create-project-from-hired-dialog-stub')

    let hired: unknown = 'unset'
    await act(async () => {
      hired = await seen.hire?.onHire(PROJECT)
    })
    expect(hired).toBeNull()
    expect(toast.error).toHaveBeenCalledWith(
      'Користувача заархівовано — додати до проєкту не можна',
    )
    expect(screen.getByTestId('create-project-from-hired-dialog-stub')).toBeInTheDocument()
  })

  it('a card that already has its project: a plain move, no dialog', async () => {
    boardWith({ createdProjectId: 'p-0' })
    vi.mocked(api.patch).mockResolvedValueOnce({ data: { id: 'i-1' } })
    await dropIntoHired()
    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith('/interviews/i-1/move', {
        stage: 'HIRED',
        position: 0,
      }),
    )
    expect(screen.queryByTestId('create-project-from-hired-dialog-stub')).not.toBeInTheDocument()
    expect(screen.queryByTestId('hire-confirm-dialog-stub')).not.toBeInTheDocument()
  })

  it.each([
    ['a move into HIRED refreshes the project lists', 'HIRED', true],
    ['a move into another column leaves them alone', 'REJECTED', false],
  ])('%s', async (_, target, refreshed) => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    boardWith({ createdProjectId: 'p-0' })
    vi.mocked(api.patch).mockResolvedValueOnce({ data: { id: 'i-1' } })
    await waitFor(() => expect(seen.columns.OFFER_RECEIVED).toEqual(['i-1']))
    await drop('i-1', target)
    // The board's own refresh runs first in onSuccess; once it is seen, the HIRED branch has run.
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith(
        expect.objectContaining({ queryKey: ['interviews'] }),
      ),
    )
    expect(refreshesOf(invalidate, ['projects'])).toBe(refreshed ? 1 : 0)
    invalidate.mockRestore()
  })

  // CR-L-1 (#1746): a reorder inside HIRED of a card with no project would create a rate 0 project
  // behind the user's back; it opens the dialog like any other drop into HIRED.
  async function reorderHiredCard(extra: Record<string, unknown>) {
    serve([
      card('i-1', { stage: 'HIRED', ...extra }),
      card('i-2', { stage: 'HIRED', position: 1, createdProjectId: 'p-2' }),
    ])
    renderPage()
    await waitFor(() => expect(seen.columns.HIRED).toEqual(['i-1', 'i-2']))
    await drop('i-1', 'i-2')
  }

  it('a HIRED card without a project, reordered inside the column, opens the dialog and moves nothing', async () => {
    await reorderHiredCard({})
    expect(await screen.findByTestId('create-project-from-hired-dialog-stub')).toBeInTheDocument()
    expect(api.patch).not.toHaveBeenCalled()
  })

  it('a HIRED card with its project, reordered inside the column, moves plainly with no dialog', async () => {
    vi.mocked(api.patch).mockResolvedValueOnce({ data: { id: 'i-1' } })
    await reorderHiredCard({ createdProjectId: 'p-0' })
    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith('/interviews/i-1/move', {
        stage: 'HIRED',
        position: 1,
      }),
    )
    expect(screen.queryByTestId('create-project-from-hired-dialog-stub')).not.toBeInTheDocument()
  })

  it('a HIRED card without a project, dropped back into its own slot, opens nothing', async () => {
    serve([card('i-1', { stage: 'HIRED' })])
    renderPage()
    await waitFor(() => expect(seen.columns.HIRED).toEqual(['i-1']))
    await drop('i-1', 'HIRED')
    await drop('i-1', 'i-1')
    expect(screen.queryByTestId('create-project-from-hired-dialog-stub')).not.toBeInTheDocument()
    expect(api.patch).not.toHaveBeenCalled()
  })

  // CR-M-2 (#1746) + QA: the card got its project elsewhere. The server refuses with 409; the dialog
  // stays open with the typed values, the text sends the user to the project, and both lists refresh.
  it('a 409 on Save keeps the dialog open, says the project exists, and refreshes both lists', async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    boardWith({})
    vi.mocked(api.patch).mockRejectedValueOnce(PROJECT_EXISTS)
    await dropIntoHired()
    await screen.findByTestId('create-project-from-hired-dialog-stub')

    let hired: unknown = 'unset'
    await act(async () => {
      hired = await seen.hire?.onHire(PROJECT)
    })

    expect(hired).toBeNull()
    expect(toast.error).toHaveBeenCalledWith(PROJECT_EXISTS_TEXT)
    expect(screen.getByTestId('create-project-from-hired-dialog-stub')).toBeInTheDocument()
    await waitFor(() => expect(refreshesOf(invalidate, ['projects'])).toBe(1))
    expect(refreshesOf(invalidate, ['interviews'])).toBeGreaterThanOrEqual(1)
    invalidate.mockRestore()
  })

  it('a Save whose answer was lost, pressed again with changed values, gets the 409 text and stays open', async () => {
    boardWith({})
    vi.mocked(api.patch)
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValueOnce(PROJECT_EXISTS)
    await dropIntoHired()
    await screen.findByTestId('create-project-from-hired-dialog-stub')

    // The first Save was written: the refetch after its lost answer shows the card hired.
    serve([card('i-1', { stage: 'HIRED', createdProjectId: 'p-1' })])
    await act(async () => {
      await seen.hire?.onHire(PROJECT)
    })
    await waitFor(() => expect(seen.columns.HIRED).toEqual(['i-1']))
    expect(screen.getByTestId('create-project-from-hired-dialog-stub')).toBeInTheDocument()

    let hired: unknown = 'unset'
    await act(async () => {
      hired = await seen.hire?.onHire({ ...PROJECT, rate: 2000 })
    })

    expect(hired).toBeNull()
    expect(api.patch).toHaveBeenCalledTimes(2)
    expect(vi.mocked(api.patch).mock.calls[1]?.[1]).toEqual({
      stage: 'HIRED',
      position: 0,
      project: { ...PROJECT, rate: 2000 },
    })
    expect(toast.error).toHaveBeenLastCalledWith(PROJECT_EXISTS_TEXT)
    // Only the user's own Cancel closes it.
    expect(screen.getByTestId('create-project-from-hired-dialog-stub')).toBeInTheDocument()
    act(() => seen.hire?.onClose())
    await waitFor(() =>
      expect(screen.queryByTestId('create-project-from-hired-dialog-stub')).not.toBeInTheDocument(),
    )
  })
})

// D2: a SENIOR and a writing MANAGER confirm the hire, then a plain move (the API makes the draft project).
describe('/interviews — a move into HIRED by a SENIOR or a MANAGER', () => {
  const managerBoard = () => {
    asRole('MANAGER')
    serve([card('i-1', { stage: 'OFFER_RECEIVED' })], [ANNA])
    renderPage()
  }

  it('a MANAGER’s drop asks to confirm first, and moves nothing until then', async () => {
    managerBoard()
    await waitFor(() => expect(seen.columns.OFFER_RECEIVED).toEqual(['i-1']))
    await drop('i-1', 'HIRED')
    expect(await screen.findByTestId('hire-confirm-dialog-stub')).toBeInTheDocument()
    expect(screen.queryByTestId('create-project-from-hired-dialog-stub')).not.toBeInTheDocument()
    expect(seen.confirm?.seniorName).toBe('Anna')
    expect(api.patch).not.toHaveBeenCalled()

    act(() => seen.confirm?.onOpenChange(false))
    await waitFor(() =>
      expect(screen.queryByTestId('hire-confirm-dialog-stub')).not.toBeInTheDocument(),
    )
    expect(api.patch).not.toHaveBeenCalled()
  })

  it('a confirm sends one plain move, even when pressed twice, then closes', async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    managerBoard()
    let answer: (value: unknown) => void = () => {}
    vi.mocked(api.patch).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    await waitFor(() => expect(seen.columns.OFFER_RECEIVED).toEqual(['i-1']))
    await drop('i-1', 'HIRED')
    await screen.findByTestId('hire-confirm-dialog-stub')

    // TanStack calls the mutation function after a microtask: let it run before counting
    await act(async () => {
      seen.confirm?.onConfirm()
      seen.confirm?.onConfirm()
    })
    await waitFor(() => expect(api.patch).toHaveBeenCalled())
    expect(api.patch).toHaveBeenCalledTimes(1)
    expect(api.patch).toHaveBeenCalledWith('/interviews/i-1/move', { stage: 'HIRED', position: 0 })
    expect(screen.getByTestId('hire-confirm-dialog-stub')).toHaveAttribute('data-pending', 'true')

    // a close while the move is in flight is ignored
    act(() => seen.confirm?.onOpenChange(false))
    expect(screen.getByTestId('hire-confirm-dialog-stub')).toBeInTheDocument()

    await act(async () => {
      answer({ data: card('i-1', { stage: 'HIRED', createdProjectId: 'p-1' }) })
    })
    await waitFor(() =>
      expect(screen.queryByTestId('hire-confirm-dialog-stub')).not.toBeInTheDocument(),
    )
    expect(refreshesOf(invalidate, ['projects'])).toBeGreaterThanOrEqual(1)
    invalidate.mockRestore()
  })

  it('a 409 on confirm says the project exists, refreshes the projects and stays open', async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    managerBoard()
    vi.mocked(api.patch).mockRejectedValueOnce(PROJECT_EXISTS)
    await waitFor(() => expect(seen.columns.OFFER_RECEIVED).toEqual(['i-1']))
    await drop('i-1', 'HIRED')
    await screen.findByTestId('hire-confirm-dialog-stub')

    await act(async () => seen.confirm?.onConfirm())
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(PROJECT_EXISTS_TEXT))
    expect(refreshesOf(invalidate, ['projects'])).toBe(1)
    expect(screen.getByTestId('hire-confirm-dialog-stub')).toHaveAttribute('data-pending', 'false')
    invalidate.mockRestore()
  })

  it('a SENIOR, who does not drag, hires through the menu and the confirm', async () => {
    asRole('SENIOR', 'senior-uuid-1')
    serve([card('i-1', { stage: 'OFFER_RECEIVED', seniorId: 'senior-uuid-1' })])
    vi.mocked(api.patch).mockResolvedValueOnce({ data: card('i-1', { stage: 'HIRED' }) })
    renderPage()
    await waitFor(() => expect(seen.columns.OFFER_RECEIVED).toEqual(['i-1']))
    expect(seen.rights['i-1']).toEqual({ drag: false, move: true })
    await drop('i-1', 'HIRED')
    expect(screen.queryByTestId('hire-confirm-dialog-stub')).not.toBeInTheDocument()

    await userEvent.setup().click(screen.getByTestId('move-i-1'))
    act(() => seen.picker?.onPick('HIRED'))
    expect(await screen.findByTestId('hire-confirm-dialog-stub')).toBeInTheDocument()
    // his own board: no senior name in the question
    expect(seen.confirm?.seniorName).toBeUndefined()

    await act(async () => seen.confirm?.onConfirm())
    expect(api.patch).toHaveBeenCalledWith('/interviews/i-1/move', { stage: 'HIRED', position: 0 })
    expect(api.post).not.toHaveBeenCalled()
  })
})
