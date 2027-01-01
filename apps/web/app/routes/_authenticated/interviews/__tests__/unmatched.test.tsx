/**
 * Stage A L7: the unmatched recordings page (`/interviews/unmatched`) per the `unmatched-*`,
 * `unmatched-empty-*` and `error-*` frames. Renders the REAL page through `Route.options.component`
 * (the `index.test.tsx` pattern) with `api` mocked, so the query, the strict DTO parse and the
 * route-pending phases all run for real. `LinkRecordingDialog` is stubbed: its own behaviour has its
 * own tests, and the stub exposes the props this page hands it.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  MEETING_RECORDER_UNMATCHED_LIMIT,
  type MeetingRecorderUnmatchedRecordingDto,
} from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  return {
    ...real,
    useNavigate: () => vi.fn(),
    Link: ({
      children,
      to,
      ...rest
    }: { children?: React.ReactNode; to: string } & Record<string, unknown>) => (
      <a href={to} {...rest}>
        {children}
      </a>
    ),
    createFileRoute: (_path: string) => (options: Record<string, unknown>) => ({ options }),
  }
})

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn(), patch: vi.fn(), post: vi.fn() },
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { role: 'ADMIN' }, isLoading: false }),
}))

const dialog = vi.hoisted(() => ({ onLinked: undefined as (() => void) | undefined }))
vi.mock('../components/LinkRecordingDialog', () => ({
  LinkRecordingDialog: (props: {
    recordingId: string
    recordingTitle: string
    onLinked?: () => void
  }) => {
    dialog.onLinked = props.onLinked
    return (
      <div data-testid="link-dialog-stub" data-recording-id={props.recordingId}>
        {props.recordingTitle}
      </div>
    )
  },
}))

import { api } from '@/lib/axios'
import { Route } from '../unmatched'

const Page = Route.options.component as React.ComponentType

function recording(
  overrides: Partial<MeetingRecorderUnmatchedRecordingDto> = {},
): MeetingRecorderUnmatchedRecordingDto {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    interviewId: null,
    connectionId: '22222222-2222-4222-8222-222222222222',
    externalRecordingId: 'ext-1',
    revision: 1,
    title: 'Northwind Pay, технічна співбесіда',
    startedAt: '2026-11-17T12:05:00.000Z',
    endedAt: null,
    durationMs: null,
    provider: null,
    meetingId: null,
    meetingUrl: null,
    stageAtLink: null,
    matchedBy: 'unmatched',
    readiness: { complete: true, release: 'complete', pending: [] },
    linkedByUserId: null,
    linkedAt: null,
    lastEventAt: '2026-11-17T13:00:00.000Z',
    createdAt: '2026-11-17T13:00:00.000Z',
    updatedAt: '2026-11-17T13:00:00.000Z',
    ...overrides,
  }
}

const SECOND = recording({
  id: '33333333-3333-4333-8333-333333333333',
  externalRecordingId: 'ext-2',
  title: 'Співбесіда з HR, без назви',
  durationMs: 42 * 60_000,
  provider: 'Google Meet',
  meetingUrl: 'https://meet.example.test/abc-defg-hij',
  readiness: { complete: false, release: 'timeout', pending: ['analysis', 'artifact-delivery'] },
})

function renderPage() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const view = render(
    <QueryClientProvider client={qc}>
      <Page />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return { ...view, qc }
}

beforeAll(async () => {
  await loadCatalog('uk')
}, 30_000)

beforeEach(() => {
  vi.mocked(api.get).mockReset()
  dialog.onLinked = undefined
})

describe('unmatched recordings page', () => {
  it('names the page with an h1 and links back to /interviews as «Співбесіди»', async () => {
    // catches: losing the back control on the phone (the shell draws no chevron for this route)
    vi.mocked(api.get).mockResolvedValue({ data: [] })
    renderPage()
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Неприв’язані записи' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Співбесіди' })).toHaveAttribute('href', '/interviews')
  })

  it.each([
    [0, false],
    [1, true],
  ])('%i row(s) past the limit: says that older recordings exist = %s', async (extra, note) => {
    // catches: a cut list that looks complete, or the extra row shown as a recording
    const data = Array.from({ length: MEETING_RECORDER_UNMATCHED_LIMIT + extra }, (_, index) =>
      recording({ id: `11111111-1111-4111-8111-${String(index).padStart(12, '0')}` }),
    )
    vi.mocked(api.get).mockResolvedValue({ data })
    renderPage()
    // One title per row; `getAllByRole` over 500 rows is slow.
    expect(await screen.findAllByText('Northwind Pay, технічна співбесіда')).toHaveLength(
      MEETING_RECORDER_UNMATCHED_LIMIT,
    )
    expect(screen.queryAllByText(/Показано найновіші записи \(500\)/)).toHaveLength(note ? 1 : 0)
  })

  it('renders one list item per recording with title, date and both states', async () => {
    // catches: a row dropping the transcript/analysis state or rendering outside the list
    vi.mocked(api.get).mockResolvedValue({ data: [recording(), SECOND] })
    renderPage()
    const list = await screen.findByRole('list', { name: 'Неприв’язані записи' })
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    const first = items[0]!
    expect(within(first).getByText('Northwind Pay, технічна співбесіда')).toBeInTheDocument()
    expect(within(first).getByText('Транскрипт готовий')).toBeInTheDocument()
    expect(within(first).getByText('Аналіз готовий')).toBeInTheDocument()
    const when = new Intl.DateTimeFormat('uk', { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date('2026-11-17T12:05:00.000Z'),
    )
    expect(within(first).getByText(when)).toHaveAttribute('dateTime', '2026-11-17T12:05:00.000Z')
    const second = items[1]!
    expect(within(second).getByText('Аналіз обробляється')).toBeInTheDocument()
    expect(within(second).getByText('Доставка матеріалів триває')).toBeInTheDocument()
  })

  it('keeps duration, provider and the meeting link in a row', async () => {
    // catches: the redesign dropping the metadata an admin uses to pick the interview
    vi.mocked(api.get).mockResolvedValue({ data: [SECOND] })
    renderPage()
    const item = await screen.findByRole('listitem')
    expect(within(item).getByText('42 хв')).toBeInTheDocument()
    expect(within(item).getByText('Google Meet')).toBeInTheDocument()
    expect(within(item).getByRole('link', { name: /meet\.example\.test/ })).toHaveAttribute(
      'href',
      'https://meet.example.test/abc-defg-hij',
    )
  })

  it('announces loading with a status line while the skeleton shows', async () => {
    // catches: an aria-hidden skeleton with no spoken loading state
    vi.mocked(api.get).mockReturnValue(new Promise(() => {}))
    renderPage()
    expect(await screen.findByRole('status')).toHaveTextContent('Завантаження…')
  })

  it('in English the status line says that it loads, not that it uploads', async () => {
    onTestFinished(() => loadCatalog('uk'))
    await loadCatalog('en')
    vi.mocked(api.get).mockReturnValue(new Promise(() => {}))
    renderPage()
    expect(await screen.findByRole('status')).toHaveTextContent('Loading…')
  })

  it('draws three placeholder rows while loading', async () => {
    // catches: a loading state with no placeholder rows, only the spoken status line
    vi.mocked(api.get).mockReturnValue(new Promise(() => {}))
    renderPage()
    const status = await screen.findByRole('status')
    // placeholder rows carry no role or text; their count is the contract
    // eslint-disable-next-line testing-library/no-node-access -- see above
    const placeholders = status.nextElementSibling
    expect(placeholders).toHaveAttribute('aria-hidden')
    // eslint-disable-next-line testing-library/no-node-access -- see above
    expect(placeholders?.children).toHaveLength(3)
  })

  it('says the transcript is still processing while it is pending', async () => {
    // catches: a pending transcript shown as ready, which sends the admin to an empty transcript
    vi.mocked(api.get).mockResolvedValue({
      data: [
        recording({ readiness: { complete: false, release: 'timeout', pending: ['transcript'] } }),
      ],
    })
    renderPage()
    const item = await screen.findByRole('listitem')
    expect(within(item).getByText('Транскрипт обробляється')).toBeInTheDocument()
    expect(within(item).getByText('Аналіз готовий')).toBeInTheDocument()
  })

  it('shows no duration for a recording that has none', async () => {
    // catches: a made-up «1 хв» on a recording whose length is unknown
    vi.mocked(api.get).mockResolvedValue({ data: [recording()] })
    renderPage()
    const item = await screen.findByRole('listitem')
    expect(within(item).queryByText(/хв/)).not.toBeInTheDocument()
  })

  it('puts «Прив’язати» after the row content, never before the title or states', async () => {
    // catches: the button moving back onto the title's line (A1-5) or ahead of the content in reading order
    vi.mocked(api.get).mockResolvedValue({ data: [recording()] })
    renderPage()
    const button = await screen.findByRole('button', { name: 'Прив’язати' })
    const title = screen.getByText('Northwind Pay, технічна співбесіда')
    const states = screen.getByText('Аналіз готовий')
    for (const node of [title, states]) {
      expect(node.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
  })

  it('claims no match result, because the API sends none', async () => {
    // catches: a row that says a match was found, or searched for and not found
    vi.mocked(api.get).mockResolvedValue({ data: [recording()] })
    renderPage()
    expect(await screen.findByText('Аналіз готовий')).toBeInTheDocument()
    expect(screen.queryByText(/збіг/i)).not.toBeInTheDocument()
  })

  it('shows the empty state title and text when there are no recordings', async () => {
    // catches: the empty state losing its explanatory line or its heading
    vi.mocked(api.get).mockResolvedValue({ data: [] })
    renderPage()
    expect(
      await screen.findByRole('heading', { name: 'Неприв’язаних записів немає' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Кожен запис уже прив’язано до співбесіди.')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Неприв’язані записи' })).not.toBeInTheDocument()
  })

  it('shows an alert on load failure and «Повторити» refetches', async () => {
    // catches: the error block losing role=alert or the retry not calling the API again
    vi.mocked(api.get).mockRejectedValueOnce(new Error('boom'))
    renderPage()
    const alert = await screen.findByRole('alert')
    expect(
      within(alert).getByText('Не вдалося завантажити неприв’язані записи.'),
    ).toBeInTheDocument()
    vi.mocked(api.get).mockResolvedValueOnce({ data: [recording()] })
    fireEvent.click(within(alert).getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByText('Northwind Pay, технічна співбесіда')).toBeInTheDocument()
    expect(api.get).toHaveBeenCalledTimes(2)
  })

  it('keeps the loaded list when a background refetch fails', async () => {
    // catches: a failed refetch replacing recordings the user is working with by the error block
    vi.mocked(api.get).mockResolvedValueOnce({ data: [recording()] })
    const { qc } = renderPage()
    await screen.findByText('Northwind Pay, технічна співбесіда')
    vi.mocked(api.get).mockRejectedValueOnce(new Error('boom'))
    await act(async () => {
      await qc.refetchQueries()
      // the query tells the page about the failure one timer tick later
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(api.get).toHaveBeenCalledTimes(2)
    expect(screen.getByText('Northwind Pay, технічна співбесіда')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('«Прив’язати» opens the link dialog for that recording', async () => {
    // catches: the dialog opening for the wrong row (stale selection or index mix-up)
    vi.mocked(api.get).mockResolvedValue({ data: [recording(), SECOND] })
    renderPage()
    const buttons = await screen.findAllByRole('button', { name: 'Прив’язати' })
    expect(screen.queryByTestId('link-dialog-stub')).not.toBeInTheDocument()
    fireEvent.click(buttons[1]!)
    const stub = screen.getByTestId('link-dialog-stub')
    expect(stub).toHaveAttribute('data-recording-id', SECOND.id)
    expect(stub).toHaveTextContent('Співбесіда з HR, без назви')
  })

  it('moves focus to the next row’s «Прив’язати» after a link', async () => {
    // catches: focus lost to <body> when the linked row disappears (recoverFocus regression)
    vi.mocked(api.get).mockResolvedValue({ data: [recording(), SECOND] })
    renderPage()
    const buttons = await screen.findAllByRole('button', { name: 'Прив’язати' })
    fireEvent.click(buttons[0]!)
    act(() => dialog.onLinked?.())
    await waitFor(() => expect(buttons[1]).toHaveFocus())
  })
})
