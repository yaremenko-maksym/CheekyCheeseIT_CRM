/**
 * PR #1526 (ACCOUNTANT removal) — `RejoinTeamDialog` CREATE_NEW submit path.
 * The accountant picker is gone, so the payload is `{ teamMode, hrIds }` only.
 * When the workspace has exactly one active HR, that HR is preselected once the
 * HR list arrives (it loads after the dialog opens), and «Зберегти» posts it.
 * The list is `GET /teams/hr-options`: a SENIOR gets 403 from `GET /users` (backlog 554).
 *
 * Mocked at the boundaries only (axios, toast); react-query is real.
 */
import { act, cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) =>
      Promise.resolve({
        data:
          url === '/teams/rejoin-options'
            ? session.teams
            : url === '/teams/hr-options'
              ? [{ id: '11111111-1111-4111-8111-111111111111', displayName: 'Olena HR' }]
              : [],
      }),
    ),
    post: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

const session = vi.hoisted(() => ({ me: 's1', cookie: 's1', teams: [] as unknown[] }))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: session.me ? { id: session.me } : null }),
  isStillSignedInAs: (_: unknown, id: string) => Promise.resolve(id === session.cookie),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { api } from '@/lib/axios'
import { toast } from 'sonner'
import { clearSnackbars } from '@/lib/undo-toast'
import { sendRequest } from '@/lib/user-writes'
import { feedback } from '@/test/feedback'
import { RejoinTeamDialog } from '../RejoinTeamDialog'

function renderDialog() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const onClose = vi.fn()
  const ui = (open: boolean) => (
    <QueryClientProvider client={qc}>
      <RejoinTeamDialog open={open} onClose={onClose} />
    </QueryClientProvider>
  )
  const view = render(ui(true), { wrapper: I18nTestProvider })
  return { qc, onClose, reopen: (open: boolean) => view.rerender(ui(open)) }
}

describe('RejoinTeamDialog — CREATE_NEW submit', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    vi.mocked(api.post).mockReset().mockResolvedValue({ data: {} })
    session.me = session.cookie = 's1'
    session.teams = []
    clearSnackbars()
    // An answered request of the same person: nothing of the last test may still run.
    await sendRequest('rejoin-team s1', async () => {})
    vi.mocked(toast.error).mockClear()
  })

  it('the only active HR is preselected after the HR list loads and is posted', async () => {
    renderDialog()
    await waitFor(() => expect(screen.getByText('Olena HR')).toBeInTheDocument())
    expect(api.get).not.toHaveBeenCalledWith('/users')

    fireEvent.click(screen.getByTestId('rejoin-team-submit'))

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/users/me/rejoin-team', {
        teamMode: 'CREATE_NEW',
        hrIds: ['11111111-1111-4111-8111-111111111111'],
      }),
    )
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('nobody signed in yet: it opens all the same', async () => {
    session.me = ''
    renderDialog()
    expect(await screen.findByText('Olena HR')).toBeInTheDocument()
  })

  it('a team of a DROP is asked for by name', async () => {
    session.teams = [{ id: 't1', name: 'Команда Бета' }]
    renderDialog()
    const join = screen.getByTestId('rejoin-team-mode-join-drop')
    await waitFor(() => expect(join).toBeEnabled())
    fireEvent.click(join)
    expect(await screen.findByTestId('rejoin-drop-team-trigger')).toHaveTextContent(
      'Оберіть команду',
    )
  })

  // SR-M-1 (PR #1857): a paused request went out later, under whoever was signed in by then.
  describe('what is not sent', () => {
    afterEach(() => onlineManager.setOnline(true))
    const press = async () => {
      await screen.findByText('Olena HR')
      fireEvent.click(screen.getByTestId('rejoin-team-submit'))
    }
    const FAILED = 'Не вдалося приєднатися до команди. Спробуйте ще раз трохи пізніше.'

    it('offline: refused at once, and nothing goes after the connection is back', async () => {
      const { qc, onClose } = renderDialog()
      await screen.findByText('Olena HR')
      act(() => onlineManager.setOnline(false))
      await press()
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledExactlyOnceWith(
          'Немає з’єднання, нічого не надіслано. Спробуйте ще раз, коли воно з’явиться.',
        ),
      )
      await act(async () => {
        onlineManager.setOnline(true)
        await qc.resumePausedMutations()
      })
      expect(api.post).not.toHaveBeenCalled()
      expect(onClose).not.toHaveBeenCalled()
    })

    it('another account in the cookie by now', async () => {
      renderDialog()
      session.cookie = 's2'
      await press()
      await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(FAILED))
      expect(api.post).not.toHaveBeenCalled()
    })

    it('another account, and the page knows it: the dialog is of who opened it', async () => {
      const { reopen } = renderDialog()
      await screen.findByText('Olena HR')
      session.me = session.cookie = 's2'
      reopen(true)
      await press()
      await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(FAILED))
      expect(api.post).not.toHaveBeenCalled()
      // Opened anew it is theirs.
      reopen(false)
      reopen(true)
      await press()
      await waitFor(() => expect(api.post).toHaveBeenCalledOnce())
    })

    it('a second one while the first may still run', async () => {
      vi.mocked(api.post).mockRejectedValue(new Error('Network Error'))
      renderDialog()
      await press()
      const UNKNOWN = [
        'Невідомо, чи зміни збережено',
        { description: 'Запит ще може виконуватися. Зачекайте хвилину і збережіть ще раз.' },
      ]
      await waitFor(() => expect(vi.mocked(toast.error).mock.calls).toEqual([UNKNOWN]))
      await press()
      await waitFor(() => expect(vi.mocked(toast.error).mock.calls).toEqual([UNKNOWN, UNKNOWN]))
      expect(api.post).toHaveBeenCalledOnce()
    })
  })

  // R2-DS-L-3
  it('while it runs the button says it waits, keeps the focus and its label, and sends no second one', async () => {
    let done: (answer: unknown) => void = () => undefined
    vi.mocked(api.post).mockImplementation(() => new Promise((resolve) => (done = resolve)))
    const { onClose } = renderDialog()
    await screen.findByText('Olena HR')
    const save = screen.getByTestId('rejoin-team-submit')
    expect(save).not.toHaveAttribute('aria-busy')
    act(() => save.focus())
    fireEvent.click(save)
    await waitFor(() => expect(save).toHaveAttribute('aria-busy', 'true'))
    expect(save).toHaveAttribute('aria-disabled', 'true')
    expect(save).toHaveTextContent(/^Зберегти$/)
    expect(save).toHaveFocus()
    await act(async () => void fireEvent.click(save))
    expect(toast.error).not.toHaveBeenCalled()
    done({ data: {} })
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.post).toHaveBeenCalledOnce()
  })

  it('done: every list with teams in it is asked again, and the dialog closes', async () => {
    const { qc, onClose } = renderDialog()
    const asked = vi.spyOn(qc, 'invalidateQueries')
    await screen.findByText('Olena HR')
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(asked.mock.calls.map(([filter]) => filter?.queryKey)).toEqual([
      ['teams'],
      ['team'],
      ['projects'],
      ['interviews'],
      ['users'],
      ['users-admin'],
      ['auth', 'me'],
    ])
    expect(feedback().map(({ message }) => message.message)).toEqual(['Команду оновлено'])
  })

  it('keeps the HR list under its own key of the teams family', async () => {
    const { qc } = renderDialog()
    await waitFor(() => expect(screen.getByText('Olena HR')).toBeInTheDocument())

    expect(qc.getQueryData(['teams', 'hr-options'])).toEqual([
      { id: '11111111-1111-4111-8111-111111111111', displayName: 'Olena HR' },
    ])
  })
})

describe('RejoinTeamDialog — JOIN_DROP_TEAM', () => {
  const TEAM = { id: '22222222-2222-4222-8222-222222222222', name: 'Команда Бета' }
  const EMPTY = 'Немає вільної команди дропа, у якій ви були сеньйором.'
  const answer = (dropTeams: () => Promise<unknown>) =>
    vi
      .mocked(api.get)
      .mockImplementation(((url: string) =>
        url === '/teams/rejoin-options'
          ? dropTeams()
          : Promise.resolve({ data: [] })) as typeof api.get)

  beforeEach(async () => {
    await loadCatalog('uk')
    vi.mocked(api.get).mockClear()
    vi.mocked(api.post).mockClear()
    vi.mocked(toast.success).mockClear()
    vi.mocked(toast.error).mockClear()
    session.me = session.cookie = 's1'
    // An answered request of the same person: nothing of the last test may still run.
    await sendRequest('rejoin-team s1', async () => {})
  })

  it('offers the teams the rejoin accepts and posts the chosen one', async () => {
    answer(() => Promise.resolve({ data: [TEAM] }))
    const { qc } = renderDialog()
    const join = screen.getByTestId('rejoin-team-mode-join-drop')
    expect(join).toBeDisabled()
    expect(screen.queryByText(EMPTY)).not.toBeInTheDocument()
    await waitFor(() => expect(join).toBeEnabled())
    expect(qc.getQueryData(['teams', 'rejoin-options'])).toEqual([TEAM])
    expect(api.get).not.toHaveBeenCalledWith('/teams')

    fireEvent.click(join)
    fireEvent.keyDown(await screen.findByTestId('rejoin-drop-team-trigger'), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('option', { name: TEAM.name }))
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/users/me/rejoin-team', {
        teamMode: 'JOIN_DROP_TEAM',
        dropTeamId: TEAM.id,
      }),
    )
  })

  it('reads the list again when the rejoin is refused', async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({ data: [TEAM] })
      .mockResolvedValue({ data: [] })
    answer(list)
    vi.mocked(api.post).mockRejectedValueOnce(
      Object.assign(new Error('taken'), {
        isAxiosError: true,
        response: { status: 409, data: {} },
      }),
    )
    renderDialog()
    const join = screen.getByTestId('rejoin-team-mode-join-drop')
    await waitFor(() => expect(join).toBeEnabled())
    fireEvent.click(join)
    fireEvent.keyDown(await screen.findByTestId('rejoin-drop-team-trigger'), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('option', { name: TEAM.name }))
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))

    expect(await screen.findByText(EMPTY)).toBeInTheDocument()
    expect(screen.getByText('Немає доступних команд дропа.')).toBeInTheDocument()
    expect(list).toHaveBeenCalledTimes(2)

    // The refused team is not chosen any more: a second Save asks for a team and posts nothing.
    // While the first one ends, the button takes no press.
    await waitFor(() =>
      expect(screen.getByTestId('rejoin-team-submit')).not.toHaveAttribute('aria-busy'),
    )
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))
    await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith('Оберіть команду дропа'))
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('tells an empty list from a failed read', async () => {
    answer(() => Promise.resolve({ data: [] }))
    renderDialog()
    expect(await screen.findByText(EMPTY)).toBeInTheDocument()
    cleanup()

    answer(() => Promise.reject(new Error('down')))
    renderDialog()
    expect(await screen.findByText('Не вдалося завантажити команди.')).toBeInTheDocument()
    expect(screen.queryByText(EMPTY)).not.toBeInTheDocument()
  })

  it('a failed read is asked again on demand, and the own team stays possible', async () => {
    const list = vi
      .fn()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue({ data: [TEAM] })
    answer(list)
    renderDialog()
    fireEvent.click(await screen.findByTestId('rejoin-drop-teams-retry'))
    await waitFor(() => expect(screen.getByTestId('rejoin-team-mode-join-drop')).toBeEnabled())
    expect(screen.queryByTestId('rejoin-drop-teams-retry')).toBeNull()
    expect(screen.getByTestId('rejoin-team-mode-create-new')).toBeChecked()
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('a lost answer keeps the chosen team: the senior may be on it already', async () => {
    answer(() => Promise.resolve({ data: [TEAM] }))
    vi.mocked(api.post).mockRejectedValueOnce(
      Object.assign(new Error('Network Error'), { isAxiosError: true }),
    )
    renderDialog()
    const join = screen.getByTestId('rejoin-team-mode-join-drop')
    await waitFor(() => expect(join).toBeEnabled())
    fireEvent.click(join)
    const trigger = await screen.findByTestId('rejoin-drop-team-trigger')
    fireEvent.keyDown(trigger, { key: 'Enter' })
    fireEvent.click(await screen.findByRole('option', { name: TEAM.name }))
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce())
    expect(screen.getByTestId('rejoin-drop-team-trigger')).toHaveTextContent(TEAM.name)
  })
})
