/**
 * PR #1526 (ACCOUNTANT removal) — `RejoinTeamDialog` CREATE_NEW submit path.
 * The accountant picker is gone, so the payload is `{ teamMode, hrIds }` only.
 * When the workspace has exactly one active HR, that HR is preselected once the
 * HR list arrives (it loads after the dialog opens), and «Зберегти» posts it.
 * The list is `GET /teams/hr-options`: a SENIOR gets 403 from `GET /users` (backlog 554).
 *
 * Mocked at the boundaries only (axios, toast); react-query is real.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) =>
      Promise.resolve({
        data:
          url === '/teams/hr-options'
            ? [{ id: '11111111-1111-4111-8111-111111111111', displayName: 'Olena HR' }]
            : [],
      }),
    ),
    post: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { api } from '@/lib/axios'
import { toast } from 'sonner'
import { RejoinTeamDialog } from '../RejoinTeamDialog'

const refusal = (statusCode: number, code: string) => ({
  response: { status: statusCode, data: { statusCode, code, message: code } },
})

function renderDialog() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={qc}>
      <RejoinTeamDialog open onClose={() => {}} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return qc
}

describe('RejoinTeamDialog — CREATE_NEW submit', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    vi.mocked(api.post).mockClear()
    vi.mocked(toast.success).mockClear()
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
    await waitFor(() => expect(toast.success).toHaveBeenCalledExactlyOnceWith('Команду створено'))
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('keeps the HR list under its own key of the teams family', async () => {
    const qc = renderDialog()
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
  })

  it('offers the teams the rejoin accepts and posts the chosen one', async () => {
    answer(() => Promise.resolve({ data: [TEAM] }))
    const qc = renderDialog()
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
    await waitFor(() => expect(toast.success).toHaveBeenCalledExactlyOnceWith('Команду оновлено'))
  })

  it('keeps the chosen team when the request got no answer: Save sends it again', async () => {
    answer(() => Promise.resolve({ data: [TEAM] }))
    vi.mocked(api.post).mockRejectedValueOnce(new Error('Network Error'))
    renderDialog()
    const join = screen.getByTestId('rejoin-team-mode-join-drop')
    await waitFor(() => expect(join).toBeEnabled())
    fireEvent.click(join)
    fireEvent.keyDown(await screen.findByTestId('rejoin-drop-team-trigger'), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('option', { name: TEAM.name }))
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByTestId('rejoin-team-submit'))
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2))
    expect(vi.mocked(api.post).mock.calls[1]![1]).toEqual({
      teamMode: 'JOIN_DROP_TEAM',
      dropTeamId: TEAM.id,
    })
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
      .mockResolvedValue({ data: [] })
    answer(list)
    vi.mocked(api.post).mockRejectedValueOnce(refusal(400, code))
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
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))
    await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith('Оберіть команду дропа'))
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a server failure', () => ({ response: { status: 502, data: {} } })],
    ['a request limit', () => ({ response: { status: 429, data: {} } })],
    [
      'a refusal about something else',
      () => refusal(409, 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING'),
    ],
  ])('%s keeps the chosen team', async (_, error) => {
    answer(() => Promise.resolve({ data: [TEAM] }))
    vi.mocked(api.post).mockRejectedValueOnce(error()).mockResolvedValueOnce({ data: {} })
    renderDialog()
    const join = screen.getByTestId('rejoin-team-mode-join-drop')
    await waitFor(() => expect(join).toBeEnabled())
    fireEvent.click(join)
    fireEvent.keyDown(await screen.findByTestId('rejoin-drop-team-trigger'), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('option', { name: TEAM.name }))
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2))
    expect(vi.mocked(api.post).mock.calls[1]![1]).toMatchObject({ dropTeamId: TEAM.id })
  })

  it('tells an empty list from a failed read', async () => {
    answer(() => Promise.resolve({ data: [] }))
    renderDialog()
    expect(await screen.findByText(EMPTY)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Спробувати ще раз' })).not.toBeInTheDocument()
    cleanup()

    answer(() => Promise.reject(new Error('down')))
    renderDialog()
    expect(await screen.findByText('Не вдалося завантажити команди.')).toHaveAttribute(
      'role',
      'alert',
    )
    expect(screen.queryByText(EMPTY)).not.toBeInTheDocument()

    // The button names its own list: the HR list below can offer the same words.
    const retry = screen.getByRole('button', { name: 'Спробувати ще раз' })
    expect(retry).toHaveAccessibleDescription('Не вдалося завантажити команди.')
    answer(() => Promise.resolve({ data: [] }))
    fireEvent.click(retry)
    expect(await screen.findByText(EMPTY)).toBeInTheDocument()
    expect(retry).not.toBeInTheDocument()
  })

  it('sends one request for two presses of the retry while an earlier list is still held', async () => {
    const list = vi.fn().mockResolvedValueOnce({ data: [TEAM] })
    answer(list)
    const qc = renderDialog()
    await waitFor(() => expect(screen.getByTestId('rejoin-team-mode-join-drop')).toBeEnabled())

    list.mockRejectedValueOnce(new Error('down'))
    await act(() => qc.refetchQueries({ queryKey: ['teams', 'rejoin-options'] }))
    const retry = await screen.findByRole('button', { name: 'Спробувати ще раз' })
    expect(qc.getQueryData(['teams', 'rejoin-options'])).toEqual([TEAM])
    expect(list).toHaveBeenCalledTimes(2)

    let finish!: (value: unknown) => void
    list.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    fireEvent.click(retry)
    fireEvent.click(retry)
    await act(async () => finish({ data: [TEAM] }))
    await waitFor(() => expect(retry).not.toBeInTheDocument())
    expect(list).toHaveBeenCalledTimes(3)
  })
})

describe('RejoinTeamDialog: a second failure of a list', () => {
  const HR = {
    url: '/teams/hr-options',
    failed: 'Не вдалося завантажити список HR.',
    empty: 'HR ще немає — зверніться до адміністратора',
  }
  const TEAMS = {
    url: '/teams/rejoin-options',
    failed: 'Не вдалося завантажити команди.',
    empty: 'Немає вільної команди дропа, у якій ви були сеньйором.',
  }
  const original = vi.mocked(api.get).getMockImplementation()!

  beforeEach(() => loadCatalog('uk'))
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
      const qc = renderDialog()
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
      expect(retry).toHaveAccessibleDescription('Завантаження…')
      expect(retry).toHaveFocus()

      await act(async () => fail(new Error('down')))
      await screen.findByText(failed)
      expect(screen.getAllByRole('alert').map((alert) => alert.textContent)).toContain(failed)
      expect(retry).toHaveAccessibleDescription(failed)
      expect(retry).toHaveFocus()
    },
  )
})

describe('RejoinTeamDialog: the HR list (review of #1942)', () => {
  const NO_HR = 'HR ще немає — зверніться до адміністратора'
  const A = { id: '11111111-1111-4111-8111-111111111111', displayName: 'Olena HR' }
  const B = { id: '22222222-2222-4222-8222-222222222222', displayName: 'Borys HR' }
  const C = { id: '33333333-3333-4333-8333-333333333333', displayName: 'Vira HR' }
  const original = vi.mocked(api.get).getMockImplementation()!
  let hrList: () => Promise<{ data: unknown }>

  beforeEach(async () => {
    await loadCatalog('uk')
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
    expect(await screen.findByText('Завантаження…')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Спробувати ще раз' })).not.toBeInTheDocument()
    expect(screen.queryByText(NO_HR)).not.toBeInTheDocument()

    answer({ data: [] })
    expect(await screen.findByText(NO_HR)).toBeInTheDocument()
    expect(screen.queryByText('Завантаження…')).not.toBeInTheDocument()
  })

  it('in English both lists say that they load, not that they upload', async () => {
    await loadCatalog('en')
    vi.mocked(api.get).mockImplementation(() => new Promise(() => {}))
    renderDialog()
    expect(await screen.findAllByText('Loading…')).toHaveLength(2)
  })

  it('says that the request failed, and the retry button loads the list', async () => {
    hrList = () => Promise.reject(new Error('offline'))
    renderDialog()
    expect(await screen.findByRole('alert')).toHaveTextContent('Не вдалося завантажити список HR.')
    expect(screen.getByRole('dialog')).toHaveTextContent('HR. Спробувати ще раз')
    expect(screen.queryByText(NO_HR)).not.toBeInTheDocument()

    hrList = () => Promise.resolve({ data: [A] })
    fireEvent.click(screen.getByRole('button', { name: 'Спробувати ще раз' }))
    expect(await screen.findByText('Olena HR')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('sends one request for two presses of the retry while an empty list is still held', async () => {
    const list = vi.fn().mockResolvedValueOnce({ data: [] })
    hrList = list
    const qc = renderDialog()
    expect(await screen.findByText(NO_HR)).toBeInTheDocument()

    list.mockRejectedValueOnce(new Error('down'))
    await act(() => qc.refetchQueries({ queryKey: ['teams', 'hr-options'] }))
    const retry = await screen.findByRole('button', { name: 'Спробувати ще раз' })
    expect(qc.getQueryData(['teams', 'hr-options'])).toEqual([])
    expect(list).toHaveBeenCalledTimes(2)

    let finish!: (value: unknown) => void
    list.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    fireEvent.click(retry)
    fireEvent.click(retry)
    await act(async () => finish({ data: [A] }))
    expect(await screen.findByText('Olena HR')).toBeInTheDocument()
    expect(list).toHaveBeenCalledTimes(3)
  })

  it('keeps the choice when the number of HRs changes, and drops an HR who has left', async () => {
    hrList = () => Promise.resolve({ data: [A, B] })
    const qc = renderDialog()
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
    const qc = renderDialog()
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
    renderDialog()
    await screen.findByText('Olena HR')
    vi.mocked(api.post).mockClear()
    const save = screen.getByTestId('rejoin-team-submit')
    act(() => {
      save.click()
      save.click()
    })
    await waitFor(() => expect(toast.success).toHaveBeenCalled())
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('after a refusal the list is read again: an archived HR leaves the choice', async () => {
    hrList = () => Promise.resolve({ data: [A, B, C] })
    renderDialog()
    fireEvent.click(await screen.findByTestId('user-dialog-hr-add-trigger'))
    fireEvent.click(await screen.findByTestId(`user-dialog-hr-option-${B.id}`))

    hrList = () => Promise.resolve({ data: [A, C] })
    vi.mocked(api.post).mockRejectedValueOnce(new Error('refused'))
    fireEvent.click(screen.getByTestId('rejoin-team-submit'))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    await waitFor(() =>
      expect(screen.queryByTestId(`user-dialog-hr-chip-${B.id}`)).not.toBeInTheDocument(),
    )
  })
})

describe('RejoinTeamDialog: opened and closed by a page (QA of #1961)', () => {
  const HR = { id: '11111111-1111-4111-8111-111111111111', displayName: 'Olena HR' }
  const TEAM = { id: '22222222-2222-4222-8222-222222222222', name: 'Команда Бета' }
  const EMPTY = 'Немає вільної команди дропа, у якій ви були сеньйором.'
  let dropTeams: () => Promise<{ data: unknown }>

  beforeEach(async () => {
    await loadCatalog('uk')
    dropTeams = () => Promise.resolve({ data: [] })
    vi.mocked(api.post).mockClear()
    vi.mocked(toast.success).mockClear()
    vi.mocked(toast.error).mockClear()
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
    expect(toast.success).toHaveBeenCalledTimes(1)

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
    const retry = () => screen.queryByRole('button', { name: 'Спробувати ще раз' })
    dropTeams = () => Promise.reject(new Error('down'))
    renderPage()
    await waitFor(() => expect(retry()).toBeInTheDocument())
    fireEvent.click(screen.getByText('Скасувати'))
    await waitFor(() => expect(screen.queryByTestId('rejoin-team-dialog')).toBeNull())

    let fail: (reason: unknown) => void = () => {}
    dropTeams = () => new Promise((_resolve, reject) => (fail = reject))
    fireEvent.click(screen.getByText('open again'))
    expect(screen.getByTestId('rejoin-join-drop-choice')).toHaveTextContent('Завантаження…')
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
    expect(choice()).toHaveTextContent('Завантаження…')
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
