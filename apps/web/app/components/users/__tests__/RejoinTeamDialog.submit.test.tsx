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
import { useState } from 'react'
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

const refusal = (statusCode: number, code?: string) =>
  Object.assign(new Error('refused'), {
    isAxiosError: true,
    response: { status: statusCode, data: code ? { statusCode, code, message: code } : {} },
  })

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

const REFUSED = Object.assign(new Error('refused'), {
  isAxiosError: true,
  response: { status: 409, data: {} },
})

/** Nothing of the last test may still run, be said or be remembered. */
async function fresh() {
  session.me = session.cookie = 's1'
  clearSnackbars()
  await sendRequest('rejoin-team s1', async () => {})
  vi.mocked(api.post).mockReset().mockResolvedValue({ data: {} })
  vi.mocked(toast.error).mockClear()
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

    it('both lists are read again when the connection is back', async () => {
      renderDialog()
      await screen.findByText('Olena HR')
      act(() => onlineManager.setOnline(false))
      vi.mocked(api.get).mockClear()
      await act(async () => onlineManager.setOnline(true))
      const asked = vi.mocked(api.get).mock.calls.map(([url]) => url)
      expect(asked.sort()).toEqual(['/teams/hr-options', '/teams/rejoin-options'])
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
    expect(save).not.toHaveAttribute('aria-disabled')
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
    expect(feedback().map(({ message }) => message.message)).toEqual(['Команду створено'])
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
  const OTHER = { id: '33333333-3333-4333-8333-333333333333', name: 'Команда Гама' }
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
    clearSnackbars()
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
    await waitFor(() =>
      expect(feedback().map(({ message }) => message.message)).toEqual(['Команду оновлено']),
    )
  })

  it.each([
    'REJOIN_TEAM_MUST_BE_FORMER_MEMBER',
    'TEAM_NOT_FOUND',
    'TEAM_DROP_TEAMS_ONLY',
    'TEAM_ALREADY_ARCHIVED',
    'TEAM_ALREADY_HAS_SENIOR',
  ])('reads the list again when the rejoin is refused with %s', async (code) => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({ data: [TEAM] })
      .mockResolvedValue({ data: [OTHER] })
    answer(list)
    vi.mocked(api.post).mockRejectedValueOnce(refusal(400, code))
    renderDialog()
    const join = screen.getByTestId('rejoin-team-mode-join-drop')
    await waitFor(() => expect(join).toBeEnabled())
    fireEvent.click(join)
    fireEvent.keyDown(await screen.findByTestId('rejoin-drop-team-trigger'), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('option', { name: TEAM.name }))
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))

    await waitFor(() => expect(list).toHaveBeenCalledTimes(2))

    // The refused team is not chosen any more: a second Save asks for a team and posts nothing.
    // While the first one ends, the button takes no press.
    await waitFor(() =>
      expect(screen.getByTestId('rejoin-team-submit')).not.toHaveAttribute('aria-busy'),
    )
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))
    await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith('Оберіть команду дропа'))
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('another team is left after the refusal: joining a team stays the choice', async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({ data: [TEAM] })
      .mockResolvedValue({ data: [OTHER] })
    answer(list)
    vi.mocked(api.post).mockRejectedValueOnce(refusal(400, 'TEAM_ALREADY_ARCHIVED'))
    renderDialog()
    const join = screen.getByTestId('rejoin-team-mode-join-drop')
    await waitFor(() => expect(join).toBeEnabled())
    fireEvent.click(join)
    const teams = async () =>
      fireEvent.keyDown(await screen.findByTestId('rejoin-drop-team-trigger'), { key: 'Enter' })
    await teams()
    fireEvent.click(await screen.findByRole('option', { name: TEAM.name }))
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))

    await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    await waitFor(() =>
      expect(screen.getByTestId('rejoin-team-submit')).not.toHaveAttribute('aria-busy'),
    )
    // The new list is on the screen, and the mode is the one that was picked.
    await teams()
    expect(await screen.findByRole('option', { name: OTHER.name })).toBeInTheDocument()
    expect(join).toBeChecked()
  })

  it('the last free team is gone after the refusal: the own team is the choice again', async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({ data: [TEAM] })
      .mockResolvedValue({ data: [] })
    answer(list)
    vi.mocked(api.post).mockRejectedValueOnce(refusal(400, 'TEAM_ALREADY_ARCHIVED'))
    renderDialog()
    const join = screen.getByTestId('rejoin-team-mode-join-drop')
    await waitFor(() => expect(join).toBeEnabled())
    fireEvent.click(join)
    fireEvent.keyDown(await screen.findByTestId('rejoin-drop-team-trigger'), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('option', { name: TEAM.name }))
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))

    expect(await screen.findByText(EMPTY)).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('rejoin-team-mode-create-new')).toBeChecked())
    expect(join).not.toBeChecked()
    expect(screen.queryByTestId('rejoin-drop-team-trigger')).toBeNull()
  })

  it('a failed list of teams offers the own team only when there is an HR for it', async () => {
    const OWN = /Створити свою команду можна й зараз/
    answer(() => Promise.reject(new Error('down')))
    renderDialog()
    expect(await screen.findByTestId('rejoin-drop-teams-retry')).toBeInTheDocument()
    expect(screen.getByText('Спробуйте ще раз.')).toBeInTheDocument()
    expect(screen.queryByText(OWN)).toBeNull()
    cleanup()

    vi.mocked(api.get).mockImplementation(((url: string) =>
      url === '/teams/rejoin-options'
        ? Promise.reject(new Error('down'))
        : Promise.resolve({ data: [{ id: 'hr-1', displayName: 'Олена HR' }] })) as typeof api.get)
    renderDialog()
    expect(await screen.findByText(OWN)).toBeInTheDocument()
  })

  it.each([
    ['a request limit', 429, undefined],
    ['a refusal about something else', 409, 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING'],
  ])('%s keeps the chosen team: Save sends it again', async (_, status, code) => {
    answer(() => Promise.resolve({ data: [TEAM] }))
    vi.mocked(api.post)
      .mockRejectedValueOnce(refusal(status, code))
      .mockResolvedValueOnce({ data: {} })
    renderDialog()
    const join = screen.getByTestId('rejoin-team-mode-join-drop')
    await waitFor(() => expect(join).toBeEnabled())
    fireEvent.click(join)
    fireEvent.keyDown(await screen.findByTestId('rejoin-drop-team-trigger'), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('option', { name: TEAM.name }))
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    await waitFor(() =>
      expect(screen.getByTestId('rejoin-team-submit')).not.toHaveAttribute('aria-busy'),
    )
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2))
    expect(vi.mocked(api.post).mock.calls[1]![1]).toMatchObject({ dropTeamId: TEAM.id })
  })

  it('tells an empty list from a failed read', async () => {
    answer(() => Promise.resolve({ data: [] }))
    renderDialog()
    expect(await screen.findByText(EMPTY)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Повторити' })).not.toBeInTheDocument()
    cleanup()

    answer(() => Promise.reject(new Error('down')))
    renderDialog()
    expect(await screen.findByText('Не вдалося завантажити команди.')).toHaveAttribute(
      'role',
      'alert',
    )
    expect(screen.queryByText(EMPTY)).not.toBeInTheDocument()

    // The button names its own list: the HR list below can offer the same words.
    const retry = screen.getByTestId('rejoin-drop-teams-retry')
    expect(retry).toHaveAccessibleDescription('Не вдалося завантажити команди.')
    answer(() => Promise.resolve({ data: [] }))
    fireEvent.click(retry)
    expect(await screen.findByText(EMPTY)).toBeInTheDocument()
    expect(retry).not.toBeInTheDocument()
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

  it.each([
    ['no answer', Object.assign(new Error('Network Error'), { isAxiosError: true })],
    ['a server failure', refusal(502)],
  ])('%s keeps the chosen team: the senior may be on it already', async (_, error) => {
    answer(() => Promise.resolve({ data: [TEAM] }))
    vi.mocked(api.post).mockRejectedValueOnce(error)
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

  it('sends one request for two presses of the retry while an earlier list is still held', async () => {
    const list = vi.fn().mockResolvedValueOnce({ data: [TEAM] })
    answer(list)
    const { qc } = renderDialog()
    await waitFor(() => expect(screen.getByTestId('rejoin-team-mode-join-drop')).toBeEnabled())

    list.mockRejectedValueOnce(new Error('down'))
    await act(() => qc.refetchQueries({ queryKey: ['teams', 'rejoin-options'] }))
    const retry = await screen.findByRole('button', { name: 'Повторити' })
    expect(qc.getQueryData(['teams', 'rejoin-options'])).toEqual([TEAM])
    expect(list).toHaveBeenCalledTimes(2)

    let finish!: (value: unknown) => void
    list.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    expect(retry).not.toHaveAttribute('aria-busy')
    fireEvent.click(retry)
    fireEvent.click(retry)
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
    await act(async () => finish({ data: [TEAM] }))
    await waitFor(() => expect(retry).not.toBeInTheDocument())
    expect(list).toHaveBeenCalledTimes(3)
  })
})

describe('RejoinTeamDialog: a second failure of a list', () => {
  const HR = {
    url: '/teams/hr-options',
    failed: 'Не вдалося завантажити список HR.',
    empty: 'HR ще немає. Зверніться до адміністратора',
  }
  const TEAMS = {
    url: '/teams/rejoin-options',
    failed: 'Не вдалося завантажити команди.',
    empty: 'Немає вільної команди дропа, у якій ви були сеньйором.',
  }
  const original = vi.mocked(api.get).getMockImplementation()!

  beforeEach(async () => {
    await loadCatalog('uk')
    await fresh()
  })
  afterEach(() => {
    vi.mocked(api.get).mockImplementation(original)
  })

  it.each([
    { ...HR, held: undefined },
    { ...HR, held: [] },
    { ...TEAMS, held: undefined },
    { ...TEAMS, held: [] },
  ])(
    '$url, held list $held: it is announced again and the button keeps the focus',
    async ({ url, failed, empty, held }) => {
      const list = vi.fn().mockRejectedValue(new Error('down'))
      // The other list fails too: each button is told apart by its description.
      vi.mocked(api.get).mockImplementation(((asked: string) =>
        asked === url ? list() : Promise.reject(new Error('down'))) as typeof api.get)
      if (held) list.mockResolvedValueOnce({ data: held })
      const { qc } = renderDialog()
      if (held) {
        await screen.findByText(empty)
        await act(() => qc.refetchQueries({ queryKey: url.slice(1).split('/') }))
      }
      const first = await screen.findByText(failed)
      const retry = await screen.findByRole('button', { description: failed })

      let fail!: (reason: unknown) => void
      list.mockImplementation(() => new Promise((_resolve, reject) => (fail = reject)))
      retry.focus()
      fireEvent.click(retry)
      await waitFor(() => expect(first).not.toBeInTheDocument())
      expect(retry).toHaveAccessibleDescription('Завантаження')
      expect(retry).toHaveFocus()

      await act(async () => fail(new Error('down')))
      await screen.findByText(failed)
      expect(screen.getAllByRole('alert').map((alert) => alert.textContent)).toContain(failed)
      expect(retry).toHaveAccessibleDescription(failed)
      expect(retry).toHaveFocus()
    },
  )
})

describe('RejoinTeamDialog: the HR list', () => {
  const NO_HR = 'HR ще немає. Зверніться до адміністратора'
  const A = { id: '11111111-1111-4111-8111-111111111111', displayName: 'Olena HR' }
  const B = { id: '22222222-2222-4222-8222-222222222222', displayName: 'Borys HR' }
  const C = { id: '33333333-3333-4333-8333-333333333333', displayName: 'Vira HR' }
  const original = vi.mocked(api.get).getMockImplementation()!
  let hrList: () => Promise<{ data: unknown }>

  beforeEach(async () => {
    await loadCatalog('uk')
    await fresh()
    vi.mocked(api.get).mockImplementation(((url: string) =>
      url === '/teams/hr-options' ? hrList() : Promise.resolve({ data: [] })) as typeof api.get)
  })
  afterEach(() => {
    vi.mocked(api.get).mockImplementation(original)
  })

  it('says "loading" while the list loads, and "no HR" only after an empty answer', async () => {
    let answer!: (value: { data: unknown }) => void
    hrList = () => new Promise((resolve) => (answer = resolve))
    renderDialog()
    expect(await screen.findByText('Завантаження')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Повторити' })).not.toBeInTheDocument()
    expect(screen.queryByText(NO_HR)).not.toBeInTheDocument()

    answer({ data: [] })
    expect(await screen.findByText(NO_HR)).toBeInTheDocument()
    expect(screen.queryByText('Завантаження')).not.toBeInTheDocument()
  })

  it('in English both lists say that they load, not that they upload', async () => {
    await loadCatalog('en')
    vi.mocked(api.get).mockImplementation(() => new Promise(() => {}))
    renderDialog()
    expect(await screen.findAllByText('Loading')).toHaveLength(2)
  })

  it('says that the request failed, and the retry button loads the list', async () => {
    hrList = () => Promise.reject(new Error('offline'))
    renderDialog()
    expect(await screen.findByRole('alert')).toHaveTextContent('Не вдалося завантажити список HR.')
    expect(screen.getByRole('dialog')).toHaveTextContent('HR. Повторити')
    expect(screen.queryByText(NO_HR)).not.toBeInTheDocument()

    hrList = () => Promise.resolve({ data: [A] })
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByText('Olena HR')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('sends one request for two presses of the retry while an empty list is still held', async () => {
    const list = vi.fn().mockResolvedValueOnce({ data: [] })
    hrList = list
    const { qc } = renderDialog()
    expect(await screen.findByText(NO_HR)).toBeInTheDocument()

    list.mockRejectedValueOnce(new Error('down'))
    await act(() => qc.refetchQueries({ queryKey: ['teams', 'hr-options'] }))
    const retry = await screen.findByRole('button', { name: 'Повторити' })
    expect(qc.getQueryData(['teams', 'hr-options'])).toEqual([])
    expect(list).toHaveBeenCalledTimes(2)

    let finish!: (value: unknown) => void
    list.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    expect(retry).not.toHaveAttribute('aria-busy')
    fireEvent.click(retry)
    fireEvent.click(retry)
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
    await act(async () => finish({ data: [A] }))
    expect(await screen.findByText('Olena HR')).toBeInTheDocument()
    expect(list).toHaveBeenCalledTimes(3)
  })

  it('keeps the choice when the number of HRs changes, and drops an HR who has left', async () => {
    hrList = () => Promise.resolve({ data: [A, B] })
    const { qc } = renderDialog()
    fireEvent.click(await screen.findByTestId('user-dialog-hr-add-trigger'))
    fireEvent.click(await screen.findByTestId(`user-dialog-hr-option-${B.id}`))
    expect(screen.getByTestId(`user-dialog-hr-chip-${B.id}`)).toBeInTheDocument()

    hrList = () => Promise.resolve({ data: [A, B, C] })
    await qc.refetchQueries({ queryKey: ['teams', 'hr-options'] })
    fireEvent.click(screen.getByTestId('user-dialog-hr-add-trigger'))
    fireEvent.click(await screen.findByTestId(`user-dialog-hr-option-${C.id}`))
    expect(screen.getByTestId(`user-dialog-hr-chip-${B.id}`)).toBeInTheDocument()

    hrList = () => Promise.resolve({ data: [A, C] })
    await qc.refetchQueries({ queryKey: ['teams', 'hr-options'] })
    await waitFor(() =>
      expect(screen.queryByTestId(`user-dialog-hr-chip-${B.id}`)).not.toBeInTheDocument(),
    )
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))
    await waitFor(() =>
      expect(api.post).toHaveBeenLastCalledWith('/users/me/rejoin-team', {
        teamMode: 'CREATE_NEW',
        hrIds: [C.id],
      }),
    )
  })

  it('another write in progress does not block Save', async () => {
    hrList = () => Promise.resolve({ data: [A] })
    const { qc } = renderDialog()
    await screen.findByText('Olena HR')
    vi.mocked(api.post).mockClear()
    void qc
      .getMutationCache()
      .build(qc, { mutationKey: ['other'], mutationFn: () => new Promise(() => {}) })
      .execute(undefined)
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
  })

  it('a double click on Save sends one request', async () => {
    hrList = () => Promise.resolve({ data: [A] })
    const { onClose } = renderDialog()
    await screen.findByText('Olena HR')
    vi.mocked(api.post).mockClear()
    const save = screen.getByTestId('rejoin-team-submit')
    act(() => {
      save.click()
      save.click()
    })
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('after a refusal the list is read again: an archived HR leaves the choice', async () => {
    hrList = () => Promise.resolve({ data: [A, B, C] })
    renderDialog()
    fireEvent.click(await screen.findByTestId('user-dialog-hr-add-trigger'))
    fireEvent.click(await screen.findByTestId(`user-dialog-hr-option-${B.id}`))

    hrList = () => Promise.resolve({ data: [A, C] })
    vi.mocked(api.post).mockRejectedValueOnce(REFUSED)
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    await waitFor(() =>
      expect(screen.queryByTestId(`user-dialog-hr-chip-${B.id}`)).not.toBeInTheDocument(),
    )
  })
})

describe('RejoinTeamDialog: opened and closed by a page', () => {
  const HR = { id: '11111111-1111-4111-8111-111111111111', displayName: 'Olena HR' }
  const TEAM = { id: '22222222-2222-4222-8222-222222222222', name: 'Команда Бета' }
  const EMPTY = 'Немає вільної команди дропа, у якій ви були сеньйором.'
  let dropTeams: () => Promise<{ data: unknown }>

  beforeEach(async () => {
    await loadCatalog('uk')
    dropTeams = () => Promise.resolve({ data: [] })
    await fresh()
    vi.mocked(api.get).mockImplementation(((url: string) =>
      url === '/teams/rejoin-options'
        ? dropTeams()
        : Promise.resolve({ data: [HR] })) as typeof api.get)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function Page() {
    const [open, setOpen] = useState(true)
    return (
      <>
        <button onClick={() => setOpen(true)}>open again</button>
        <RejoinTeamDialog open={open} onClose={() => setOpen(false)} />
      </>
    )
  }
  // The app keeps an answer for a minute, so a second opening is served from the cache.
  const renderPage = () =>
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } })
        }
      >
        <Page />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )

  it('a press on Save while the dialog closes sends nothing and says nothing', async () => {
    // Radix keeps closed content mounted for its exit animation; the test DOM runs no CSS.
    const real = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
      const style = real(el, pseudo)
      if (el.getAttribute('role') !== 'dialog') return style
      return new Proxy(style, {
        get: (target, key) => {
          if (key === 'animationName')
            return el.getAttribute('data-state') === 'closed' ? 'exit' : 'enter'
          const value: unknown = Reflect.get(target, key, target)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
    })
    renderPage()
    await screen.findByText('Olena HR')
    const dialog = screen.getByTestId('rejoin-team-dialog')
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))
    await waitFor(() => expect(dialog).toHaveAttribute('data-state', 'closed'))
    expect(feedback()).toHaveLength(1)

    fireEvent.click(screen.getByTestId('rejoin-team-submit'))
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('reads the drop teams again at every opening', async () => {
    renderPage()
    expect(await screen.findByText(EMPTY)).toBeInTheDocument()
    fireEvent.click(screen.getByText('Скасувати'))
    await waitFor(() => expect(screen.queryByTestId('rejoin-team-dialog')).toBeNull())

    dropTeams = () => Promise.resolve({ data: [TEAM] })
    fireEvent.click(screen.getByText('open again'))
    await waitFor(() => expect(screen.getByTestId('rejoin-team-mode-join-drop')).toBeEnabled())
  })

  it('offers no retry for a failure of an earlier opening while it reads again', async () => {
    const retry = () => screen.queryByTestId('rejoin-drop-teams-retry')
    dropTeams = () => Promise.reject(new Error('down'))
    renderPage()
    await waitFor(() => expect(retry()).toBeInTheDocument())
    fireEvent.click(screen.getByText('Скасувати'))
    await waitFor(() => expect(screen.queryByTestId('rejoin-team-dialog')).toBeNull())

    let fail: (reason: unknown) => void = () => {}
    dropTeams = () => new Promise((_resolve, reject) => (fail = reject))
    fireEvent.click(screen.getByText('open again'))
    expect(screen.getByTestId('rejoin-join-drop-choice')).toHaveTextContent('Завантаження')
    expect(retry()).not.toBeInTheDocument()
    fail(new Error('down'))
    await waitFor(() => expect(retry()).toBeInTheDocument())
  })

  it('dims the choice only when there is no team: "loading" and "could not load" stay readable', async () => {
    const choice = () => screen.getByTestId('rejoin-join-drop-choice')
    let fail: (reason: unknown) => void = () => {}
    dropTeams = () => new Promise((_resolve, reject) => (fail = reject))
    renderPage()
    await screen.findByText('Olena HR')
    expect(choice()).toHaveTextContent('Завантаження')
    expect(choice()).not.toHaveClass('opacity-60')
    fail(new Error('down'))
    await screen.findByText('Не вдалося завантажити команди.')
    expect(choice()).not.toHaveClass('opacity-60')
    cleanup()

    dropTeams = () => Promise.resolve({ data: [] })
    renderPage()
    await screen.findByText(EMPTY)
    expect(choice()).toHaveClass('opacity-60')
    cleanup()

    dropTeams = () => Promise.resolve({ data: [TEAM] })
    renderPage()
    await waitFor(() => expect(screen.getByTestId('rejoin-team-mode-join-drop')).toBeEnabled())
    expect(choice()).not.toHaveClass('opacity-60')
  })
})
