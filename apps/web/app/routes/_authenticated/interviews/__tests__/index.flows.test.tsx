/**
 * The /interviews page, part two: the flows `index.test.tsx` leaves open (it is past the file-size cap).
 * The stage picker and the detail wiring, both hire dialogs reading the live card, what a menu move and a
 * drop hand the move hook, the phone toolbar row, the chips, the FAB, the retry and the teamless screen.
 *
 * Same harness as `index.test.tsx`: the REAL page via `Route.options.component`, the router mocked, the
 * children stubbed to record their props. The move hook is the REAL one, wrapped to record each request.
 */
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { DndContextProps, DragEndEvent } from '@dnd-kit/core'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const route = vi.hoisted(() => ({ search: { seniorId: undefined as string | undefined } }))
const layout = vi.hoisted(() => ({ device: 'desktop' as 'mobile' | 'tablet' | 'desktop' }))
const team = vi.hoisted(() => ({ isTeamless: false, isLoading: false }))

vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  return {
    ...real,
    useNavigate: () => vi.fn(),
    Link: ({
      to,
      params,
      children,
    }: {
      to: string
      params?: { userId: string }
      children?: React.ReactNode
    }) => <a href={params ? to.replace('$userId', params.userId) : to}>{children}</a>,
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
vi.mock('../use-wide-screen', () => ({ useWideScreen: () => false }))
vi.mock('@/hooks/use-active-team', () => ({ useActiveTeam: () => ({ team: null, ...team }) }))
vi.mock('@/lib/meeting-recorder-api', () => ({
  useUnmatchedInterviewRecordings: (enabled: boolean) => ({ data: enabled ? [] : undefined }),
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

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn(), patch: vi.fn(), post: vi.fn() } }))
vi.mock('@/context/auth', () => ({ useAuth: vi.fn() }))

/** Every request the page hands the REAL move hook. */
const requests = vi.hoisted(() => ({ move: [] as object[], hire: [] as object[] }))
vi.mock('../use-interview-move', async (orig) => {
  const real = await orig<typeof import('../use-interview-move')>()
  return {
    useInterviewMove: (options: Parameters<typeof real.useInterviewMove>[0]) => {
      const hook = real.useInterviewMove(options)
      return {
        ...hook,
        move: (request: Parameters<typeof hook.move>[0]) => {
          requests.move.push(request)
          return hook.move(request)
        },
        hire: (...args: Parameters<typeof hook.hire>) => {
          requests.hire.push(args[0])
          return hook.hire(...args)
        },
      }
    },
  }
})

type StubCard = { id: string; stage: string; seniorId: string }

const seen = vi.hoisted(() => ({
  columns: {} as Record<string, string[]>,
  list: undefined as string[] | undefined,
  detail: undefined as
    undefined | { onClose: () => void; onStageClick: () => void; showSenior: boolean },
  create: undefined as undefined | { defaultSeniorId: string },
  picker: undefined as
    | undefined
    | {
        open: boolean
        current: string
        companyName?: string
        onPick: (stage: string) => void
        onOpenChange: (open: boolean) => void
      },
  confirm: undefined as undefined | { onConfirm: () => void },
  hire: undefined as
    | undefined
    | { companyName: string; onHire: (project: Record<string, unknown>) => Promise<unknown> },
}))

function CardButtons({
  card,
  onOpen,
  onMove,
}: {
  card: StubCard
  onOpen: (c: StubCard) => void
  onMove?: ((c: StubCard) => void) | undefined
}) {
  return (
    <span>
      <button type="button" data-testid={`open-${card.id}`} onClick={() => onOpen(card)} />
      {onMove && (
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
    isLoading?: boolean
  }) => {
    if (props.isLoading) return null
    seen.columns[props.stage] = props.interviews.map((i) => i.id)
    return (
      <div>
        {props.interviews.map((i) => (
          <CardButtons key={i.id} card={i} onOpen={props.onCardClick} onMove={props.onMove} />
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
    isLoading: boolean
  }) => {
    if (props.isLoading) return null
    seen.list = props.interviews.map((i) => i.id)
    return (
      <div>
        {props.interviews.map((i) => (
          <CardButtons key={i.id} card={i} onOpen={props.onOpen} onMove={props.onMove} />
        ))}
      </div>
    )
  },
}))

vi.mock('../components/InterviewDetailSheet', () => ({
  InterviewDetailSheet: (p: NonNullable<typeof seen.detail> & { interview: StubCard }) => {
    seen.detail = p
    return <div data-testid="interview-detail-sheet-stub" data-id={p.interview.id} />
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
  CreateProjectFromHiredDialog: (p: NonNullable<typeof seen.hire>) => {
    seen.hire = p
    return <div data-testid="create-project-from-hired-dialog-stub" data-company={p.companyName} />
  },
}))

vi.mock('../components/HireConfirmDialog', () => ({
  HireConfirmDialog: (p: NonNullable<typeof seen.confirm>) => {
    seen.confirm = p
    return <div data-testid="hire-confirm-dialog-stub" />
  },
}))

vi.mock('@/components/users/RejoinTeamDialog', () => ({
  RejoinTeamDialog: ({ open }: { open: boolean }) =>
    open ? <div data-testid="rejoin-team-dialog-stub" /> : null,
}))

import { toast } from 'sonner'
import { api } from '@/lib/axios'
import { useAuth } from '@/context/auth'
import { Route } from '../index'
import { interviewCardId } from '../focus-moved-card'

const InterviewsPage = Route.options.component as React.ComponentType

function renderPage() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={qc}>
      <InterviewsPage />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return qc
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

const BOARD_KEY = ['interviews', 'all']

/** GET answers: the seniors list and every board; a `null` answer is a failed request. */
function serve(board: Record<string, unknown>[] | null, seniors: unknown[] | null = [ANNA]) {
  vi.mocked(api.get).mockImplementation((url: string) => {
    if (url === '/interviews/seniors') {
      return seniors ? Promise.resolve({ data: seniors }) : Promise.reject(new Error('down'))
    }
    if (url.startsWith('/interviews?')) {
      return board ? Promise.resolve({ data: board }) : Promise.reject(new Error('down'))
    }
    return Promise.resolve({ data: [] })
  })
}

function asRole(role: string, id?: string) {
  vi.mocked(useAuth).mockReturnValue({
    user: { id, role },
    isLoading: false,
  } as ReturnType<typeof useAuth>)
}

const getCalls = (match: (url: string) => boolean) =>
  vi.mocked(api.get).mock.calls.filter(([url]) => match(url as string)).length
const boardGets = () => getCalls((url) => url.startsWith('/interviews?'))
const seniorsGets = () => getCalls((url) => url === '/interviews/seniors')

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

const PROJECT = { name: 'Proj', companyName: 'Acme', rate: 1500, currency: 'USD' }
const PROJECT_EXISTS = {
  response: {
    status: 409,
    data: { statusCode: 409, code: 'INTERVIEW_PROJECT_ALREADY_EXISTS', message: 'x' },
  },
}

beforeEach(async () => {
  vi.clearAllMocks()
  seen.columns = {}
  seen.list = undefined
  seen.detail = undefined
  seen.create = undefined
  seen.picker = undefined
  seen.confirm = undefined
  seen.hire = undefined
  requests.move = []
  requests.hire = []
  dnd.drop = undefined
  route.search = { seniorId: undefined }
  layout.device = 'desktop'
  team.isTeamless = false
  team.isLoading = false
  await loadCatalog('uk')
  vi.mocked(api.get).mockResolvedValue({ data: [] })
  asRole('ADMIN', 'admin-uuid-1')
})

describe('/interviews — the board columns', () => {
  it('leaves out a card whose stage the page does not know and still draws the rest', async () => {
    // catches: one unknown stage from a newer API crashing the whole board
    serve([card('i-1'), card('i-x', { stage: 'ON_HOLD' })])
    renderPage()
    await waitFor(() => expect(seen.columns.SUBMITTED).toEqual(['i-1']))
  })

  it('lists a column’s cards by position, not in the order the API sent them', async () => {
    // catches: a column drawn in answer order, which puts a dragged card back where it was
    serve([card('c', { position: 2 }), card('a', { position: 0 }), card('b', { position: 1 })])
    renderPage()
    await waitFor(() => expect(seen.columns.SUBMITTED).toEqual(['a', 'b', 'c']))
  })
})

describe('/interviews — the stage picker and the detail', () => {
  async function twoCards() {
    serve([card('i-1'), card('i-2', { stage: 'HR_SCREEN' })])
    vi.mocked(api.patch).mockReturnValue(new Promise(() => {}))
    renderPage()
    await waitFor(() => expect(seen.columns.HR_SCREEN).toEqual(['i-2']))
  }

  it('opens for the card whose menu was used, marks its stage and moves that card', async () => {
    // catches: the picker bound to another card, or marking «Подано» for every card
    await twoCards()
    await userEvent.setup().click(screen.getByTestId('move-i-2'))

    expect(screen.getByTestId('stage-picker-stub')).toBeInTheDocument()
    expect(seen.picker).toMatchObject({ current: 'HR_SCREEN', companyName: 'Co i-2' })
    act(() => seen.picker?.onPick('OFFER_RECEIVED'))
    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith('/interviews/i-2/move', {
        stage: 'OFFER_RECEIVED',
        position: 0,
      }),
    )
  })

  it('a sent move takes a lost focus to the heading when the card is not on the screen', async () => {
    await twoCards()
    await userEvent.setup().click(screen.getByTestId('move-i-2'))
    act(() => screen.getByTestId('move-i-2').blur())
    act(() => seen.picker?.onPick('OFFER_RECEIVED'))
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus())
  })

  it('a new move ends the focus search of the last one, and leaving the page ends its own', async () => {
    await twoCards()
    const user = userEvent.setup()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      for (const id of ['move-i-2', 'move-i-1']) {
        await user.click(screen.getByTestId(id))
        act(() => seen.picker?.onPick('OFFER_RECEIVED'))
        expect(vi.getTimerCount()).toBe(1)
      }

      cleanup()
      expect(vi.getTimerCount()).toBe(0)
      document.body.innerHTML = `<button id="${interviewCardId('i-1')}"></button>`
      vi.advanceTimersByTime(1000)
      expect(document.body).toHaveFocus()
    } finally {
      vi.useRealTimers()
      document.body.innerHTML = ''
    }
  })

  it('a move that is not sent leaves the focus alone', async () => {
    await twoCards()
    await userEvent.setup().click(screen.getByTestId('move-i-2'))
    act(() => screen.getByTestId('move-i-2').blur())
    // HIRED without a project opens a dialog first
    act(() => seen.picker?.onPick('HIRED'))
    await act(() => new Promise((done) => setTimeout(done, 120)))
    expect(document.body).toHaveFocus()
  })

  it('stays open on an open request and closes on a close request', async () => {
    // catches: a picker that closes on any change, or never closes
    await twoCards()
    await userEvent.setup().click(screen.getByTestId('move-i-1'))

    act(() => seen.picker?.onOpenChange(true))
    expect(screen.getByTestId('stage-picker-stub')).toBeInTheDocument()
    act(() => seen.picker?.onOpenChange(false))
    expect(screen.queryByTestId('stage-picker-stub')).toBeNull()
  })

  it('the detail’s stage button opens the picker for its card, and its close removes it', async () => {
    // catches: a dead stage button or close in the detail
    await twoCards()
    await userEvent.setup().click(screen.getByTestId('open-i-2'))
    expect(seen.detail?.showSenior).toBe(true)

    act(() => seen.detail?.onStageClick())
    expect(screen.getByTestId('stage-picker-stub')).toBeInTheDocument()
    expect(seen.picker?.companyName).toBe('Co i-2')

    act(() => seen.detail?.onClose())
    expect(screen.queryByTestId('interview-detail-sheet-stub')).toBeNull()
  })

  it('a SENIOR’s detail does not name the senior: it is his own card', async () => {
    // catches: the senior's own name repeated on every card he opens
    asRole('SENIOR', 'senior-uuid-1')
    serve([card('i-1', { seniorId: 'senior-uuid-1' })])
    renderPage()
    await userEvent.setup().click(await screen.findByTestId('open-i-1'))
    expect(seen.detail?.showSenior).toBe(false)
  })
})

describe('/interviews — the hire dialogs read the card', () => {
  it('names the dropped card, follows its live copy and falls back to the dropped copy', async () => {
    // catches: the dialog showing another card, a stale copy, or closing when the card leaves the board
    serve([card('i-0'), card('i-1', { stage: 'OFFER_RECEIVED' })])
    const qc = renderPage()
    await waitFor(() => expect(seen.columns.OFFER_RECEIVED).toEqual(['i-1']))
    await drop('i-1', 'HIRED')

    const dialog = await screen.findByTestId('create-project-from-hired-dialog-stub')
    expect(dialog).toHaveAttribute('data-company', 'Co i-1')

    act(() => {
      qc.setQueryData(BOARD_KEY, [
        card('i-0'),
        card('i-1', { stage: 'OFFER_RECEIVED', companyName: 'Renamed' }),
      ])
    })
    await waitFor(() =>
      expect(screen.getByTestId('create-project-from-hired-dialog-stub')).toHaveAttribute(
        'data-company',
        'Renamed',
      ),
    )

    act(() => {
      qc.setQueryData(BOARD_KEY, [card('i-0')])
    })
    await waitFor(() =>
      expect(screen.getByTestId('create-project-from-hired-dialog-stub')).toHaveAttribute(
        'data-company',
        'Co i-1',
      ),
    )
  })

  it('a drop between two hired cards sends the hire at that slot, and refreshes the projects', async () => {
    // catches: the drop slot lost between the drop and Save, so the card lands last
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    serve([
      card('h1', { stage: 'HIRED', createdProjectId: 'p-1' }),
      card('h2', { stage: 'HIRED', position: 1, createdProjectId: 'p-2' }),
      card('i-1', { stage: 'OFFER_RECEIVED' }),
    ])
    vi.mocked(api.patch).mockResolvedValueOnce({
      data: card('i-1', { stage: 'HIRED', createdProjectId: 'p-3' }),
    })
    renderPage()
    await waitFor(() => expect(seen.columns.HIRED).toEqual(['h1', 'h2']))
    await drop('i-1', 'h1')
    await screen.findByTestId('create-project-from-hired-dialog-stub')

    await act(async () => {
      await seen.hire?.onHire(PROJECT)
    })

    expect(api.patch).toHaveBeenCalledWith('/interviews/i-1/move', {
      stage: 'HIRED',
      position: 0,
      project: PROJECT,
    })
    expect(refreshesOf(invalidate, ['projects'])).toBeGreaterThanOrEqual(1)
    invalidate.mockRestore()
  })

  it('a menu move and its hire hand the hook no position at all', async () => {
    // catches: `position: undefined` in a request, which the optional-field contract does not allow
    asRole('SENIOR', 'senior-uuid-1')
    serve([card('i-1', { stage: 'OFFER_RECEIVED', seniorId: 'senior-uuid-1' })])
    vi.mocked(api.patch).mockReturnValue(new Promise(() => {}))
    renderPage()
    await userEvent.setup().click(await screen.findByTestId('move-i-1'))
    act(() => seen.picker?.onPick('HIRED'))
    await screen.findByTestId('hire-confirm-dialog-stub')

    await act(async () => seen.confirm?.onConfirm())

    expect(requests.move).toHaveLength(1)
    expect(requests.move[0]).not.toHaveProperty('position')
    expect(requests.hire).toHaveLength(1)
    expect(requests.hire[0]).not.toHaveProperty('position')
  })

  it('a confirm that failed can be pressed again and sends a second move', async () => {
    // catches: the double-click guard left set after a failure, so the dialog is stuck
    asRole('MANAGER', 'user-uuid-1')
    serve([card('i-1', { stage: 'OFFER_RECEIVED' })])
    vi.mocked(api.patch)
      .mockRejectedValueOnce(PROJECT_EXISTS)
      .mockReturnValueOnce(new Promise(() => {}))
    renderPage()
    await waitFor(() => expect(seen.columns.OFFER_RECEIVED).toEqual(['i-1']))
    await drop('i-1', 'HIRED')
    await screen.findByTestId('hire-confirm-dialog-stub')

    await act(async () => seen.confirm?.onConfirm())
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    await act(async () => seen.confirm?.onConfirm())

    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(2))
  })
})

describe('/interviews — the toolbar', () => {
  it('«Профіль» links to the profile of the board’s senior', async () => {
    // catches: a profile link with no user id in it
    route.search = { seniorId: 's-2' }
    serve([card('i-1', { seniorId: 's-2', seniorName: 'Bob' })], [ANNA, BOB])
    renderPage()
    expect(await screen.findByRole('link', { name: /Профіль/ })).toHaveAttribute(
      'href',
      '/profile/s-2',
    )
  })

  it('the create dialog stays closed until «Нова співбесіда» is pressed', async () => {
    // catches: the create form open on every visit
    serve([card('i-1')])
    renderPage()
    await waitFor(() => expect(seen.columns.SUBMITTED).toEqual(['i-1']))
    expect(screen.queryByTestId('create-interview-dialog-stub')).toBeNull()
  })

  it('a SENIOR the session knows no id for opens the form with no senior set', async () => {
    // catches: a made-up senior id prefilled into the create form
    asRole('SENIOR', undefined)
    renderPage()
    await userEvent.setup().click(await screen.findByRole('button', { name: /Нова співбесіда/ }))
    expect(seen.create?.defaultSeniorId).toBe('')
  })
})

describe('/interviews — a failed load and its retry', () => {
  it('ADMIN: the retry asks again only for the board that failed', async () => {
    // catches: a retry that also refetches the seniors list that loaded fine
    serve(null, [ANNA])
    renderPage()
    await screen.findByRole('alert')
    await waitFor(() => expect(seniorsGets()).toBe(1))

    await userEvent.setup().click(screen.getByRole('button', { name: /Спробувати ще раз/ }))

    await waitFor(() => expect(boardGets()).toBe(2))
    expect(seniorsGets()).toBe(1)
  })

  it('MANAGER: the retry asks again only for the seniors list that failed', async () => {
    // catches: a retry that also refetches the board that loaded fine
    asRole('MANAGER', 'user-uuid-1')
    serve([card('i-1')], null)
    renderPage()
    await screen.findByRole('alert')
    await waitFor(() => expect(boardGets()).toBe(1))

    await userEvent.setup().click(screen.getByRole('button', { name: /Спробувати ще раз/ }))

    await waitFor(() => expect(seniorsGets()).toBe(2))
    expect(boardGets()).toBe(1)
  })
})

describe('/interviews — the phone layout', () => {
  beforeEach(() => {
    layout.device = 'mobile'
  })

  it('marks «Подано» while the board has no answer yet', async () => {
    // catches: no chip marked until the board answers
    vi.mocked(api.get).mockReturnValue(new Promise(() => {}))
    renderPage()
    expect(await screen.findByRole('radio', { name: /Подано/ })).toHaveAttribute(
      'aria-checked',
      'true',
    )
  })

  it('a chip shows its stage’s cards', async () => {
    // catches: a chip press that changes nothing
    serve([card('i-1'), card('i-2', { stage: 'HR_SCREEN' })])
    renderPage()
    await waitFor(() => expect(seen.list).toEqual(['i-1']))

    await userEvent.setup().click(screen.getByRole('radio', { name: /HR-скринінг/ }))

    await waitFor(() => expect(seen.list).toEqual(['i-2']))
  })

  it('HR on «усі» gets the senior selector in the toolbar row', async () => {
    // catches: the toolbar row drawn only when there is a profile or an unmatched link
    asRole('HR', 'user-uuid-1')
    serve([card('i-1')], [ANNA, BOB])
    renderPage()
    expect(await screen.findByRole('combobox', { name: 'Сеньйор' })).toBeInTheDocument()
  })

  it('a SENIOR gets no empty toolbar row between the title and the chips', async () => {
    // catches: an empty padded row drawn when there is nothing to put in it
    asRole('SENIOR', 'senior-uuid-1')
    serve([card('i-1', { seniorId: 'senior-uuid-1' })])
    renderPage()
    const title = await screen.findByRole('heading', { level: 1, name: 'Співбесіди' })
    // the row has no role or text of its own: its absence is a sibling check
    // eslint-disable-next-line testing-library/no-node-access -- see above
    expect(title.nextElementSibling).toBe(screen.getByRole('radiogroup', { name: 'Стадія' }))
  })

  it('the FAB opens the create form and sits above the tab bar', async () => {
    // catches: a dead FAB, or one hidden behind the phone tab bar
    serve([card('i-1')])
    renderPage()
    const fab = await screen.findByRole('button', { name: 'Нова співбесіда' })
    expect(fab).toHaveAttribute('style', expect.stringContaining('--modal-bottom'))

    await userEvent.setup().click(fab)

    expect(screen.getByTestId('create-interview-dialog-stub')).toBeInTheDocument()
  })
})

describe('/interviews — a SENIOR without a team', () => {
  it('opens the team dialog only when asked', async () => {
    // catches: the team dialog popping up on arrival, or a dead button
    asRole('SENIOR', 'senior-uuid-1')
    team.isTeamless = true
    renderPage()
    const button = await screen.findByRole('button', { name: 'Створити або обрати команду' })
    expect(screen.queryByTestId('rejoin-team-dialog-stub')).toBeNull()

    await userEvent.setup().click(button)

    expect(screen.getByTestId('rejoin-team-dialog-stub')).toBeInTheDocument()
  })
})
