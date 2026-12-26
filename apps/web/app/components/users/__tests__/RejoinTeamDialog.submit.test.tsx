/**
 * PR #1526 (ACCOUNTANT removal) — `RejoinTeamDialog` CREATE_NEW submit path.
 * The accountant picker is gone, so the payload is `{ teamMode, hrIds }` only.
 * When the workspace has exactly one active HR, that HR is preselected once the
 * HR list arrives (it loads after the dialog opens), and «Зберегти» posts it.
 * The list is `GET /teams/hr-options`: a SENIOR gets 403 from `GET /users` (backlog 554).
 *
 * Mocked at the boundaries only (axios, toast); react-query is real.
 */
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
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
  })

  it('reads the list again when the rejoin is refused', async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({ data: [TEAM] })
      .mockResolvedValue({ data: [] })
    answer(list)
    vi.mocked(api.post).mockRejectedValueOnce(new Error('taken'))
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
})
