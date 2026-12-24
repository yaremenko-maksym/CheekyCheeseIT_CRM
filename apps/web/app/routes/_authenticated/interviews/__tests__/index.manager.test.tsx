/**
 * manager-role plan PR 3b part 4 — the /interviews board for a MANAGER.
 *
 * The API (`GET /interviews/seniors`) lists a manager's readable seniors and
 * marks each one `canWrite` only when that senior is exclusively his. Every
 * write control on the board follows that per-senior flag, so a manager never
 * meets a button whose only gate is a 403.
 *
 * The board's child components are stubbed: these tests pin the props the
 * page hands them per role, not the children's own rendering.
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query'
import type { BoardSeniorDto, InterviewDto, SessionUser } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { expectRoutePendingPhases, skeletonOnScreen } from '@/test/route-pending'

const OWN = '00000000-0000-4000-8000-0000000000a1'
const SHARED = '00000000-0000-4000-8000-0000000000b1'

const { viewer, board, guard } = vi.hoisted(() => ({
  viewer: { role: 'MANAGER' as string, signedOut: false },
  // `seniors: null` keeps GET /interviews/seniors pending (no data yet)
  board: {
    seniorId: undefined as string | undefined,
    seniors: null as unknown[] | null,
    seniorsFail: false,
    interviews: 'ok' as 'ok' | 'pending' | 'fail',
    teamLoading: false,
  },
  guard: { roles: [] as string[] },
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: viewer.signedOut ? null : { id: 'viewer-1', role: viewer.role, displayName: 'Viewer' },
    isLoading: false,
  }),
}))

vi.mock('@/hooks/use-role-guard', () => ({
  useRoleGuard: (roles: string[]) => {
    guard.roles = roles
    return { denied: false, isLoading: false }
  },
}))

vi.mock('@/hooks/use-active-team', () => ({
  useActiveTeam: () => ({ isTeamless: false, isLoading: board.teamLoading }),
}))

vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  return {
    ...real,
    useNavigate: () => vi.fn(),
    Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
    createFileRoute: () => (options: unknown) => ({
      options,
      useSearch: () => ({ seniorId: board.seniorId }),
    }),
  }
})

// the desktop board: one layout is mounted per device class, and these tests pin the desktop one
vi.mock('@/hooks/use-device-class', () => ({ useDeviceClass: () => 'desktop' }))
vi.mock('../use-wide-screen', () => ({ useWideScreen: () => false }))
vi.mock('@/lib/meeting-recorder-api', () => ({
  useUnmatchedInterviewRecordings: () => ({ data: undefined }),
}))

vi.mock('../components/KanbanColumn', () => ({
  KanbanBoard: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  KanbanColumn: ({
    stage,
    interviews,
    onCardClick,
    canDrag,
    isLoading,
  }: {
    stage: string
    interviews: InterviewDto[]
    onCardClick: (i: InterviewDto) => void
    canDrag: boolean | ((i: InterviewDto) => boolean)
    isLoading?: boolean
  }) =>
    isLoading ? (
      <div className="animate-pulse" />
    ) : (
      <div data-testid={`column-${stage}`}>
        {interviews.map((i) => (
          <button
            key={i.id}
            data-can-drag={String(typeof canDrag === 'function' ? canDrag(i) : canDrag)}
            onClick={() => onCardClick(i)}
          >
            {i.companyName}
          </button>
        ))}
      </div>
    ),
  InterviewCardStatic: () => null,
}))

vi.mock('../components/InterviewDetailSheet', () => ({
  InterviewDetailSheet: (p: Record<string, unknown>) => (
    <div
      data-testid="detail-sheet"
      data-can-edit={String(p.canEdit)}
      data-can-view-recordings={String(p.canViewRecordings)}
      data-can-delete={String(p.canDelete)}
      data-can-move={String(p.canMove)}
    />
  ),
}))

vi.mock('../components/StagePicker', () => ({ StagePicker: () => null }))
vi.mock('../components/HireConfirmDialog', () => ({ HireConfirmDialog: () => null }))

vi.mock('../components/CreateInterviewDialog', () => ({
  CreateInterviewDialog: ({ seniors }: { seniors: { id: string; displayName: string }[] }) => (
    <ul data-testid="create-dialog-seniors">
      {seniors.map((s) => (
        <li key={s.id}>{s.displayName}</li>
      ))}
    </ul>
  ),
}))

vi.mock('../components/CreateProjectFromHiredDialog', () => ({
  CreateProjectFromHiredDialog: () => null,
}))

const SENIORS: BoardSeniorDto[] = [
  { id: OWN, displayName: 'Own Senior', avatarUrl: null, avatarDocumentId: null, canWrite: true },
  {
    id: SHARED,
    displayName: 'Shared Senior',
    avatarUrl: null,
    avatarDocumentId: null,
    canWrite: false,
  },
]

function makeInterview(seniorId: string): InterviewDto {
  return {
    id: `00000000-0000-4000-8000-0000000000${seniorId === OWN ? 'c1' : 'c2'}`,
    seniorId,
    companyName: seniorId === OWN ? 'Own Co' : 'Shared Co',
    stage: 'SUBMITTED',
    position: 0,
  } as InterviewDto
}

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) => {
      if (url === '/interviews/seniors' && board.seniorsFail)
        return Promise.reject(new Error('seniors are down'))
      if (url === '/interviews/seniors')
        return board.seniors ? Promise.resolve({ data: board.seniors }) : new Promise(() => {})
      if (url.startsWith('/interviews?') && board.interviews === 'pending')
        return new Promise(() => {})
      if (url.startsWith('/interviews?') && board.interviews === 'fail')
        return Promise.reject(new Error('interviews are down'))
      const seniorId = new URLSearchParams(url.split('?')[1]).get('seniorId')
      // the union of the readable boards: both seniors' cards
      if (url.startsWith('/interviews?') && seniorId === 'all')
        return Promise.resolve({ data: [makeInterview(OWN), makeInterview(SHARED)] })
      if (url.startsWith('/interviews?') && seniorId)
        return Promise.resolve({ data: [makeInterview(seniorId)] })
      return Promise.resolve({ data: [] })
    }),
    patch: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

import { api } from '@/lib/axios'
import { Route } from '../index'

function renderBoard(
  role: SessionUser['role'],
  seniorId?: string,
  cachedSeniors?: BoardSeniorDto[],
) {
  viewer.role = role
  board.seniorId = seniorId
  const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
    .component
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  // a list left in the cache by an earlier session in the same tab
  if (cachedSeniors) qc.setQueryData(['interviews', 'seniors'], cachedSeniors)
  const view = render(
    <QueryClientProvider client={qc}>
      <Page />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return { ...view, qc }
}

async function openCard(name: string) {
  await userEvent.setup().click(await screen.findByRole('button', { name }))
  return screen.getByTestId('detail-sheet')
}

const NEW_INTERVIEW = /Нова співбесіда/
const LOAD_ERROR = 'Не вдалося завантажити співбесіди'
const RETRY = 'Спробувати ще раз'

/** Whether the card's drag handle is on, read from the column stub. */
const dragOf = async (name: string) =>
  (await screen.findByRole('button', { name })).getAttribute('data-can-drag')

beforeEach(async () => {
  await loadCatalog('uk')
  viewer.signedOut = false
  board.seniors = SENIORS
  board.seniorsFail = false
  board.interviews = 'ok'
  board.teamLoading = false
  vi.mocked(api.get).mockClear()
})

describe('/interviews — MANAGER on his exclusive senior', () => {
  it('gets the board selector, the create button and drag', async () => {
    renderBoard('MANAGER', OWN)
    expect(await dragOf('Own Co')).toBe('true')
    expect(screen.getByRole('combobox')).toHaveValue(OWN)
    expect(screen.getByRole('button', { name: NEW_INTERVIEW })).toBeInTheDocument()
  })

  it('opens a card he may edit and move, but not delete', async () => {
    renderBoard('MANAGER', OWN)
    const sheet = await openCard('Own Co')
    expect(sheet).toHaveAttribute('data-can-edit', 'true')
    expect(sheet).toHaveAttribute('data-can-move', 'true')
    expect(sheet).toHaveAttribute('data-can-delete', 'false')
    // the recordings list API does not admit a MANAGER
    expect(sheet).toHaveAttribute('data-can-view-recordings', 'false')
  })

  it('offers only his exclusive seniors in the create dialog', async () => {
    renderBoard('MANAGER', OWN)
    await userEvent.setup().click(await screen.findByRole('button', { name: NEW_INTERVIEW }))
    const list = screen.getByTestId('create-dialog-seniors')
    expect(within(list).getByText('Own Senior')).toBeInTheDocument()
    expect(within(list).queryByText('Shared Senior')).not.toBeInTheDocument()
  })
})

describe('/interviews — MANAGER on a shared senior (read-only)', () => {
  it('sees the board but no create button and no drag', async () => {
    renderBoard('MANAGER', SHARED)
    expect(await dragOf('Shared Co')).toBe('false')
    expect(screen.queryByRole('button', { name: NEW_INTERVIEW })).not.toBeInTheDocument()
  })

  it('opens a card with every write control off', async () => {
    renderBoard('MANAGER', SHARED)
    const sheet = await openCard('Shared Co')
    expect(sheet).toHaveAttribute('data-can-edit', 'false')
    expect(sheet).toHaveAttribute('data-can-move', 'false')
    expect(sheet).toHaveAttribute('data-can-delete', 'false')
  })

  it('a missing senior in the list counts as read-only', async () => {
    renderBoard('MANAGER', '00000000-0000-4000-8000-0000000000ff')
    expect(await screen.findByRole('combobox')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: NEW_INTERVIEW })).not.toBeInTheDocument()
  })
})

// «усі»: one board holds cards of seniors he writes and of seniors he only reads, so every write
// control follows the card's own senior, never the board.
describe('/interviews — MANAGER on all his boards at once', () => {
  it('opens on «усі» and drags only the cards of his exclusive seniors', async () => {
    renderBoard('MANAGER')
    expect(await dragOf('Own Co')).toBe('true')
    expect(await dragOf('Shared Co')).toBe('false')
    expect(screen.getByRole('combobox')).toHaveValue('all')
    expect(api.get).toHaveBeenCalledWith('/interviews?seniorId=all')
  })

  it('edits and moves a card of his own senior, and only reads a shared one', async () => {
    renderBoard('MANAGER')
    const own = await openCard('Own Co')
    expect(own).toHaveAttribute('data-can-edit', 'true')
    expect(own).toHaveAttribute('data-can-move', 'true')
    expect(own).toHaveAttribute('data-can-delete', 'false')

    const shared = await openCard('Shared Co')
    expect(shared).toHaveAttribute('data-can-edit', 'false')
    expect(shared).toHaveAttribute('data-can-move', 'false')
    expect(shared).toHaveAttribute('data-can-delete', 'false')
  })

  it('creates only for his exclusive seniors', async () => {
    renderBoard('MANAGER')
    await userEvent.setup().click(await screen.findByRole('button', { name: NEW_INTERVIEW }))
    const list = screen.getByTestId('create-dialog-seniors')
    expect(within(list).getByText('Own Senior')).toBeInTheDocument()
    expect(within(list).queryByText('Shared Senior')).not.toBeInTheDocument()
  })

  it('with no senior of his own gets no create button and no drag', async () => {
    board.seniors = SENIORS.map((s) => ({ ...s, canWrite: false }))
    renderBoard('MANAGER')
    expect(await dragOf('Own Co')).toBe('false')
    expect(await dragOf('Shared Co')).toBe('false')
    expect(screen.queryByRole('button', { name: NEW_INTERVIEW })).not.toBeInTheDocument()
  })
})

describe('/interviews — other roles keep their rights', () => {
  it('HR keeps drag, edit, move and delete', async () => {
    renderBoard('HR', SHARED)
    const sheet = await openCard('Shared Co')
    expect(await dragOf('Shared Co')).toBe('true')
    expect(screen.getByRole('combobox')).toHaveValue(SHARED)
    expect(sheet).toHaveAttribute('data-can-edit', 'true')
    expect(sheet).toHaveAttribute('data-can-move', 'true')
    expect(sheet).toHaveAttribute('data-can-delete', 'true')
    expect(sheet).toHaveAttribute('data-can-view-recordings', 'true')
  })

  it('HR on «усі» drags every card', async () => {
    renderBoard('HR')
    expect(await dragOf('Own Co')).toBe('true')
    expect(await dragOf('Shared Co')).toBe('true')
    expect(screen.getByRole('combobox')).toHaveValue('all')
  })

  it('SENIOR edits and moves his own board but neither drags nor deletes', async () => {
    renderBoard('SENIOR')
    const sheet = await openCard('Shared Co')
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    expect(await dragOf('Shared Co')).toBe('false')
    expect(sheet).toHaveAttribute('data-can-edit', 'true')
    expect(sheet).toHaveAttribute('data-can-move', 'true')
    expect(sheet).toHaveAttribute('data-can-delete', 'false')
  })
})

describe('/interviews — the board picker and the seniors list per role', () => {
  it('the role guard admits a MANAGER', () => {
    renderBoard('MANAGER', OWN)
    expect(guard.roles).toContain('MANAGER')
  })

  it('renders with no session user yet, without a picker', async () => {
    viewer.signedOut = true
    renderBoard('MANAGER')
    await Promise.resolve()
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
  })

  it('ADMIN with seniors gets the picker, drag and move', async () => {
    renderBoard('ADMIN', SHARED)
    const sheet = await openCard('Shared Co')
    expect(screen.getByRole('combobox')).toHaveValue(SHARED)
    expect(await dragOf('Shared Co')).toBe('true')
    expect(sheet).toHaveAttribute('data-can-move', 'true')
  })

  it('ADMIN with an empty seniors list gets no picker', async () => {
    board.seniors = []
    renderBoard('ADMIN')
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith('/interviews/seniors'))
    await Promise.resolve()
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
  })

  it('ADMIN gets no picker while the seniors list is still loading', async () => {
    board.seniors = null
    renderBoard('ADMIN')
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith('/interviews/seniors'))
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
  })

  it('HR with no seniors still gets the picker', async () => {
    board.seniors = []
    renderBoard('HR')
    expect(await screen.findByRole('combobox')).toBeInTheDocument()
  })

  it('SENIOR never asks for the seniors list', async () => {
    renderBoard('SENIOR')
    expect(await screen.findByRole('button', { name: 'Shared Co' })).toBeInTheDocument()
    expect(api.get).not.toHaveBeenCalledWith('/interviews/seniors')
  })

  it('SENIOR gets no picker, even from a list cached by an earlier session', async () => {
    renderBoard('SENIOR', undefined, SENIORS)
    expect(await screen.findByRole('button', { name: 'Shared Co' })).toBeInTheDocument()
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
  })
})

// A MANAGER's write rights come from the seniors list, so only his board waits for it. ADMIN and HR
// write everywhere: their board does not wait for the selector's list, nor hide when it fails.
describe('/interviews — the MANAGER board waits for the seniors list his rights come from', () => {
  const boardOnScreen = () => screen.queryByTestId('column-SUBMITTED') !== null
  const settled = () => waitFor(() => expect(skeletonOnScreen()).toBe(false))

  it('MANAGER sees a skeleton, never empty columns, while the list loads', async () => {
    board.seniors = null
    renderBoard('MANAGER')
    expect(boardOnScreen()).toBe(false)
    await expectRoutePendingPhases()
    expect(boardOnScreen()).toBe(false)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each(['ADMIN', 'HR'] as const)('%s sees the cards while the list loads', async (role) => {
    board.seniors = null
    renderBoard(role)
    expect(await screen.findByRole('button', { name: 'Own Co' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('an offline list (request paused, not sent) is still a skeleton, not empty columns', async () => {
    onlineManager.setOnline(false)
    try {
      renderBoard('MANAGER')
      await expectRoutePendingPhases()
      expect(boardOnScreen()).toBe(false)
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('MANAGER gets the error when the list fails, and the retry opens the board', async () => {
    board.seniorsFail = true
    renderBoard('MANAGER')
    expect(await screen.findByRole('alert')).toHaveTextContent(LOAD_ERROR)
    expect(boardOnScreen()).toBe(false)
    expect(skeletonOnScreen()).toBe(false)

    board.seniorsFail = false
    await userEvent.setup().click(screen.getByRole('button', { name: RETRY }))
    expect(await screen.findByRole('button', { name: 'Own Co' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each(['ADMIN', 'HR'] as const)('%s keeps the board when the list fails', async (role) => {
    board.seniorsFail = true
    const { qc } = renderBoard(role)
    await waitFor(() =>
      expect(qc.getQueryState(['interviews', 'seniors'])).toMatchObject({ status: 'error' }),
    )
    expect(await screen.findByRole('button', { name: 'Own Co' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each(['ADMIN', 'HR', 'MANAGER'] as const)(
    '%s with a list that loaded empty keeps the normal board',
    async (role) => {
      board.seniors = []
      renderBoard(role)
      expect(await screen.findByTestId('column-SUBMITTED')).toBeInTheDocument()
      expect(screen.queryByRole('alert')).toBeNull()
      expect(skeletonOnScreen()).toBe(false)
    },
  )

  it.each([
    ['a list with seniors', SENIORS],
    ['an empty list', []],
  ])('a failed refetch over %s keeps the MANAGER board', async (_name, cached) => {
    board.seniorsFail = true
    const { qc } = renderBoard('MANAGER', undefined, cached)
    void qc.refetchQueries({ queryKey: ['interviews', 'seniors'] })
    await waitFor(() =>
      expect(qc.getQueryState(['interviews', 'seniors'])).toMatchObject({ status: 'error' }),
    )
    await settled()
    expect(boardOnScreen()).toBe(true)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('an ADMIN board named in the URL does not wait for the list, nor hide when it fails', async () => {
    board.seniors = null
    const { unmount } = renderBoard('ADMIN', OWN)
    expect(await screen.findByRole('button', { name: 'Own Co' })).toBeInTheDocument()
    unmount()

    board.seniorsFail = true
    const { qc } = renderBoard('ADMIN', OWN)
    await waitFor(() =>
      expect(qc.getQueryState(['interviews', 'seniors'])).toMatchObject({ status: 'error' }),
    )
    expect(await screen.findByRole('button', { name: 'Own Co' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a SENIOR, who never asks for the list, gets his board at once', async () => {
    board.seniorsFail = true
    renderBoard('SENIOR')
    expect(await screen.findByRole('button', { name: 'Shared Co' })).toBeInTheDocument()
    expect(api.get).not.toHaveBeenCalledWith('/interviews/seniors')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a viewer who does not ask for the list does not wait for it', () => {
    viewer.signedOut = true
    renderBoard('MANAGER')
    expect(boardOnScreen()).toBe(true)
    expect(api.get).not.toHaveBeenCalledWith('/interviews/seniors')
  })
})

describe('/interviews — the board waits for the interviews themselves', () => {
  const EVERYONE = ['ADMIN', 'HR', 'MANAGER', 'SENIOR'] as const
  // `GET /interviews` answers a SENIOR with his own board, so his mocked card is the shared one
  const cardOf = (role: (typeof EVERYONE)[number]) => (role === 'SENIOR' ? 'Shared Co' : 'Own Co')
  const keyOf = (role: (typeof EVERYONE)[number]) => [
    'interviews',
    role === 'SENIOR' ? 'viewer-1' : 'all',
  ]
  const boardOnScreen = () => screen.queryByTestId('column-SUBMITTED') !== null
  const interviewCalls = () =>
    vi.mocked(api.get).mock.calls.filter(([url]) => url.startsWith('/interviews?')).length

  it.each(EVERYONE)('%s sees a skeleton, never empty columns, while they load', async (role) => {
    board.interviews = 'pending'
    renderBoard(role)
    await waitFor(() => expect(interviewCalls()).toBe(1))
    await waitFor(() => expect(skeletonOnScreen()).toBe(true))
    expect(boardOnScreen()).toBe(false)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('offline interviews (request paused, not sent) are still a skeleton', async () => {
    onlineManager.setOnline(false)
    try {
      renderBoard('SENIOR')
      await expectRoutePendingPhases()
      expect(boardOnScreen()).toBe(false)
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it.each(EVERYONE)(
    '%s gets the error when they fail, and the retry opens the board',
    async (role) => {
      board.interviews = 'fail'
      renderBoard(role)
      expect(await screen.findByRole('alert')).toHaveTextContent(LOAD_ERROR)
      expect(boardOnScreen()).toBe(false)
      expect(skeletonOnScreen()).toBe(false)

      board.interviews = 'ok'
      await userEvent.setup().click(screen.getByRole('button', { name: RETRY }))
      expect(await screen.findByRole('button', { name: cardOf(role) })).toBeInTheDocument()
      expect(screen.queryByRole('alert')).toBeNull()
    },
  )

  it.each(EVERYONE)('%s keeps the cards when a background refetch fails', async (role) => {
    const { qc } = renderBoard(role)
    await screen.findByRole('button', { name: cardOf(role) })

    board.interviews = 'fail'
    await qc.refetchQueries({ queryKey: keyOf(role) })
    expect(qc.getQueryState(keyOf(role))).toMatchObject({ status: 'error' })
    expect(screen.getByRole('button', { name: cardOf(role) })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(skeletonOnScreen()).toBe(false)
  })

  it('a SENIOR whose team is not known yet waits: the API refuses a board without a team', async () => {
    board.interviews = 'fail'
    board.teamLoading = true
    const { qc, rerender } = renderBoard('SENIOR')
    await waitFor(() =>
      expect(qc.getQueryState(keyOf('SENIOR'))).toMatchObject({ status: 'error' }),
    )
    await waitFor(() => expect(skeletonOnScreen()).toBe(true))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(boardOnScreen()).toBe(false)

    board.teamLoading = false
    const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
      .component
    rerender(
      <QueryClientProvider client={qc}>
        <Page />
      </QueryClientProvider>,
    )
    expect(await screen.findByRole('alert')).toBeInTheDocument()
  })

  it.each(['ADMIN', 'HR', 'MANAGER'] as const)(
    '%s, who has no team of their own, does not wait for one to see the error',
    async (role) => {
      board.interviews = 'fail'
      board.teamLoading = true
      renderBoard(role)
      expect(await screen.findByRole('alert')).toBeInTheDocument()
    },
  )

  it('a SENIOR sees the cards without waiting for the team', async () => {
    board.teamLoading = true
    renderBoard('SENIOR')
    expect(await screen.findByRole('button', { name: 'Shared Co' })).toBeInTheDocument()
  })
})
